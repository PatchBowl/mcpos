# syntax=docker/dockerfile:1
#
# mcpOS in a container: the vault, the local API and the web UI, with Node
# (npx) and uv (uvx) so `mcpos test` and `mcpos doctor` work inside it.
#
#   docker build -t mcpos .
#   docker compose up -d        # see docker-compose.yml
#
# The build stage runs on the builder's own platform and cross-compiles the
# binary for the target, so multi-arch builds need no emulation to compile.

FROM --platform=$BUILDPLATFORM oven/bun:1.4.4 AS build
ARG TARGETARCH
ARG MCPOS_VERSION=0.0.0
WORKDIR /src
COPY package.json bun.lock ./
COPY packages/catalog-schema/package.json packages/catalog-schema/
COPY packages/core/package.json packages/core/
COPY packages/cli/package.json packages/cli/
COPY packages/ui/package.json packages/ui/
RUN bun install --frozen-lockfile
COPY . .
RUN case "$TARGETARCH" in \
      amd64) target=bun-linux-x64-baseline ;; \
      arm64) target=bun-linux-arm64 ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && bun run build:ui \
 && bun scripts/build.ts --outfile /out/mcpos --target "$target" --version "$MCPOS_VERSION"

FROM node:24-trixie-slim
ARG MCPOS_VERSION=0.0.0
LABEL org.opencontainers.image.title="mcpOS" \
      org.opencontainers.image.description="Patchbowl's open source control plane for MCP servers" \
      org.opencontainers.image.source="https://github.com/PatchBowl/mcpos" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.version="$MCPOS_VERSION"

COPY --from=ghcr.io/astral-sh/uv:0.13.14 /uv /uvx /usr/local/bin/
COPY --from=build /out/mcpos /usr/local/bin/mcpos
RUN useradd --system --uid 10001 --user-group --home-dir /data --no-create-home --shell /usr/sbin/nologin mcpos \
 && install -d -m 700 -o mcpos -g mcpos /data

# Listen on every address inside the container; docker-compose.yml publishes
# the port on the host's 127.0.0.1 only. The master key must come from
# MCPOS_MASTER_KEY: there is no OS keychain in a container.
ENV MCPOS_DATA_DIR=/data \
    MCPOS_HOST=0.0.0.0 \
    MCPOS_PORT=7337 \
    HOME=/data
USER mcpos
WORKDIR /data
VOLUME /data
EXPOSE 7337
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:7337/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["mcpos"]
CMD ["serve"]
