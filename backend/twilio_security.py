"""
SolarFix Voice — Twilio Webhook HMAC-SHA1 Signature Verification
Implements Twilio's official X-Twilio-Signature specification using stdlib hmac/hashlib.
"""
import base64
import hashlib
import hmac
import os
import re
from typing import Mapping, Optional

_SAFE_HOST_RE = re.compile(r"^[A-Za-z0-9.-]+(?::\d{1,5})?$")


def sanitize_host_header(raw_host: Optional[str], fallback: str = "localhost:8000") -> str:
    """Validate host header against safe hostname[:port] format and optional allowlist."""
    candidate = (raw_host or "").split(",", 1)[0].strip().splitlines()[0] if (raw_host or "").strip() else ""
    if not candidate or not _SAFE_HOST_RE.match(candidate) or ".." in candidate:
        return fallback
    allowed_env = os.environ.get("TWILIO_ALLOWED_HOSTS", "").strip()
    if allowed_env:
        allowed = {h.strip().lower() for h in allowed_env.split(",") if h.strip()}
        host_only = candidate.split(":", 1)[0].lower()
        if candidate.lower() not in allowed and host_only not in allowed:
            return fallback
    return candidate


def compute_twilio_signature(
    url: str, params: Optional[Mapping[str, str]], auth_token: str
) -> str:
    """Compute the base64 HMAC-SHA1 X-Twilio-Signature for a webhook URL and form params."""
    payload = url
    if params:
        for key in sorted(params.keys()):
            payload += f"{key}{params[key]}"
    digest = hmac.new(
        auth_token.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha1,
    ).digest()
    return base64.b64encode(digest).decode("ascii")


def verify_twilio_signature(
    url: str,
    params: Optional[Mapping[str, str]],
    signature: str,
    auth_token: Optional[str] = None,
) -> bool:
    """Verify an incoming X-Twilio-Signature header using constant-time comparison."""
    token = auth_token if auth_token is not None else os.environ.get("TWILIO_AUTH_TOKEN", "")
    if not token or not signature:
        return False
    expected = compute_twilio_signature(url, params, token)
    return hmac.compare_digest(expected, signature.strip())


def reconstruct_request_url(headers: Mapping[str, str], path: str, query: str = "") -> str:
    """Reconstruct the externally visible webhook URL using validated reverse-proxy headers."""
    lowered = {k.lower(): v for k, v in headers.items()}
    raw_proto = lowered.get("x-forwarded-proto", "https").split(",", 1)[0].strip().lower()
    proto = raw_proto if raw_proto in {"http", "https"} else "https"
    raw_host = lowered.get("x-forwarded-host", "") or lowered.get("host", "")
    host = sanitize_host_header(raw_host, fallback="localhost:8000")
    normalized_path = path if path.startswith("/") else f"/{path}"
    full = f"{proto}://{host}{normalized_path}"
    if query:
        full += f"?{query}"
    return full


def is_twilio_verification_enforced() -> bool:
    """Enforce signature verification whenever TWILIO_AUTH_TOKEN is set or flag is enabled."""
    flag = os.environ.get("TWILIO_VERIFY_SIGNATURE", "").strip().lower()
    if flag in {"1", "true", "yes"}:
        return True
    return bool(os.environ.get("TWILIO_AUTH_TOKEN", "").strip())
