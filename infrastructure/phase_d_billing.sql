-- Phase D: Billing, Split Checks, GST Invoicing & Immutable Audit Logs

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS price_inr NUMERIC(10, 2) NOT NULL DEFAULT 0.00;

-- Backfill L'Atelier Obsidian tasting menu pricing
UPDATE menu_items
SET price_inr = 1450.00
WHERE id = '44444444-4444-4444-4444-444444444442'::uuid;

UPDATE menu_items
SET price_inr = 4800.00
WHERE id = '44444444-4444-4444-4444-444444444441'::uuid;

CREATE SEQUENCE IF NOT EXISTS gst_invoice_seq START 1;

CREATE TABLE IF NOT EXISTS checks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    session_id UUID NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
    status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'PARTIALLY_PAID', 'PAID', 'VOIDED')),
    subtotal_inr NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    service_charge_inr NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    cgst_inr NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    sgst_inr NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    total_inr NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    invoice_number VARCHAR(32) UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ,
    UNIQUE (restaurant_id, session_id)
);

CREATE TABLE IF NOT EXISTS payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    check_id UUID NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    method VARCHAR(24) NOT NULL
        CHECK (method IN ('UPI', 'CARD', 'CASH', 'RAZORPAY_MOCK')),
    amount_inr NUMERIC(12, 2) NOT NULL CHECK (amount_inr > 0),
    tip_inr NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (tip_inr >= 0),
    reference_code VARCHAR(64),
    idempotency_key VARCHAR(128) UNIQUE,
    recorded_by VARCHAR(128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_check_id ON payments(check_id);

CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    actor_id VARCHAR(128) NOT NULL,
    actor_role VARCHAR(32) NOT NULL,
    action VARCHAR(64) NOT NULL,
    entity_type VARCHAR(32) NOT NULL,
    entity_id VARCHAR(128) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_restaurant_created
    ON audit_logs(restaurant_id, created_at DESC);