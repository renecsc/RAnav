FROM rust:1-bookworm AS base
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
# La interfaz usa el mismo listado de capas que el servidor.
COPY crates/server/src/capas.json /crates/server/src/capas.json
COPY --from=nucleo /wasm src/wasm
RUN npm run check && npx vite build

FROM debian:bookworm-slim
RUN useradd --system --user-group --uid 10001 ranav && install -d -o ranav /data
COPY --from=base /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=servidor /src/target/release/ranav-server /usr/local/bin/
COPY --from=web /web/dist /web
ENV RANAV_DATOS=/data RANAV_WEB=/web RANAV_DIRECCION=0.0.0.0:8080
VOLUME /data
EXPOSE 8080
# Algunos servicios entregan el disco a nombre de root. Se corrige al partir, y el servidor corre sin privilegios.
CMD ["sh", "-c", "chown ranav /data && exec setpriv --reuid=10001 --regid=10001 --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all ranav-server"]
