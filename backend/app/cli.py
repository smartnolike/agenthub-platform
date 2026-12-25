"""Operational CLI for AgentHub Platform (production bootstrap, maintenance)."""

import asyncio
import sys

from app.main import _bootstrap_initial_data


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if not args or args[0] not in ("bootstrap-admin",):
        print("Usage: python -m app.cli bootstrap-admin")
        return 1

    if args[0] == "bootstrap-admin":
        asyncio.run(_bootstrap_initial_data())
        print("Idempotent bootstrap-admin completed (Platform Admin + Platform Core workspace ensured).")
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
