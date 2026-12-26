"""Optional Enterprise Edition (`app.ee`) extension hooks.

In the open-source community edition, `app.ee` does not exist and all hooks
are safe no-ops. Enterprise builds can drop modules under `backend/app/ee/`
without modifying core files, keeping upstream merges conflict-free.
"""

from __future__ import annotations

import importlib
import inspect
import logging
from types import ModuleType
from typing import Any

from fastapi import FastAPI

logger = logging.getLogger(__name__)

_EE_MODULE_CACHE: ModuleType | None = None
_EE_CHECKED = False


def get_ee_module() -> ModuleType | None:
    global _EE_MODULE_CACHE, _EE_CHECKED
    if not _EE_CHECKED:
        _EE_CHECKED = True
        try:
            _EE_MODULE_CACHE = importlib.import_module("app.ee")
            logger.info("Loaded optional enterprise extension module: app.ee")
        except ModuleNotFoundError as exc:
            if exc.name == "app.ee":
                _EE_MODULE_CACHE = None
            else:
                raise
    return _EE_MODULE_CACHE


def register_ee_models() -> None:
    mod = get_ee_module()
    if mod and hasattr(mod, "register_models"):
        mod.register_models()


def register_ee_routers(app: FastAPI, api_prefix: str = "/api/v1") -> None:
    mod = get_ee_module()
    if mod and hasattr(mod, "register_routers"):
        mod.register_routers(app, api_prefix=api_prefix)


async def run_ee_startup(app: FastAPI) -> None:
    mod = get_ee_module()
    if mod and hasattr(mod, "on_startup"):
        res = mod.on_startup(app)
        if inspect.isawaitable(res):
            await res


async def run_ee_shutdown(app: FastAPI) -> None:
    mod = get_ee_module()
    if mod and hasattr(mod, "on_shutdown"):
        res = mod.on_shutdown(app)
        if inspect.isawaitable(res):
            await res


def get_ee_runtime_tools(ctx: Any) -> list[Any]:
    mod = get_ee_module()
    if mod and hasattr(mod, "build_runtime_tools"):
        return list(mod.build_runtime_tools(ctx) or [])
    return []
