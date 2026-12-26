import asyncio
from pathlib import Path
from typing import Protocol

from app.core.config import get_settings


class ObjectStorage(Protocol):
    async def put_bytes(self, key: str, data: bytes) -> str: ...
    async def get_bytes(self, key: str) -> bytes: ...
    async def exists(self, key: str) -> bool: ...
    async def delete(self, key: str) -> None: ...


class LocalObjectStorage:
    """Local filesystem storage for dev and single-node lightweight deployments."""

    def __init__(self, base_dir: str | None = None):
        self._root = Path(base_dir or get_settings().local_storage_path).resolve()
        self._root.mkdir(parents=True, exist_ok=True)

    def _resolve(self, key: str) -> Path:
        clean = key.lstrip("/")
        target = (self._root / clean).resolve()
        if not target.is_relative_to(self._root):
            raise ValueError("Invalid storage key path traversal detected")
        return target

    async def put_bytes(self, key: str, data: bytes) -> str:
        target = self._resolve(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return f"local://{key.lstrip('/')}"

    async def get_bytes(self, key: str) -> bytes:
        clean = key.removeprefix("local://")
        return self._resolve(clean).read_bytes()

    async def exists(self, key: str) -> bool:
        clean = key.removeprefix("local://")
        return self._resolve(clean).exists()

    async def delete(self, key: str) -> None:
        clean = key.removeprefix("local://")
        self._resolve(clean).unlink(missing_ok=True)


class S3ObjectStorage:
    """S3-compatible object storage driver (RustFS, MinIO, AWS S3, GCS S3-interop)."""

    def __init__(
        self,
        endpoint_url: str | None = None,
        access_key: str | None = None,
        secret_key: str | None = None,
        bucket: str | None = None,
    ):
        import boto3
        from botocore.config import Config

        settings = get_settings()
        self._bucket = bucket or settings.s3_bucket
        self._client = boto3.client(
            "s3",
            endpoint_url=endpoint_url or settings.s3_endpoint_url,
            aws_access_key_id=access_key or settings.s3_access_key,
            aws_secret_access_key=secret_key or settings.s3_secret_key,
            region_name="us-east-1",
            config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
        )
        self._bucket_ready = False

    def _ensure_bucket_sync(self) -> None:
        if self._bucket_ready:
            return
        try:
            self._client.head_bucket(Bucket=self._bucket)
        except Exception:
            self._client.create_bucket(Bucket=self._bucket)
        self._bucket_ready = True

    def _strip_uri(self, key: str) -> str:
        prefix = f"s3://{self._bucket}/"
        if key.startswith(prefix):
            return key[len(prefix):]
        return key.lstrip("/")

    async def put_bytes(self, key: str, data: bytes) -> str:
        obj_key = self._strip_uri(key)

        def _put() -> None:
            self._ensure_bucket_sync()
            self._client.put_object(Bucket=self._bucket, Key=obj_key, Body=data)

        await asyncio.to_thread(_put)
        return f"s3://{self._bucket}/{obj_key}"

    async def get_bytes(self, key: str) -> bytes:
        obj_key = self._strip_uri(key)

        def _get() -> bytes:
            resp = self._client.get_object(Bucket=self._bucket, Key=obj_key)
            return resp["Body"].read()

        return await asyncio.to_thread(_get)

    async def exists(self, key: str) -> bool:
        obj_key = self._strip_uri(key)

        def _head() -> bool:
            try:
                self._client.head_object(Bucket=self._bucket, Key=obj_key)
                return True
            except Exception:
                return False

        return await asyncio.to_thread(_head)

    async def delete(self, key: str) -> None:
        obj_key = self._strip_uri(key)

        def _del() -> None:
            self._client.delete_object(Bucket=self._bucket, Key=obj_key)

        await asyncio.to_thread(_del)


_storage: ObjectStorage | None = None


def get_storage() -> ObjectStorage:
    global _storage
    if _storage is None:
        settings = get_settings()
        if settings.storage_backend.lower() == "s3":
            _storage = S3ObjectStorage()
        else:
            _storage = LocalObjectStorage()
    return _storage
