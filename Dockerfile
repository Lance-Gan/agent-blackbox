FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS console
WORKDIR /build
COPY web/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/src ./src
# Shared SDK contracts are type-only imports. Keep them in this build stage.
COPY sdk/typescript/src/*.ts /sdk/typescript/src/
RUN npm run build

FROM ghcr.io/astral-sh/uv:0.13.15@sha256:9e1afff0fa28872489c48436636abdb8b81f1a7cb4ad2052e73cb28b834f0027 AS uv
FROM python:3.13-slim-bookworm@sha256:f0fa218d5b06f9b9235024fa061cde2cb141f726de52134471053d2d9b5324a3 AS dependencies
WORKDIR /app
COPY --from=uv /uv /bin/uv
ENV UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-install-project

FROM python:3.13-slim-bookworm@sha256:f0fa218d5b06f9b9235024fa061cde2cb141f726de52134471053d2d9b5324a3 AS runtime
LABEL org.opencontainers.image.title="Agent Blackbox" org.opencontainers.image.version="0.1.0"
ENV PYTHONPATH=/app/src PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PATH=/app/.venv/bin:$PATH
WORKDIR /app
COPY --from=dependencies /app/.venv /app/.venv
COPY --from=console /build/dist /app/web/dist
COPY src /app/src
COPY migrations /app/migrations
COPY alembic.ini /app/
USER 10001:10001
EXPOSE 8787
ENTRYPOINT ["python","-m","blackbox"]
CMD ["api","--host","0.0.0.0"]
