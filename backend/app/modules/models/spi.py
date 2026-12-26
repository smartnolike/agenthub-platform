import asyncio
import re
import uuid
from typing import Any, Protocol

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import AppError

_GCP_LOCATION_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
_GCP_PROJECT_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$")
_GCP_CONFIG_RE = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")
_GCP_MODEL_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,255}$")


def _validate_gcp_segment(value: str, pattern: re.Pattern[str], label: str) -> str:
    val = (value or "").strip()
    if not val or ".." in val or not pattern.fullmatch(val):
        raise AppError("VALIDATION_ERROR", f"Invalid GCP {label}: '{val[:64]}'", 422)
    return val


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

    async def embed(
        self,
        texts: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        task_type: str | None = None,
    ) -> list[list[float]]: ...

    async def rerank(
        self,
        query: str,
        documents: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        top_n: int | None = None,
        timeout_s: float = 15.0,
    ) -> list[dict[str, Any]]: ...


_GEMINI_THINKING_BUDGET = {"off": 0, "low": 1024, "medium": 4096, "high": 12288}
_ANTHROPIC_THINKING_BUDGET = {"low": 1024, "medium": 4096, "high": 10240}


def _parse_standard_rerank_response(data: Any, doc_count: int) -> list[dict[str, Any]]:
    """Parse Cohere/Jina/SiliconFlow/vLLM/Xinference/TEI rerank JSON responses."""
    raw_items: list[Any]
    if isinstance(data, list):
        # TEI returns a top-level list: [{"index": 0, "score": 0.91}, ...]
        raw_items = data
    elif isinstance(data, dict):
        raw_items = data.get("results") or data.get("data") or []
    else:
        raw_items = []

    parsed: list[dict[str, Any]] = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        idx = item.get("index")
        raw_score = item.get("relevance_score")
        if raw_score is None:
            raw_score = item.get("score")
        if idx is None or raw_score is None:
            continue
        idx_int = int(idx)
        if 0 <= idx_int < doc_count:
            parsed.append({"index": idx_int, "score": float(raw_score)})
    parsed.sort(key=lambda x: x["score"], reverse=True)
    return parsed


async def _call_standard_rerank_http(
    *,
    query: str,
    documents: list[str],
    model_id: str,
    base_url: str | None,
    secret: dict[str, Any],
    default_params: dict[str, Any],
    extra_headers: dict[str, str],
    extra_config: dict[str, Any],
    top_n: int | None = None,
    timeout_s: float = 15.0,
) -> list[dict[str, Any]]:
    """Execute standard `/rerank` HTTP request compatible with Cohere, Jina, SiliconFlow, vLLM, Xinference, and TEI."""
    from app.core.net import validate_outbound_url

    if not documents:
        return []

    raw_base = (base_url or "").strip().rstrip("/")
    if not raw_base:
        raise AppError("VALIDATION_ERROR", "Rerank provider requires a configured base_url", 422)
    url = raw_base if raw_base.endswith(("/rerank", "/rank")) else f"{raw_base}/rerank"
    validate_outbound_url(url, allow_internal=bool((extra_config or {}).get("_allow_internal", False)))

    headers: dict[str, str] = {"Content-Type": "application/json", **(extra_headers or {})}
    api_key = secret.get("api_key", "")
    if api_key and "Authorization" not in headers and "authorization" not in headers:
        headers["Authorization"] = f"Bearer {api_key}"

    payload: dict[str, Any] = {
        **(default_params or {}),
        "model": model_id,
        "query": query,
        "documents": documents,
        "top_n": min(top_n, len(documents)) if top_n else len(documents),
    }
    payload.setdefault("return_documents", False)

    proxy = (extra_config or {}).get("proxy") or None
    async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=False, proxy=proxy) as client:
        resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise AppError(
                "PROVIDER_ERROR",
                f"Rerank API returned HTTP {resp.status_code}: {resp.text[:300]}",
                502,
            )
        return _parse_standard_rerank_response(resp.json(), len(documents))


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

    async def embed(
        self,
        texts: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        task_type: str | None = None,
    ) -> list[list[float]]:
        from app.core.net import validate_outbound_url

        if not texts:
            return []
        raw_base = (base_url or "https://api.openai.com/v1").strip().rstrip("/")
        url = raw_base if raw_base.endswith("/embeddings") else f"{raw_base}/embeddings"
        validate_outbound_url(url, allow_internal=bool((extra_config or {}).get("_allow_internal", False)))
        headers: dict[str, str] = {"Content-Type": "application/json", **(extra_headers or {})}
        api_key = secret.get("api_key", "")
        if api_key:
            headers.setdefault("Authorization", f"Bearer {api_key}")
        payload: dict[str, Any] = {
            "model": model_id,
            "input": texts,
            "encoding_format": "float",
        }
        if (default_params or {}).get("dimensions"):
            payload["dimensions"] = int(default_params["dimensions"])

        proxy = (extra_config or {}).get("proxy") or None
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=False, proxy=proxy) as client:
            resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code >= 400:
                raise AppError(
                    "PROVIDER_ERROR",
                    f"Embedding API returned HTTP {resp.status_code}: {resp.text[:300]}",
                    502,
                )
            body = resp.json()
            items = sorted(body.get("data") or [], key=lambda x: int(x.get("index", 0)))
            vectors = [[float(v) for v in item["embedding"]] for item in items if "embedding" in item]
            if len(vectors) != len(texts):
                raise AppError(
                    "PROVIDER_ERROR",
                    f"Embedding API returned {len(vectors)} vectors for {len(texts)} inputs",
                    502,
                )
            return vectors

    async def rerank(
        self,
        query: str,
        documents: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        top_n: int | None = None,
        timeout_s: float = 15.0,
    ) -> list[dict[str, Any]]:
        return await _call_standard_rerank_http(
            query=query,
            documents=documents,
            model_id=model_id,
            base_url=base_url or "https://api.openai.com/v1",
            secret=secret,
            default_params=default_params,
            extra_headers=extra_headers,
            extra_config=extra_config,
            top_n=top_n,
            timeout_s=timeout_s,
        )


class RerankHttpAdapter:
    """Dedicated standard `/rerank` HTTP adapter (Cohere, Jina, SiliconFlow, vLLM, Xinference, TEI)."""

    provider_type = "rerank_http"

    async def health_check(self, base_url: str | None, secret: dict[str, Any], extra_config: dict[str, Any]) -> bool:
        from app.core.net import validate_outbound_url

        if not base_url:
            return False
        validate_outbound_url(base_url, allow_internal=bool((extra_config or {}).get("_allow_internal", False)))
        return True

    def build_langchain_model(
        self, model_id, base_url, secret, default_params, extra_headers, extra_config, reasoning_effort=None
    ):
        raise AppError("PROVIDER_ERROR", "Provider 'rerank_http' only supports rerank models, not chat models", 400)

    async def embed(
        self,
        texts: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        task_type: str | None = None,
    ) -> list[list[float]]:
        raise AppError("PROVIDER_ERROR", "Provider 'rerank_http' does not support embeddings", 400)

    async def rerank(
        self,
        query: str,
        documents: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        top_n: int | None = None,
        timeout_s: float = 15.0,
    ) -> list[dict[str, Any]]:
        return await _call_standard_rerank_http(
            query=query,
            documents=documents,
            model_id=model_id,
            base_url=base_url,
            secret=secret,
            default_params=default_params,
            extra_headers=extra_headers,
            extra_config=extra_config,
            top_n=top_n,
            timeout_s=timeout_s,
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

    async def embed(self, *args: Any, **kwargs: Any) -> list[list[float]]:
        raise AppError("PROVIDER_ERROR", "Anthropic provider does not support native embeddings", 400)

    async def rerank(self, *args: Any, **kwargs: Any) -> list[dict[str, Any]]:
        raise AppError("PROVIDER_ERROR", "Anthropic provider does not support native reranking", 400)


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

    async def embed(
        self,
        texts: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        task_type: str | None = None,
    ) -> list[list[float]]:
        from app.core.net import validate_outbound_url

        if not texts:
            return []
        api_key = secret.get("api_key", "")
        if not api_key:
            raise AppError("PROVIDER_ERROR", "Google GenAI provider requires an API key for embeddings", 422)
        norm_model = model_id if model_id.startswith("models/") else f"models/{model_id}"
        origin = (base_url or "https://generativelanguage.googleapis.com").strip().rstrip("/")
        if origin.endswith(("/v1beta", "/v1")):
            url = f"{origin}/{norm_model}:batchEmbedContents"
        else:
            url = f"{origin}/v1beta/{norm_model}:batchEmbedContents"
        validate_outbound_url(url, allow_internal=bool((extra_config or {}).get("_allow_internal", False)))

        requests_payload = []
        for t in texts:
            req_item: dict[str, Any] = {
                "model": norm_model,
                "content": {"parts": [{"text": t}]},
            }
            if task_type:
                req_item["taskType"] = task_type
            if (default_params or {}).get("dimensions"):
                req_item["outputDimensionality"] = int(default_params["dimensions"])
            requests_payload.append(req_item)

        headers = {"Content-Type": "application/json", "x-goog-api-key": api_key, **(extra_headers or {})}
        proxy = (extra_config or {}).get("proxy") or None
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=False, proxy=proxy) as client:
            resp = await client.post(url, headers=headers, json={"requests": requests_payload})
            if resp.status_code >= 400:
                raise AppError(
                    "PROVIDER_ERROR",
                    f"Google GenAI Embedding API returned HTTP {resp.status_code}: {resp.text[:300]}",
                    502,
                )
            body = resp.json()
            embeddings = body.get("embeddings") or []
            vectors = [[float(v) for v in emb.get("values") or []] for emb in embeddings]
            if len(vectors) != len(texts):
                raise AppError(
                    "PROVIDER_ERROR",
                    f"Google GenAI Embedding API returned {len(vectors)} vectors for {len(texts)} inputs",
                    502,
                )
            return vectors

    async def rerank(self, *args: Any, **kwargs: Any) -> list[dict[str, Any]]:
        raise AppError(
            "PROVIDER_ERROR",
            "Google GenAI API key provider does not support Ranking API; use vertex_ai or rerank_http",
            400,
        )


class VertexAIAdapter:
    """Google Cloud Vertex AI adapter (supports GKE Workload Identity ADC, Service Account JSON, Embeddings & Ranking API)."""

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

    async def _get_access_token(self, secret: dict[str, Any], extra_config: dict[str, Any]) -> str:
        creds = self._build_credentials(secret)
        if creds is None:
            if not (extra_config or {}).get("_allow_adc", True):
                raise AppError(
                    "VALIDATION_ERROR",
                    "Tenant-scoped Vertex AI provider requires a valid Service Account JSON secret",
                    422,
                )
            import google.auth

            creds, _ = await asyncio.to_thread(
                google.auth.default,
                scopes=["https://www.googleapis.com/auth/cloud-platform"],
            )

        def _refresh() -> str:
            from google.auth.transport.requests import Request as GoogleAuthRequest

            if not creds.valid or not creds.token:
                creds.refresh(GoogleAuthRequest())
            return str(creds.token)

        return await asyncio.to_thread(_refresh)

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

    async def embed(
        self,
        texts: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        task_type: str | None = None,
    ) -> list[list[float]]:
        if not texts:
            return []
        raw_project = (extra_config or {}).get("project_id") or (extra_config or {}).get("project")
        if not raw_project:
            raise AppError("VALIDATION_ERROR", "Vertex AI provider requires extra_config.project_id", 422)
        project = _validate_gcp_segment(str(raw_project), _GCP_PROJECT_RE, "project_id")
        location = _validate_gcp_segment(str((extra_config or {}).get("location") or "us-central1"), _GCP_LOCATION_RE, "location")
        safe_model = _validate_gcp_segment(str(model_id), _GCP_MODEL_ID_RE, "model_id")
        token = await self._get_access_token(secret, extra_config)

        host = "aiplatform.googleapis.com" if location == "global" else f"{location}-aiplatform.googleapis.com"
        url = (
            f"https://{host}/v1/projects/{project}"
            f"/locations/{location}/publishers/google/models/{safe_model}:predict"
        )
        instances = []
        for t in texts:
            inst: dict[str, Any] = {"content": t}
            if task_type:
                inst["task_type"] = task_type
            instances.append(inst)
        payload: dict[str, Any] = {"instances": instances}
        if (default_params or {}).get("dimensions"):
            payload["parameters"] = {"outputDimensionality": int(default_params["dimensions"])}

        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json", **(extra_headers or {})}
        proxy = (extra_config or {}).get("proxy") or None
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=False, proxy=proxy) as client:
            resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code >= 400:
                raise AppError(
                    "PROVIDER_ERROR",
                    f"Vertex AI Embedding API returned HTTP {resp.status_code}: {resp.text[:300]}",
                    502,
                )
            preds = resp.json().get("predictions") or []
            vectors = [[float(v) for v in (p.get("embeddings") or {}).get("values") or []] for p in preds]
            if len(vectors) != len(texts):
                raise AppError(
                    "PROVIDER_ERROR",
                    f"Vertex AI Embedding API returned {len(vectors)} vectors for {len(texts)} inputs",
                    502,
                )
            return vectors

    async def rerank(
        self,
        query: str,
        documents: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        top_n: int | None = None,
        timeout_s: float = 15.0,
    ) -> list[dict[str, Any]]:
        """Google Cloud Vertex AI Discovery Engine Ranking API (`semantic-ranker-default@latest`, etc.)."""
        if not documents:
            return []
        raw_project = (extra_config or {}).get("project_id") or (extra_config or {}).get("project")
        if not raw_project:
            raise AppError("VALIDATION_ERROR", "Vertex AI provider requires extra_config.project_id", 422)
        project = _validate_gcp_segment(str(raw_project), _GCP_PROJECT_RE, "project_id")
        ranking_location = _validate_gcp_segment(
            str((extra_config or {}).get("ranking_location") or "global"),
            _GCP_LOCATION_RE,
            "ranking_location",
        )
        ranking_config = _validate_gcp_segment(
            str((extra_config or {}).get("ranking_config") or "default_ranking_config"),
            _GCP_CONFIG_RE,
            "ranking_config",
        )
        token = await self._get_access_token(secret, extra_config)

        url = (
            f"https://discoveryengine.googleapis.com/v1/projects/{project}"
            f"/locations/{ranking_location}/rankingConfigs/{ranking_config}:rank"
        )
        payload: dict[str, Any] = {
            "model": model_id or "semantic-ranker-default@latest",
            "query": query,
            "records": [{"id": str(i), "content": doc} for i, doc in enumerate(documents)],
            "topN": min(top_n, len(documents)) if top_n else len(documents),
        }
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json", **(extra_headers or {})}
        proxy = (extra_config or {}).get("proxy") or None
        async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=False, proxy=proxy) as client:
            resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code >= 400:
                raise AppError(
                    "PROVIDER_ERROR",
                    f"Vertex AI Ranking API returned HTTP {resp.status_code}: {resp.text[:300]}",
                    502,
                )
            records = resp.json().get("records") or []
            parsed: list[dict[str, Any]] = []
            for rec in records:
                try:
                    idx = int(rec["id"])
                    score = float(rec.get("score", 0.0))
                except (KeyError, TypeError, ValueError):
                    continue
                if 0 <= idx < len(documents):
                    parsed.append({"index": idx, "score": score})
            parsed.sort(key=lambda x: x["score"], reverse=True)
            return parsed


class ProviderRegistry:
    def __init__(self) -> None:
        self._adapters: dict[str, ModelProviderAdapter] = {}
        self.register(OpenAICompatibleAdapter())
        self.register(RerankHttpAdapter())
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


async def _load_model_and_provider(
    db: AsyncSession,
    model_config_id: uuid.UUID,
    tenant_id: uuid.UUID | None,
):
    from app.modules.iam.deps import decrypt_secret
    from app.modules.models.models import ModelConfig, ModelProvider

    m_cfg = await db.get(ModelConfig, model_config_id)
    if not m_cfg or not m_cfg.enabled:
        raise AppError("RESOURCE_NOT_FOUND", "ModelConfig not found or disabled", 404)
    if m_cfg.scope == "tenant" and m_cfg.tenant_id != tenant_id:
        raise AppError("TENANT_FORBIDDEN", "ModelConfig belongs to another tenant", 403)

    prov = await db.get(ModelProvider, m_cfg.provider_id)
    if not prov or not prov.enabled:
        raise AppError("RESOURCE_NOT_FOUND", "ModelProvider not found or disabled", 404)
    if prov.scope == "tenant" and prov.tenant_id != tenant_id:
        raise AppError("TENANT_FORBIDDEN", "ModelProvider belongs to another tenant", 403)

    secret = (
        await decrypt_secret(db, prov.secret_id, tenant_id, resource_scope=prov.scope)
        if prov.secret_id
        else {}
    )
    extra_cfg = dict(prov.extra_config or {})
    extra_cfg["_allow_adc"] = prov.scope == "global"
    extra_cfg["_allow_internal"] = prov.scope == "global"
    adapter = provider_registry.get(prov.provider_type)
    return m_cfg, prov, secret, extra_cfg, adapter


async def _record_auxiliary_model_usage(
    *,
    billing_tenant_id: uuid.UUID | None,
    user_id: uuid.UUID | None,
    agent_id: uuid.UUID | None,
    trace_id: uuid.UUID | None,
    m_cfg: Any,
    prov: Any,
    input_tokens: int,
) -> float:
    """Best-effort billing meter for Embedding / Rerank calls using an isolated DB session."""
    if not billing_tenant_id or input_tokens <= 0:
        return 0.0
    try:
        from app.core.database import get_session_factory, new_uuid
        from app.modules.billing.service import record_usage_and_cost

        async with get_session_factory()() as bill_db:
            cost = await record_usage_and_cost(
                bill_db,
                tenant_id=billing_tenant_id,
                user_id=user_id,
                agent_id=agent_id,
                trace_id=trace_id or new_uuid(),
                span_id=new_uuid(),
                model_config_id=m_cfg.id,
                provider_type=prov.provider_type,
                model_name=m_cfg.model_id,
                input_tokens=input_tokens,
                output_tokens=0,
                input_price_per_1m=m_cfg.input_price_per_1m,
                output_price_per_1m=m_cfg.output_price_per_1m,
            )
            return float(cost)
    except Exception as exc:
        import logging

        logging.getLogger(__name__).warning("Failed to record auxiliary model billing usage: %s", exc)
        return 0.0


async def embed_texts_with_model(
    db: AsyncSession,
    model_config_id: uuid.UUID,
    tenant_id: uuid.UUID | None,
    texts: list[str],
    *,
    task_type: str = "RETRIEVAL_DOCUMENT",
    batch_size: int = 32,
    billing_tenant_id: uuid.UUID | None = None,
    user_id: uuid.UUID | None = None,
    agent_id: uuid.UUID | None = None,
    trace_id: uuid.UUID | None = None,
) -> tuple[list[list[float]], dict[str, Any]]:
    """Batch-embed texts via Model Gateway using the specified ModelConfig."""
    m_cfg, prov, secret, extra_cfg, adapter = await _load_model_and_provider(db, model_config_id, tenant_id)
    all_vectors: list[list[float]] = []
    for i in range(0, len(texts), batch_size):
        batch = texts[i : i + batch_size]
        vecs = await adapter.embed(
            texts=batch,
            model_id=m_cfg.model_id,
            base_url=prov.base_url,
            secret=secret,
            default_params=m_cfg.default_params or {},
            extra_headers=prov.extra_headers or {},
            extra_config=extra_cfg,
            task_type=task_type,
        )
        all_vectors.extend(vecs)

    est_tokens = max(1, sum(len(t or "") for t in texts) // 4) if texts else 0
    cost_usd = await _record_auxiliary_model_usage(
        billing_tenant_id=billing_tenant_id or tenant_id,
        user_id=user_id,
        agent_id=agent_id,
        trace_id=trace_id,
        m_cfg=m_cfg,
        prov=prov,
        input_tokens=est_tokens,
    )
    meta = {
        "model_config_id": str(m_cfg.id),
        "model_id": m_cfg.model_id,
        "display_name": m_cfg.display_name,
        "provider_type": prov.provider_type,
        "input_tokens": est_tokens,
        "cost_usd": cost_usd,
    }
    return all_vectors, meta


async def rerank_documents_with_model(
    db: AsyncSession,
    model_config_id: uuid.UUID,
    tenant_id: uuid.UUID | None,
    query: str,
    documents: list[str],
    *,
    top_n: int | None = None,
    timeout_s: float = 15.0,
    billing_tenant_id: uuid.UUID | None = None,
    user_id: uuid.UUID | None = None,
    agent_id: uuid.UUID | None = None,
    trace_id: uuid.UUID | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Rerank candidate documents via Model Gateway (standard `/rerank` HTTP or Vertex AI Ranking API)."""
    m_cfg, prov, secret, extra_cfg, adapter = await _load_model_and_provider(db, model_config_id, tenant_id)
    results = await adapter.rerank(
        query=query,
        documents=documents,
        model_id=m_cfg.model_id,
        base_url=prov.base_url,
        secret=secret,
        default_params=m_cfg.default_params or {},
        extra_headers=prov.extra_headers or {},
        extra_config=extra_cfg,
        top_n=top_n,
        timeout_s=timeout_s,
    )
    est_tokens = max(1, (len(query or "") + sum(len(d or "") for d in documents)) // 4) if documents else 0
    cost_usd = await _record_auxiliary_model_usage(
        billing_tenant_id=billing_tenant_id or tenant_id,
        user_id=user_id,
        agent_id=agent_id,
        trace_id=trace_id,
        m_cfg=m_cfg,
        prov=prov,
        input_tokens=est_tokens,
    )
    meta = {
        "model_config_id": str(m_cfg.id),
        "model_id": m_cfg.model_id,
        "display_name": m_cfg.display_name,
        "provider_type": prov.provider_type,
        "input_tokens": est_tokens,
        "cost_usd": cost_usd,
    }
    return results, meta
