-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Multi-Tenant Restaurants
CREATE TABLE restaurants (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        VARCHAR(120) NOT NULL,
    theme_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Ephemeral Table Sessions (Prevents static QR abuse)
CREATE TABLE table_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    table_number    VARCHAR(16) NOT NULL,
    session_pin     VARCHAR(6) NOT NULL,
    vip_tier        VARCHAR(24) DEFAULT 'STANDARD',
    allergy_notes   TEXT[] DEFAULT '{}',
    status          VARCHAR(16) DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED')),
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Raw Ingredients (BOM Inventory)
CREATE TABLE ingredients (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    name            VARCHAR(120) NOT NULL,
    stock_qty       NUMERIC(10,3) NOT NULL CHECK (stock_qty >= 0),
    low_threshold   NUMERIC(10,3) NOT NULL DEFAULT 0,
    unit            VARCHAR(16) NOT NULL -- 'g', 'ml', 'pcs'
);

-- 4. Menu Items
CREATE TABLE menu_items (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    name            VARCHAR(120) NOT NULL,
    station_code    VARCHAR(32) NOT NULL, -- 'GRILL', 'GARDE_MANGER', 'PASTRY', 'BAR'
    price_cents     INT NOT NULL CHECK (price_cents >= 0),
    is_available    BOOLEAN DEFAULT TRUE
);

-- 5. Recipe Bill of Materials (Maps Menu Items -> Ingredients)
CREATE TABLE recipe_bom (
    menu_item_id    UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
    ingredient_id   UUID NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
    qty_required    NUMERIC(10,3) NOT NULL CHECK (qty_required > 0),
    PRIMARY KEY (menu_item_id, ingredient_id)
);

-- 6. Orders, Courses & Station Tickets
CREATE TABLE orders (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id      UUID NOT NULL REFERENCES table_sessions(id),
    restaurant_id   UUID NOT NULL REFERENCES restaurants(id),
    status          VARCHAR(24) DEFAULT 'CONFIRMED',
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE order_courses (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id        UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    course_number   INT NOT NULL CHECK (course_number >= 1),
    status          VARCHAR(24) DEFAULT 'HELD' CHECK (status IN ('HELD', 'FIRED', 'PLATED', 'SERVED')),
    fired_at        TIMESTAMPTZ,
    served_at       TIMESTAMPTZ
);

CREATE TABLE station_tickets (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id       UUID NOT NULL REFERENCES order_courses(id) ON DELETE CASCADE,
    station_code    VARCHAR(32) NOT NULL,
    items_json      JSONB NOT NULL,
    status          VARCHAR(24) DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'PREPPING', 'READY')),
    started_at      TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ
);

-- SEED DATA (Fixed UUIDs for easy local testing)
INSERT INTO restaurants (id, name, theme_json) VALUES
('11111111-1111-1111-1111-111111111111', 'L''Atelier Obsidian', '{"primary": "#1b365d", "accent": "#b45309"}');

INSERT INTO table_sessions (id, restaurant_id, table_number, session_pin, vip_tier, allergy_notes) VALUES
('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'T-04', '4829', 'VIP', ARRAY['Tree Nuts']);

INSERT INTO ingredients (id, restaurant_id, name, stock_qty, low_threshold, unit) VALUES
('33333333-3333-3333-3333-333333333331', '11111111-1111-1111-1111-111111111111', 'A5 Wagyu Striploin', 400.000, 200.000, 'g'),
('33333333-3333-3333-3333-333333333332', '11111111-1111-1111-1111-111111111111', 'Black Truffle', 50.000, 10.000, 'g'),
('33333333-3333-3333-3333-333333333333', '11111111-1111-1111-1111-111111111111', 'Hokkaido Scallop', 10.000, 2.000, 'pcs');

INSERT INTO menu_items (id, restaurant_id, name, station_code, price_cents) VALUES
('44444444-4444-4444-4444-444444444441', '11111111-1111-1111-1111-111111111111', 'Truffle A5 Wagyu', 'GRILL', 14500),
('44444444-4444-4444-4444-444444444442', '11111111-1111-1111-1111-111111111111', 'Seared Scallop Crudo', 'GARDE_MANGER', 3800);

-- 1 Truffle A5 Wagyu uses 200g Wagyu + 5g Truffle (So we only have enough for 2 orders!)
INSERT INTO recipe_bom (menu_item_id, ingredient_id, qty_required) VALUES
('44444444-4444-4444-4444-444444444441', '33333333-3333-3333-3333-333333333331', 200.000),
('44444444-4444-4444-4444-444444444441', '33333333-3333-3333-3333-333333333332', 5.000),
('44444444-4444-4444-4444-444444444442', '33333333-3333-3333-3333-333333333333', 3.000);