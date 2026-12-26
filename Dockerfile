FROM rust:1-slim-bookworm AS base
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates build-essential && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates

FROM base AS servidor
RUN cargo build --release --locked -p ranav-server

FROM base AS nucleo
# Debe coincidir con la versión de wasm-bindgen fijada en crates/wasm/Cargo.toml.
RUN rustup target add wasm32-unknown-unknown && cargo install wasm-bindgen-cli --version 0.2.131 --locked
RUN cargo build --locked -p ranav-wasm --profile wasm --target wasm32-unknown-unknown \
 && wasm-bindgen target/wasm32-unknown-unknown/wasm/ranav_wasm.wasm --out-dir /wasm --target web

FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web ./
COPY --from=nucleo /wasm src/wasm
RUN npm run check && npx vite build

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 ranav && install -d -o ranav /data
COPY --from=servidor /src/target/release/ranav-server /usr/local/bin/
COPY --from=web /web/dist /web
ENV RANAV_DATOS=/data RANAV_WEB=/web RANAV_DIRECCION=0.0.0.0:8080
USER ranav
VOLUME /data
EXPOSE 8080
CMD ["ranav-server"]
