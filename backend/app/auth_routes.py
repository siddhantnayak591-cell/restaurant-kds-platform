from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from app.auth import (
    create_access_token,
    generate_table_pin,
    require_roles,
    sign_qr_token,
    verify_qr_token,
    verify_secret,
)
from app.db import db_state

router = APIRouter(prefix="/auth", tags=["auth"])


class StaffLoginRequest(BaseModel):
    restaurant_id: UUID
    email: str
    secret: str  # Password or 4-digit terminal PIN


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    role: str
    station_code: str | None = None
    restaurant_id: str


class QrLinkResponse(BaseModel):
    session_id: str
    table_pin: str
    qr_token: str
    qr_path: str


class GuestExchangeRequest(BaseModel):
    qr_token: str


@router.post("/staff/login", response_model=TokenResponse)
async def staff_login(payload: StaffLoginRequest):
    """Authenticate a staff member and issue a role-scoped JWT."""
    async with db_state.pg_pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT id, restaurant_id, role, station_code, secret_hash
            FROM staff_users
            WHERE restaurant_id = $1::uuid AND email = $2 AND is_active = TRUE
            """,
            str(payload.restaurant_id),
            payload.email.strip().lower(),
        )

    if not row or not verify_secret(payload.secret, row["secret_hash"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or PIN",
        )

    claims = {
        "sub": str(row["id"]),
        "restaurant_id": str(row["restaurant_id"]),
        "role": row["role"],
        "station_code": row["station_code"],
    }
    token = create_access_token(claims, expires_minutes=480)  # 8-hour shift
    return TokenResponse(
        access_token=token,
        role=row["role"],
        station_code=row["station_code"],
        restaurant_id=str(row["restaurant_id"]),
    )


@router.post("/sessions/{session_id}/qr", response_model=QrLinkResponse)
async def issue_table_qr(
    session_id: UUID,
    user: dict = Depends(require_roles("OWNER", "MANAGER", "SERVER")),
):
    """Rotate a table session's 6-digit PIN and return an HMAC-SHA256 signed QR link."""
    new_pin = generate_table_pin()
    async with db_state.pg_pool.acquire() as conn:
        updated = await conn.fetchval(
            """
            UPDATE table_sessions
            SET pin_code = $1
            WHERE id = $2::uuid AND restaurant_id = $3::uuid AND status = 'ACTIVE'
            RETURNING id
            """,
            new_pin,
            str(session_id),
            user["restaurant_id"],
        )

    if not updated:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Active table session not found for this restaurant",
        )

    qr_token = sign_qr_token(user["restaurant_id"], str(session_id), new_pin)
    return QrLinkResponse(
        session_id=str(session_id),
        table_pin=new_pin,
        qr_token=qr_token,
        qr_path=f"/t/{qr_token}",
    )


@router.post("/guest/exchange", response_model=TokenResponse)
async def exchange_guest_qr(payload: GuestExchangeRequest):
    """Exchange a valid HMAC-SHA256 signed QR token for a guest-scoped JWT."""
    verified = verify_qr_token(payload.qr_token)
    async with db_state.pg_pool.acquire() as conn:
        active = await conn.fetchval(
            """
            SELECT 1 FROM table_sessions
            WHERE id = $1::uuid
              AND restaurant_id = $2::uuid
              AND pin_code = $3
              AND status = 'ACTIVE'
            """,
            verified["session_id"],
            verified["restaurant_id"],
            verified["table_pin"],
        )

    if not active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Table session is closed or QR code expired",
        )

    claims = {
        "sub": f"guest:{verified['session_id']}",
        "restaurant_id": verified["restaurant_id"],
        "session_id": verified["session_id"],
        "role": "GUEST",
    }
    token = create_access_token(claims, expires_minutes=180)
    return TokenResponse(
        access_token=token,
        role="GUEST",
        restaurant_id=verified["restaurant_id"],
    )