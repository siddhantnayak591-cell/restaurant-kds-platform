-- Phase E: Allergen Safety & India DPDP Act 2023 Privacy Compliance

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS allergens TEXT[] NOT NULL DEFAULT '{}';

UPDATE menu_items
SET allergens = ARRAY['SHELLFISH', 'SOY']
WHERE id = '44444444-4444-4444-4444-444444444442'::uuid;

UPDATE menu_items
SET allergens = ARRAY['DAIRY']
WHERE id = '44444444-4444-4444-4444-444444444441'::uuid;

CREATE TABLE IF NOT EXISTS guest_privacy_consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    session_id UUID NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
    consent_given BOOLEAN NOT NULL DEFAULT FALSE,
    consent_purpose VARCHAR(64) NOT NULL DEFAULT 'ORDER_FULFILLMENT',
    allergen_flags TEXT[] NOT NULL DEFAULT '{}',
    erased_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (restaurant_id, session_id)
);