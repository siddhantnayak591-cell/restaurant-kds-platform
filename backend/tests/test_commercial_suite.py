from decimal import Decimal
import pytest
from fastapi import HTTPException

from app.auth import (
    create_access_token,
    decode_access_token,
    generate_table_pin,
    hash_secret,
    sign_qr_token,
    verify_qr_token,
    verify_secret,
)
from app.billing_routes import CGST_RATE, SGST_RATE, _money
from app.copilot_routes import _r2
from app.main import app


def test_bcrypt_pin_hash_and_verify():
    hashed = hash_secret("1234")
    assert hashed != "1234"
    assert verify_secret("1234", hashed) is True
    assert verify_secret("9999", hashed) is False


def test_jwt_round_trip_preserves_role_and_station():
    token = create_access_token(
        {
            "sub": "user-1",
            "restaurant_id": "11111111-1111-1111-1111-111111111111",
            "role": "CHEF",
            "station_code": "GRILL",
        },
        expires_minutes=15,
    )
    decoded = decode_access_token(token)
    assert decoded["role"] == "CHEF"
    assert decoded["station_code"] == "GRILL"


def test_hmac_qr_sign_verify_and_tamper_rejection():
    rid = "11111111-1111-1111-1111-111111111111"
    sid = "22222222-2222-2222-2222-222222222222"
    pin = generate_table_pin()
    assert len(pin) == 6 and pin.isdigit()

    qr_token = sign_qr_token(rid, sid, pin)
    verified = verify_qr_token(qr_token)
    assert verified["restaurant_id"] == rid
    assert verified["session_id"] == sid
    assert verified["table_pin"] == pin

    tampered = qr_token[:-1] + ("A" if qr_token[-1] != "A" else "B")
    with pytest.raises(HTTPException) as exc:
        verify_qr_token(tampered)
    assert exc.value.status_code == 401


def test_exact_decimal_gst_and_split_math():
    subtotal = _money(Decimal("1450") * 90 + Decimal("4800") * 57)
    assert subtotal == Decimal("404100.00")

    cgst = _money(subtotal * CGST_RATE)
    sgst = _money(subtotal * SGST_RATE)
    total = _money(subtotal + cgst + sgst)
    assert cgst == Decimal("10102.50")
    assert sgst == Decimal("10102.50")
    assert total == Decimal("424305.00")
    assert _money(total / Decimal("2")) == Decimal("212152.50")
    assert _money(total / Decimal("4")) == Decimal("106076.25")


def test_copilot_rounding_helper():
    assert _r2(Decimal("14.9846")) == 14.98
    assert _r2(10.389) == 10.39


def test_all_phase_routers_mounted():
    paths = {route.path for route in app.routes}
    expected = {
        "/health",
        "/orders",
        "/auth/staff/login",
        "/auth/sessions/{session_id}/qr",
        "/auth/guest/exchange",
        "/inventory/ingredients",
        "/billing/sessions/{session_id}/check",
        "/billing/checks/{check_id}/payments",
        "/billing/audit-logs",
        "/safety/menu",
        "/safety/sessions/{session_id}/consent",
        "/safety/sessions/{session_id}/erase-pii",
        "/copilot/forecast",
        "/copilot/ask",
    }
    assert expected.issubset(paths)