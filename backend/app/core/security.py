import hashlib
import json
import os
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import get_settings

_ph = PasswordHasher()


def hash_password(password: str) -> str:
    return _ph.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return _ph.verify(password_hash, password)
    except VerifyMismatchError:
        return False


def create_access_token(subject: str, extra_claims: dict[str, Any] | None = None) -> str:
    settings = get_settings()
    now = datetime.now(UTC)
    payload: dict[str, Any] = {
        "sub": subject,
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=settings.access_token_expire_minutes)).timestamp()),
    }
    if extra_claims:
        payload.update(extra_claims)
    return jwt.encode(payload, settings.secret_key, algorithm=settings.jwt_algorithm)


def create_refresh_token(subject: str, jti: str) -> str:
    settings = get_settings()
    now = datetime.now(UTC)
    payload = {
        "sub": subject,
        "jti": jti,
        "type": "refresh",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(days=settings.refresh_token_expire_days)).timestamp()),
    }
    return jwt.encode(payload, settings.secret_key, algorithm=settings.jwt_algorithm)


def decode_token(token: str) -> dict[str, Any]:
    settings = get_settings()
    return jwt.decode(token, settings.secret_key, algorithms=[settings.jwt_algorithm])


def generate_api_key() -> tuple[str, str, str]:
    """Return (plaintext_key, key_prefix, sha256_hash)."""
    raw = secrets.token_urlsafe(32)
    plaintext = f"aghub_sk_{raw}"
    prefix = plaintext[:18]
    digest = hashlib.sha256(plaintext.encode("utf-8")).hexdigest()
    return plaintext, prefix, digest


def hash_api_key(plaintext: str) -> str:
    return hashlib.sha256(plaintext.encode("utf-8")).hexdigest()


class EnvelopeVault:
    """AES-256-GCM envelope encryption for tenant & global credentials."""

    def __init__(self, master_key_str: str | None = None):
        raw = (master_key_str or get_settings().vault_master_key).encode("utf-8")
        # Derive a fixed 32-byte KEK via SHA-256 to guarantee valid AES-256 key length.
        self._kek = hashlib.sha256(raw).digest()

    def encrypt_dict(self, secret_data: dict[str, Any]) -> tuple[bytes, bytes, bytes]:
        """Return (encrypted_dek, ciphertext, nonce)."""
        dek = os.urandom(32)
        dek_nonce = os.urandom(12)
        encrypted_dek = dek_nonce + AESGCM(self._kek).encrypt(dek_nonce, dek, None)

        data_nonce = os.urandom(12)
        plaintext = json.dumps(secret_data, ensure_ascii=False).encode("utf-8")
        ciphertext = AESGCM(dek).encrypt(data_nonce, plaintext, None)
        return encrypted_dek, ciphertext, data_nonce

    def decrypt_dict(self, encrypted_dek: bytes, ciphertext: bytes, nonce: bytes) -> dict[str, Any]:
        dek_nonce, enc_dek_body = encrypted_dek[:12], encrypted_dek[12:]
        dek = AESGCM(self._kek).decrypt(dek_nonce, enc_dek_body, None)
        plaintext = AESGCM(dek).decrypt(nonce, ciphertext, None)
        return json.loads(plaintext.decode("utf-8"))
