use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::Response,
};
use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine};
use hyper::upgrade::Upgraded;
use hyper_util::rt::TokioIo;
use sha1::{Digest, Sha1};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::api::AppState;
use crate::error::{AppError, AppResult};

const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// GET /api/v1/ws
/// Upgrades HTTP/1.1 connection to RFC 6455 WebSocket and streams real-time AppEvent JSON messages.
pub async fn ws_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    req: axum::extract::Request,
) -> AppResult<Response> {
    let ws_key = headers
        .get("sec-websocket-key")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::BadRequest("Missing Sec-WebSocket-Key header".to_string()))?
        .to_string();

    let mut hasher = Sha1::new();
    hasher.update(ws_key.as_bytes());
    hasher.update(WS_GUID.as_bytes());
    let accept_key = BASE64_STD.encode(hasher.finalize());

    let rx = state.cctv.subscribe();

    tokio::spawn(async move {
        match hyper::upgrade::on(req).await {
            Ok(upgraded) => {
                if let Err(e) = handle_ws_connection(upgraded, rx).await {
                    tracing::debug!("WebSocket connection closed: {}", e);
                }
            }
            Err(e) => {
                tracing::warn!("WebSocket upgrade failed: {}", e);
            }
        }
    });

    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header(header::UPGRADE, "websocket")
        .header(header::CONNECTION, "Upgrade")
        .header("Sec-WebSocket-Accept", accept_key)
        .body(Body::empty())
        .map_err(|e| AppError::Internal(anyhow::anyhow!("WS response build error: {e}")))
}

async fn handle_ws_connection(
    upgraded: Upgraded,
    mut rx: tokio::sync::broadcast::Receiver<crate::cctv::AppEvent>,
) -> std::io::Result<()> {
    let io = TokioIo::new(upgraded);
    let (mut reader, mut writer) = tokio::io::split(io);
    let mut read_buf = [0u8; 1024];
    let mut ping_interval = tokio::time::interval(std::time::Duration::from_secs(25));
    ping_interval.tick().await;

    loop {
        tokio::select! {
            ev = rx.recv() => {
                match ev {
                    Ok(event) => {
                        if let Ok(json_str) = serde_json::to_string(&event) {
                            write_ws_frame(&mut writer, 0x81, json_str.as_bytes()).await?;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            _ = ping_interval.tick() => {
                write_ws_frame(&mut writer, 0x89, b"ping").await?;
            }
            read_res = reader.read(&mut read_buf) => {
                match read_res {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        // Close frame (opcode 0x8)
                        if (read_buf[0] & 0x0F) == 0x08 {
                            let _ = write_ws_frame(&mut writer, 0x88, &[]).await;
                            break;
                        }
                        let _ = n;
                    }
                }
            }
        }
    }

    Ok(())
}

async fn write_ws_frame<W: AsyncWriteExt + Unpin>(
    writer: &mut W,
    first_byte: u8,
    payload: &[u8],
) -> std::io::Result<()> {
    let mut header = Vec::with_capacity(10);
    header.push(first_byte);
    let len = payload.len();
    if len <= 125 {
        header.push(len as u8);
    } else if len <= 65535 {
        header.push(126);
        header.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        header.push(127);
        header.extend_from_slice(&(len as u64).to_be_bytes());
    }
    writer.write_all(&header).await?;
    writer.write_all(payload).await?;
    writer.flush().await?;
    Ok(())
}
