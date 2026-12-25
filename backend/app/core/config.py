from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    app_name: str = "AgentHub Platform"
    secret_key: str = "dev-jwt-secret-change-me-in-production-min-32-chars"
    vault_master_key: str = "dev-master-key-32-bytes-exact-len!"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    allow_internal_egress: bool = False

    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    refresh_token_expire_days: int = 14

    database_url: str = "postgresql+asyncpg://agenthub:agenthub@localhost:5432/agenthub"
    database_url_sync: str = "postgresql://agenthub:agenthub@localhost:5432/agenthub"

    redis_url: str = "redis://localhost:6379/0"

    storage_backend: str = "local"  # local | s3
    local_storage_path: str = "./data/storage"
    s3_endpoint_url: str = "http://localhost:9000"
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_bucket: str = "agenthub-artifacts"

    sandbox_provider: str = "docker"  # docker | gke_agent_sandbox
    sandbox_sweeper_enabled: bool = True
    docker_sandbox_image: str = "python:3.12-slim"
    gke_sandbox_namespace: str = "agent-sandboxes"
    gke_sandbox_warm_pool: str = "python-std"

    bootstrap_admin_email: str = "admin@agenthub.local"
    bootstrap_admin_password: str = "Admin123!ChangeMe"


@lru_cache
def get_settings() -> Settings:
    return Settings()
