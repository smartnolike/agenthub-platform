FROM python:3.12-slim AS builder

COPY --from=ghcr.io/astral-sh/uv:0.5.29 /uv /usr/local/bin/uv

WORKDIR /app
COPY pyproject.toml uv.lock* ./
RUN uv sync --frozen --no-dev --extra sandbox-gke

FROM python:3.12-slim AS runtime

RUN useradd -m -u 10001 agenthub
WORKDIR /app

COPY --from=builder /app/.venv /app/.venv
COPY app ./app
COPY alembic.ini ./alembic.ini

ENV PATH="/app/.venv/bin:$PATH"
ENV APP_ENV=production

USER agenthub
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]
