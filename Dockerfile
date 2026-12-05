# ---- Builder Stage ----
FROM rust:1-trixie AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    pkg-config libssl-dev g++ cmake \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY migrations ./migrations

RUN cargo build --release

# ---- Runtime Stage (CPU-only + FFmpeg) ----
FROM debian:trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libssl3 ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=builder /usr/src/app/target/release/face-recognition-backend /usr/local/bin/face-recognition-backend
COPY migrations ./migrations

EXPOSE 8080
CMD ["face-recognition-backend"]

