import io
import zipfile
from pathlib import Path

import pytest

from app.core.config import get_settings
from app.core.exceptions import AppError
from app.core.net import validate_outbound_url
from app.core.storage import LocalObjectStorage
from app.modules.iam.deps import _api_key_role, _has_scope
from app.modules.models.spi import VertexAIAdapter
from app.modules.runtime.router import _SAFE_INLINE_IMAGE_MIMES, _safe_disposition_filename
from app.modules.skills.parser import extract_uploaded_archive


def test_ssrf_blocks_cloud_metadata_and_private_ips(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "app_env", "production")
    monkeypatch.setattr(settings, "allow_internal_egress", False)

    # Cloud metadata always blocked even with allow_internal=True
    for bad in (
        "http://169.254.169.254/latest/meta-data/",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://[::ffff:169.254.169.254]/",
    ):
        with pytest.raises(AppError) as exc:
            validate_outbound_url(bad, allow_internal=True)
        assert exc.value.status_code == 403

    # Private / loopback / CGNAT blocked in production when allow_internal=False
    for internal in (
        "http://127.0.0.1:8000/healthz",
        "http://localhost:8000/healthz",
        "http://10.0.0.5/api",
        "http://100.64.0.1/api",
        "http://[::ffff:127.0.0.1]/api",
    ):
        with pytest.raises(AppError) as exc:
            validate_outbound_url(internal, allow_internal=False)
        assert exc.value.status_code == 403

    # Disallowed scheme blocked
    with pytest.raises(AppError) as exc:
        validate_outbound_url("file:///etc/passwd")
    assert exc.value.status_code == 422

    # Public IP allowed
    validate_outbound_url("https://8.8.8.8/dns-query", allow_internal=False)


def test_local_storage_blocks_sibling_prefix_traversal(tmp_path: Path):
    base = tmp_path / "storage"
    sibling = tmp_path / "storage_evil"
    sibling.mkdir(parents=True)
    storage = LocalObjectStorage(str(base))

    with pytest.raises(ValueError):
        storage._resolve("../storage_evil/secret.txt")


def test_artifact_download_security_helpers():
    assert "image/png" in _SAFE_INLINE_IMAGE_MIMES
    assert "image/svg+xml" not in _SAFE_INLINE_IMAGE_MIMES
    assert "text/html" not in _SAFE_INLINE_IMAGE_MIMES
    assert _safe_disposition_filename('evil"\r\nX-Inject: 1.png') == "evilX-Inject: 1.png"


def test_api_key_role_and_scope_mapping():
    assert _api_key_role(["agent:run"]) == "member"
    assert _api_key_role(["agents:write"]) == "developer"
    assert _api_key_role(["*"]) == "tenant_admin"
    assert _has_scope(["agent:run"], "agent:run")
    assert _has_scope(["agent:*"], "agent:run")
    assert not _has_scope(["agent:run"], "secrets:write")


def test_vertex_ai_blocks_tenant_adc_fallback():
    adapter = VertexAIAdapter()
    with pytest.raises(AppError) as exc:
        adapter.build_langchain_model(
            model_id="gemini-2.5-flash",
            base_url=None,
            secret={},
            default_params={},
            extra_headers={},
            extra_config={"project_id": "demo-proj", "_allow_adc": False},
        )
    assert exc.value.status_code == 422


def test_skill_zip_bomb_file_count_limit():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for i in range(105):
            zf.writestr(f"file_{i}.txt", "x")
    with pytest.raises(AppError) as exc:
        extract_uploaded_archive("many.zip", buf.getvalue())
    assert exc.value.status_code == 422
