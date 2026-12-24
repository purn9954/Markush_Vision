pub mod processor;

use std::sync::Arc;
use std::time::Duration;
use tokio::time::sleep;

use processor::{process_job, WorkerContext};

/// Spawns `concurrency` independent Tokio worker loops that claim queued jobs
/// from PostgreSQL (`FOR UPDATE SKIP LOCKED`) and run the ML + storage pipeline.
pub fn spawn_worker_pool(ctx: Arc<WorkerContext>, concurrency: usize) {
    for worker_idx in 0..concurrency {
        let worker_ctx = Arc::clone(&ctx);
        tokio::spawn(async move {
            tracing::info!(worker_idx, "Face processing worker started");
            let mut err_backoff = Duration::from_millis(400);

            loop {
                match worker_ctx.pg.claim_next_job().await {
                    Ok(Some(job)) => {
                        err_backoff = Duration::from_millis(400);
                        tracing::info!(worker_idx, job_id = %job.id, media_id = %job.media_id, "Processing job");
                        match process_job(&worker_ctx, &job).await {
                            Ok(faces_count) => {
                                if let Err(e) = worker_ctx
                                    .pg
                                    .complete_job(job.id, job.media_id, faces_count)
                                    .await
                                {
                                    tracing::error!(job_id = %job.id, error = %e, "Failed to mark job complete");
                                } else {
                                    tracing::info!(job_id = %job.id, faces_count, "Job completed");
                                }
                            }
                            Err(e) => {
                                tracing::error!(job_id = %job.id, error = %e, "Job processing failed");
                                let _ = worker_ctx.pg.fail_job(&job, &e.to_string()).await;
                            }
                        }
                    }
                    Ok(None) => {
                        err_backoff = Duration::from_millis(400);
                        sleep(Duration::from_millis(400)).await;
                    }
                    Err(e) => {
                        tracing::error!(worker_idx, error = %e, backoff_ms = err_backoff.as_millis(), "Error polling job queue");
                        sleep(err_backoff).await;
                        err_backoff = (err_backoff * 2).min(Duration::from_secs(30));
                    }
                }
            }
        });
    }
}

