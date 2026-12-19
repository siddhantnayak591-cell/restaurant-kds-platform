-- Phase A: Staff RBAC table & active table session support
CREATE TABLE IF NOT EXISTS staff_users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    full_name       VARCHAR(120) NOT NULL,
    email           VARCHAR(160) NOT NULL,
    role            VARCHAR(24) NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'SERVER', 'CHEF', 'EXPO')),
    station_code    VARCHAR(32),
    secret_hash     VARCHAR(255) NOT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (restaurant_id, email)
);

CREATE INDEX IF NOT EXISTS idx_staff_users_lookup
    ON staff_users (email, is_active);
ALTER TABLE table_sessions ADD COLUMN IF NOT EXISTS pin_code VARCHAR(12);
