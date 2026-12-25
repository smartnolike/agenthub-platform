import asyncio
import time
from typing import Any

from redis.asyncio import Redis

from app.core.config import get_settings


class InMemoryCache:
    """Fallback cache when Redis is unavailable (e.g., unit tests)."""

    def __init__(self) -> None:
        self._data: dict[str, tuple[Any, float | None]] = {}

    async def get(self, key: str) -> str | None:
        item = self._data.get(key)
        if not item:
            return None
        val, exp = item
        if exp is not None and time.time() > exp:
            self._data.pop(key, None)
            return None
        return str(val)

    async def set(self, key: str, value: Any, ex: int | None = None) -> None:
        exp = (time.time() + ex) if ex else None
        self._data[key] = (str(value), exp)

    async def delete(self, key: str) -> None:
        self._data.pop(key, None)

    async def incr(self, key: str) -> int:
        cur = int(await self.get(key) or 0) + 1
        exp = self._data.get(key, (None, None))[1]
        self._data[key] = (str(cur), exp)
        return cur

    async def decr(self, key: str) -> int:
        cur = int(await self.get(key) or 0) - 1
        exp = self._data.get(key, (None, None))[1]
        self._data[key] = (str(cur), exp)
        return cur

    async def incrbyfloat(self, key: str, amount: float) -> float:
        cur = float(await self.get(key) or 0.0) + amount
        exp = self._data.get(key, (None, None))[1]
        self._data[key] = (str(cur), exp)
        return cur

    async def expire(self, key: str, seconds: int) -> None:
        item = self._data.get(key)
        if item:
            self._data[key] = (item[0], time.time() + seconds)


_redis_client: Redis | InMemoryCache | None = None
_redis_loop: asyncio.AbstractEventLoop | None = None


async def get_redis() -> Redis | InMemoryCache:
    global _redis_client, _redis_loop
    current_loop = asyncio.get_running_loop()
    if _redis_client is not None and (_redis_loop is current_loop or isinstance(_redis_client, InMemoryCache)):
        return _redis_client
    settings = get_settings()
    try:
        client = Redis.from_url(settings.redis_url, decode_responses=True)
        await client.ping()
        _redis_client = client
        _redis_loop = current_loop
    except Exception:
        _redis_client = InMemoryCache()
        _redis_loop = current_loop
    return _redis_client
