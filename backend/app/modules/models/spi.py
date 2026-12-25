from typing import Any, Protocol

import httpx

from app.core.exceptions import AppError


class ModelProviderAdapter(Protocol):
    provider_type: str

    async def health_check(
        self,
        base_url: str | None,
        secret: dict[str, Any],
        extra_config: dict[str, Any],
    ) -> bool: ...

    def build_langchain_model(
        self,
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        reasoning_effort: str | None = None,
    ) -> Any: ...


_GEMINI_THINKING_BUDGET = {"off": 0, "low": 1024, "medium": 4096, "high": 12288}
_ANTHROPIC_THINKING_BUDGET = {"low": 1024, "medium": 4096, "high": 10240}


class OpenAICompatibleAdapter:
    provider_type = "openai_compatible"

    async def health_check(self, base_url: str | None, secret: dict[str, Any], extra_config: dict[str, Any]) -> bool:
        from app.core.net import validate_outbound_url

        url = (base_url or "https://api.openai.com/v1").rstrip("/") + "/models"
        validate_outbound_url(url, allow_internal=bool((extra_config or {}).get("_allow_internal", False)))
        api_key = secret.get("api_key", "")
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
            resp = await client.get(url, headers=headers)
            return resp.status_code < 400

    def build_langchain_model(
        self, model_id, base_url, secret, default_params, extra_headers, extra_config, reasoning_effort=None
    ):
        from langchain_openai import ChatOpenAI

        params = dict(default_params or {})
        params["stream_usage"] = True
        if reasoning_effort and reasoning_effort != "off" and any(
            k in model_id.lower() for k in ("o1", "o3", "o4", "gpt-5", "reasoner")
        ):
            params.setdefault("reasoning_effort", reasoning_effort)

        return ChatOpenAI(
            model=model_id,
            api_key=secret.get("api_key", "dummy"),
            base_url=base_url,
            default_headers=extra_headers or None,
            **params,
        )


class AnthropicAdapter:
    provider_type = "anthropic"

    async def health_check(self, base_url: str | None, secret: dict[str, Any], extra_config: dict[str, Any]) -> bool:
        return bool(secret.get("api_key"))

    def build_langchain_model(
        self, model_id, base_url, secret, default_params, extra_headers, extra_config, reasoning_effort=None
    ):
        from langchain_anthropic import ChatAnthropic

        kwargs: dict[str, Any] = {
            "model": model_id,
            "api_key": secret.get("api_key", ""),
            **default_params,
        }
        if base_url:
            kwargs["base_url"] = base_url
        if reasoning_effort in _ANTHROPIC_THINKING_BUDGET and "thinking" not in kwargs:
            budget = _ANTHROPIC_THINKING_BUDGET[reasoning_effort]
            kwargs["thinking"] = {"type": "enabled", "budget_tokens": budget}
            kwargs.setdefault("max_tokens", budget + 4096)
        return ChatAnthropic(**kwargs)


class GoogleGenAIAdapter:
    provider_type = "google_genai"

    async def health_check(self, base_url: str | None, secret: dict[str, Any], extra_config: dict[str, Any]) -> bool:
        return bool(secret.get("api_key"))

    def build_langchain_model(
        self, model_id, base_url, secret, default_params, extra_headers, extra_config, reasoning_effort=None
    ):
        from langchain_google_genai import ChatGoogleGenerativeAI

        kwargs: dict[str, Any] = {
            "model": model_id,
            "google_api_key": secret.get("api_key", ""),
            **default_params,
        }
        if reasoning_effort in _GEMINI_THINKING_BUDGET and "thinking_budget" not in kwargs:
            kwargs["thinking_budget"] = _GEMINI_THINKING_BUDGET[reasoning_effort]
        return ChatGoogleGenerativeAI(**kwargs)


class VertexAIAdapter:
    """Google Cloud Vertex AI adapter (supports GKE Workload Identity ADC & Service Account JSON)."""

    provider_type = "vertex_ai"

    def _build_credentials(self, secret: dict[str, Any]):
        sa_json = secret.get("service_account_json") or secret.get("api_key")
        if not sa_json:
            return None
        import json as _json

        from google.oauth2 import service_account

        if isinstance(sa_json, str):
            trimmed = sa_json.strip()
            if not trimmed.startswith("{"):
                return None
            info = _json.loads(trimmed)
        elif isinstance(sa_json, dict):
            info = sa_json
        else:
            return None
        return service_account.Credentials.from_service_account_info(
            info, scopes=["https://www.googleapis.com/auth/cloud-platform"]
        )

    async def health_check(self, base_url: str | None, secret: dict[str, Any], extra_config: dict[str, Any]) -> bool:
        project = extra_config.get("project_id") or extra_config.get("project")
        if not project:
            return False
        creds = self._build_credentials(secret)
        if creds is not None:
            return True
        if not extra_config.get("_allow_adc", True):
            raise AppError(
                "VALIDATION_ERROR",
                "Tenant-scoped Vertex AI provider requires a valid Service Account JSON secret",
                422,
            )
        # Fallback: verify GCP Application Default Credentials (e.g., GKE Workload Identity)
        import google.auth

        default_creds, _ = google.auth.default()
        return default_creds is not None

    def build_langchain_model(
        self, model_id, base_url, secret, default_params, extra_headers, extra_config, reasoning_effort=None
    ):
        from langchain_google_genai import ChatGoogleGenerativeAI

        project = extra_config.get("project_id") or extra_config.get("project")
        if not project:
            raise AppError("VALIDATION_ERROR", "Vertex AI provider requires extra_config.project_id", 422)
        location = extra_config.get("location") or "us-central1"
        creds = self._build_credentials(secret)
        if creds is None and not (extra_config or {}).get("_allow_adc", True):
            raise AppError(
                "VALIDATION_ERROR",
                "Tenant-scoped Vertex AI provider requires a valid Service Account JSON secret",
                422,
            )
        kwargs: dict[str, Any] = {
            "model": model_id,
            "vertexai": True,
            "project": project,
            "location": location,
            **default_params,
        }
        if reasoning_effort in _GEMINI_THINKING_BUDGET and "thinking_budget" not in kwargs:
            kwargs["thinking_budget"] = _GEMINI_THINKING_BUDGET[reasoning_effort]
        if creds is not None:
            kwargs["credentials"] = creds
        proxy = (extra_config or {}).get("proxy")
        if proxy:
            client_args = dict(kwargs.get("client_args") or {})
            client_args.setdefault("proxy", proxy)
            kwargs["client_args"] = client_args
        return ChatGoogleGenerativeAI(**kwargs)


class ProviderRegistry:
    def __init__(self) -> None:
        self._adapters: dict[str, ModelProviderAdapter] = {}
        self.register(OpenAICompatibleAdapter())
        self.register(AnthropicAdapter())
        self.register(GoogleGenAIAdapter())
        self.register(VertexAIAdapter())

    def register(self, adapter: ModelProviderAdapter) -> None:
        self._adapters[adapter.provider_type] = adapter

    def get(self, provider_type: str) -> ModelProviderAdapter:
        adapter = self._adapters.get(provider_type)
        if not adapter:
            raise AppError("PROVIDER_ERROR", f"Unsupported model provider_type: '{provider_type}'", 400)
        return adapter

    def list_types(self) -> list[str]:
        return sorted(self._adapters.keys())


provider_registry = ProviderRegistry()
