import ipaddress
import socket
from urllib.parse import urlparse

from app.core.config import get_settings
from app.core.exceptions import AppError

_BLOCKED_METADATA_HOSTS = {
    "169.254.169.254",
    "169.254.170.2",
    "metadata.google.internal",
    "metadata.goog",
    "fd00:ec2::254",
}

_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")


def _check_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address, host: str, allow_internal: bool) -> None:
    # Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:169.254.169.254 or ::ffff:127.0.0.1)
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        ip_obj = ip_obj.ipv4_mapped

    # Always block cloud metadata endpoints regardless of allow_internal
    if str(ip_obj) in _BLOCKED_METADATA_HOSTS or (isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj.is_link_local):
        raise AppError("RBAC_DENIED", f"Access to link-local / cloud metadata address is forbidden: {host}", 403)

    if allow_internal:
        return

    if (
        not ip_obj.is_global
        or ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_reserved
        or ip_obj.is_multicast
        or ip_obj.is_unspecified
        or (isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in _CGNAT_NET)
    ):
        raise AppError("RBAC_DENIED", f"Outbound access to non-global IP is blocked: {host}", 403)


def validate_outbound_url(url: str, *, allow_internal: bool = False) -> None:
    """Validate an outbound HTTP(S) URL against SSRF, cloud metadata, and private/internal IPs."""
    parsed = urlparse((url or "").strip())
    if parsed.scheme not in ("http", "https"):
        raise AppError("VALIDATION_ERROR", f"Disallowed URL scheme: '{parsed.scheme}'", 422)
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise AppError("VALIDATION_ERROR", "URL must include a valid hostname", 422)

    if host in _BLOCKED_METADATA_HOSTS:
        raise AppError("RBAC_DENIED", "Access to cloud metadata endpoint is forbidden", 403)

    settings = get_settings()
    effective_allow_internal = allow_internal or settings.allow_internal_egress or settings.app_env == "development"

    if not effective_allow_internal and host in ("localhost", "localhost.localdomain"):
        raise AppError("RBAC_DENIED", "Localhost access blocked unless internal egress is permitted", 403)

    # 1. Literal IP check
    try:
        ip_obj = ipaddress.ip_address(host)
        _check_ip(ip_obj, host, effective_allow_internal)
        return
    except ValueError:
        pass

    # 2. DNS resolution check (guards against DNS rebinding / internal hostnames in production)
    if not effective_allow_internal:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
        except socket.gaierror:
            return  # Let the HTTP client report standard DNS resolution failure
        for info in infos:
            addr_str = info[4][0]
            try:
                _check_ip(ipaddress.ip_address(addr_str), host, effective_allow_internal)
            except ValueError:
                continue
