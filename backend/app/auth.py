import base64
import hashlib
import hmac
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

import bcrypt
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

# Load from environment variables in production (never hardcode secrets in Git)
JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY", "dev-only-jwt-secret-change-me-32bytes!")
QR_SIGNING_SECRET = os.getenv("QR_SIGNING_SECRET", "dev-only-qr-secret-change-me-32bytes!")
JWT_ALGORITHM = "HS256"

# Valid RBAC roles for staff and guest sessions
STAFF_ROLES = {"OWNER", "MANAGER", "SERVER", "CHEF", "EXPO"}
ALL_ROLES = STAFF_ROLES | {"GUEST"}

_bearer = HTTPBearer(auto_error=False)


# ---------------------------------------------------------------------------
# Password / Terminal PIN Hashing (bcrypt)
# ---------------------------------------------------------------------------
def hash_secret(plain: str) -> str:
    """Hash a staff password or 4-digit terminal PIN using bcrypt."""
    return bcrypt.hashpw(plain.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_secret(plain: str, hashed: str) -> bool:
    """Verify a plaintext password/PIN against a stored bcrypt hash."""
    try:
        return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("utf-8"))
    except ValueError:
        return False


# ---------------------------------------------------------------------------
# JWT Creation & Verification (HTTP + Socket.IO)
# ---------------------------------------------------------------------------
def create_access_token(
    claims: dict[str, Any],
    expires_minutes: int = 120,
) -> str:
    """Create a signed, short-lived JWT embedding sub, restaurant_id, role, etc."""
    now = datetime.now(timezone.utc)
    payload = {
        **claims,
        "iat": now,
        "exp": now + timedelta(minutes=expires_minutes),
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> dict[str, Any]:
    """Decode and validate a JWT. Raises HTTP 401 if invalid or expired."""
    try:
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token expired",
        )
    except jwt.PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token",
        )

    if payload.get("role") not in ALL_ROLES or not payload.get("restaurant_id"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Malformed token claims",
        )
    return payload


# ---------------------------------------------------------------------------
# FastAPI Auth & RBAC Dependencies
# ---------------------------------------------------------------------------
async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict[str, Any]:
    """Extract and validate Bearer JWT from Authorization header."""
    if not credentials or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Bearer token",
        )
    return decode_access_token(credentials.credentials)


def require_roles(*allowed_roles: str):
    """Dependency factory enforcing RBAC (e.g., Depends(require_roles('CHEF', 'EXPO')))."""
    allowed = set(allowed_roles)

    async def _checker(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
        if user.get("role") not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{user.get('role')}' is not authorized for this action",
            )
        return user

    return _checker


# ---------------------------------------------------------------------------
# Ephemeral HMAC-SHA256 Signed QR Table Tokens
# ---------------------------------------------------------------------------
def generate_table_pin() -> str:
    """Generate a random 6-digit table PIN for host/guest confirmation."""
    return f"{secrets.randbelow(1_000_000):06d}"


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


def sign_qr_token(restaurant_id: str, session_id: str, table_pin: str) -> str:
    """
    Create a URL-safe HMAC-SHA256 signed QR token: <payload_b64>.<sig_b64>
    Encodes restaurant_id, session_id, and table_pin so tampering invalidates it.
    """
    raw = f"{restaurant_id}:{session_id}:{table_pin}".encode("utf-8")
    payload_b64 = _b64url_encode(raw)
    sig = hmac.new(
        QR_SIGNING_SECRET.encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{payload_b64}.{_b64url_encode(sig)}"


def verify_qr_token(token: str) -> dict[str, str]:
    """
    Verify an HMAC-SHA256 QR token using constant-time comparison.
    Returns {'restaurant_id', 'session_id', 'table_pin'} or raises HTTP 401.
    """
    try:
        payload_b64, sig_b64 = token.split(".", 1)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid QR token format",
        )

    expected_sig = hmac.new(
        QR_SIGNING_SECRET.encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).digest()
    if not hmac.compare_digest(sig_b64, _b64url_encode(expected_sig)):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Tampered or invalid QR signature",
        )

    try:
        restaurant_id, session_id, table_pin = _b64url_decode(payload_b64).decode("utf-8").split(":", 2)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Corrupted QR token payload",
        )

    return {
        "restaurant_id": restaurant_id,
        "session_id": session_id,
        "table_pin": table_pin,
    }