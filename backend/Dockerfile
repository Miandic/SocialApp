FROM rust:1-bookworm AS build
WORKDIR /build
COPY mls-wire/ mls-wire/
COPY backend/ backend/

RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/backend/target \
    CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked --jobs 8 --manifest-path backend/Cargo.toml && \
    cp backend/target/debug/diffract /usr/local/bin/diffract

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/diffract /usr/local/bin/diffract
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/diffract"]
