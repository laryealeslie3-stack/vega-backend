-- Everything Vega creates lives in the `vega` schema.
CREATE SCHEMA IF NOT EXISTS vega;
SET search_path TO vega, public;

-- =====================================================================
-- Vega backend — full table schema (PostgreSQL 14+)
-- Idempotent: safe to run more than once. Run migrations in numeric order (db/migrations/NNN_*.sql).
-- No extensions required (uses built-in gen_random_uuid(), PG13+).
-- Money columns are numeric(12,2) in USD. Geo uses plain lat/lng (no PostGIS).
-- =====================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
    version     text PRIMARY KEY,
    applied_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- IDENTITY
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email                text        NOT NULL,                       -- stored lower-cased by procedures
    phone                text,
    password_hash        text,                                        -- NULL for Google-only accounts
    name                 text        NOT NULL,
    avatar_url           text,
    role                 text        NOT NULL DEFAULT 'user'
                         CHECK (role IN ('user', 'vendor', 'serviceBoy', 'admin')),
    status               text        NOT NULL DEFAULT 'active'
                         CHECK (status IN ('active', 'inactive', 'suspended')),
    google_id            text,
    email_verified_at    timestamptz,
    must_change_password boolean     NOT NULL DEFAULT false,
    preferences          jsonb       NOT NULL DEFAULT '{"push": true, "sms": true, "email": true, "language": "en"}',
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email  ON users (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_google ON users (google_id) WHERE google_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_users_role_status   ON users (role, status);

CREATE TABLE IF NOT EXISTS refresh_tokens (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash  text        NOT NULL UNIQUE,
    family_id   uuid        NOT NULL,
    expires_at  timestamptz NOT NULL,
    revoked_at  timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_refresh_user   ON refresh_tokens (user_id);
CREATE INDEX IF NOT EXISTS ix_refresh_family ON refresh_tokens (family_id);

CREATE TABLE IF NOT EXISTS password_resets (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash  text        NOT NULL UNIQUE,
    expires_at  timestamptz NOT NULL,
    used_at     timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_pwreset_user ON password_resets (user_id);

CREATE TABLE IF NOT EXISTS device_tokens (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token       text        NOT NULL UNIQUE,                          -- Expo push token
    platform    text        CHECK (platform IN ('ios', 'android', 'web')),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_device_user ON device_tokens (user_id);

CREATE TABLE IF NOT EXISTS addresses (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    label       text        NOT NULL DEFAULT 'Home',
    line        text        NOT NULL,
    city        text,
    state       text,
    pincode     text,
    latitude    numeric(9, 6),
    longitude   numeric(9, 6),
    is_default  boolean     NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_addresses_user ON addresses (user_id);

-- ---------------------------------------------------------------------
-- VENDORS, CATALOG, SERVICE AREAS
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vendors (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id              uuid        NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
    business_name        text        NOT NULL,
    business_type        text        NOT NULL DEFAULT 'individual'
                         CHECK (business_type IN ('individual', 'company', 'partnership')),
    registration_number  text,
    gst_number           text,
    alternate_phone      text,
    address              text,
    city                 text,
    state                text,
    pincode              text,
    logo_url             text,
    status               text        NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'suspended')),
    reviewed_by          uuid        REFERENCES users (id),
    reviewed_at          timestamptz,
    rejection_reason     text,
    admin_notes          text,
    rating_avg           numeric(3, 2) NOT NULL DEFAULT 0,
    rating_count         integer     NOT NULL DEFAULT 0,
    stripe_account_id    text,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_vendors_status ON vendors (status);

CREATE TABLE IF NOT EXISTS vendor_documents (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id  uuid        NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
    url        text        NOT NULL,
    doc_type   text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_vdocs_vendor ON vendor_documents (vendor_id);

CREATE TABLE IF NOT EXISTS service_areas (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text        NOT NULL,
    city        text        NOT NULL,
    state       text        NOT NULL,
    pincode     text,
    latitude    numeric(9, 6),
    longitude   numeric(9, 6),
    radius_km   numeric(6, 2),
    is_active   boolean     NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (name, city, state)
);

CREATE TABLE IF NOT EXISTS vendor_areas (                        -- vendor "locations" in the app
    vendor_id   uuid        NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
    area_id     uuid        NOT NULL REFERENCES service_areas (id) ON DELETE CASCADE,
    radius_km   numeric(6, 2),                                    -- vendor-specific service radius
    is_active   boolean     NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (vendor_id, area_id)
);

CREATE TABLE IF NOT EXISTS categories (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text        NOT NULL UNIQUE,
    description text,
    icon        text,
    color       text,
    sort_order  integer     NOT NULL DEFAULT 0,
    is_active   boolean     NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS services (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id        uuid        NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
    category_id      uuid        NOT NULL REFERENCES categories (id),
    name             text        NOT NULL,
    description      text,
    base_price       numeric(12, 2) NOT NULL CHECK (base_price >= 0),
    duration_min     integer     NOT NULL DEFAULT 60 CHECK (duration_min > 0),
    images           text[]      NOT NULL DEFAULT '{}',
    status           text        NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'approved', 'rejected', 'inactive')),
    rejection_reason text,
    approved_at      timestamptz,                                 -- set on first approval (inactive != never approved)
    rating_avg       numeric(3, 2) NOT NULL DEFAULT 0,
    rating_count     integer     NOT NULL DEFAULT 0,
    total_bookings   integer     NOT NULL DEFAULT 0,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_services_vendor   ON services (vendor_id);
CREATE INDEX IF NOT EXISTS ix_services_category ON services (category_id, status);

CREATE TABLE IF NOT EXISTS service_area_map (
    service_id  uuid NOT NULL REFERENCES services (id) ON DELETE CASCADE,
    area_id     uuid NOT NULL REFERENCES service_areas (id) ON DELETE CASCADE,
    PRIMARY KEY (service_id, area_id)
);

CREATE TABLE IF NOT EXISTS service_requests (                    -- additional services requested by existing vendors
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id        uuid        NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
    category_id      uuid        NOT NULL REFERENCES categories (id),
    service_name     text        NOT NULL,
    description      text,
    price            numeric(12, 2) NOT NULL CHECK (price >= 0),
    duration_min     integer     NOT NULL DEFAULT 60,
    images           text[]      NOT NULL DEFAULT '{}',
    area_ids         uuid[]      NOT NULL DEFAULT '{}',
    status           text        NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'approved', 'rejected')),
    reviewed_by      uuid        REFERENCES users (id),
    reviewed_at      timestamptz,
    rejection_reason text,
    notes            text,
    service_id       uuid        REFERENCES services (id),       -- set after approval
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_sreq_vendor ON service_requests (vendor_id, status);

CREATE TABLE IF NOT EXISTS service_boys (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       uuid        NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
    vendor_id     uuid        NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
    is_online     boolean     NOT NULL DEFAULT false,
    latitude      numeric(9, 6),
    longitude     numeric(9, 6),
    last_seen_at  timestamptz,
    rating_avg    numeric(3, 2) NOT NULL DEFAULT 0,
    rating_count  integer     NOT NULL DEFAULT 0,
    completed_jobs integer    NOT NULL DEFAULT 0,
    on_time_rate  numeric(5, 2) NOT NULL DEFAULT 100,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_sboys_vendor ON service_boys (vendor_id);

CREATE TABLE IF NOT EXISTS vendor_availability (                 -- weekly working hours
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id    uuid     NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
    day_of_week  smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),   -- 0 = Sunday
    start_time   time     NOT NULL DEFAULT '09:00',
    end_time     time     NOT NULL DEFAULT '17:00',
    UNIQUE (vendor_id, day_of_week)
);

CREATE TABLE IF NOT EXISTS vendor_time_off (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id  uuid        NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
    starts_at  timestamptz NOT NULL,
    ends_at    timestamptz NOT NULL,
    reason     text,
    CHECK (ends_at > starts_at)
);

-- ---------------------------------------------------------------------
-- PRICING & PLATFORM SETTINGS
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pricing_rules (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    category_id  uuid        REFERENCES categories (id) ON DELETE CASCADE,
    rule_key     text        NOT NULL,                              -- e.g. 'bedrooms.2', 'cleaning_type.deep'
    label        text,
    rule_type    text        NOT NULL CHECK (rule_type IN ('fixed', 'multiplier', 'surcharge')),
    value        numeric(12, 4) NOT NULL,
    version      integer     NOT NULL DEFAULT 1,
    is_active    boolean     NOT NULL DEFAULT true,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (category_id, rule_key, version)
);

CREATE TABLE IF NOT EXISTS platform_settings (
    key         text PRIMARY KEY,
    value       jsonb       NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform_settings (key, value) VALUES
    ('platform_fee',            '5'),
    ('tax_rate',                '0.08'),
    ('commission_pct',          '15'),
    ('cancellation_window_h',   '24'),
    ('booking_expiry_min',      '30')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS promotions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code           text        UNIQUE,
    title          text        NOT NULL,
    banner_url     text,
    discount_type  text        CHECK (discount_type IN ('percent', 'fixed')),
    value          numeric(12, 2),
    category_id    uuid        REFERENCES categories (id),
    valid_from     timestamptz,
    valid_to       timestamptz,
    usage_limit    integer,
    used_count     integer     NOT NULL DEFAULT 0,
    is_active      boolean     NOT NULL DEFAULT true,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS promo_redemptions (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    promotion_id  uuid        NOT NULL REFERENCES promotions (id),
    user_id       uuid        NOT NULL REFERENCES users (id),
    booking_id    uuid,
    created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- BOOKINGS
-- ---------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS booking_code_seq START 1;

CREATE TABLE IF NOT EXISTS bookings (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code               text        NOT NULL UNIQUE,                 -- VG-2026-000123
    user_id            uuid        NOT NULL REFERENCES users (id),
    vendor_id          uuid        NOT NULL REFERENCES vendors (id),
    service_id         uuid        NOT NULL REFERENCES services (id),
    service_boy_id     uuid        REFERENCES service_boys (id),
    address            jsonb       NOT NULL,                        -- snapshot of the service address
    latitude           numeric(9, 6),
    longitude          numeric(9, 6),
    scheduled_at       timestamptz NOT NULL,
    duration_min       integer     NOT NULL,
    instructions       text,
    selections         jsonb       NOT NULL DEFAULT '{}',
    subtotal           numeric(12, 2) NOT NULL DEFAULT 0,
    platform_fee       numeric(12, 2) NOT NULL DEFAULT 0,
    tax                numeric(12, 2) NOT NULL DEFAULT 0,
    discount           numeric(12, 2) NOT NULL DEFAULT 0,
    total              numeric(12, 2) NOT NULL DEFAULT 0,
    pricing_version    integer     NOT NULL DEFAULT 1,
    status             text        NOT NULL DEFAULT 'payment_pending'
                       CHECK (status IN ('payment_pending', 'quote_requested', 'pending', 'confirmed', 'assigned',
                                         'on_way', 'arrived', 'in_progress', 'completed', 'cancelled', 'rejected')),
    payment_status     text        NOT NULL DEFAULT 'unpaid'
                       CHECK (payment_status IN ('unpaid', 'paid', 'refunded', 'partially_refunded', 'failed')),
    cancelled_by       uuid        REFERENCES users (id),
    cancel_reason      text,
    started_at         timestamptz,
    completed_at       timestamptz,
    customer_signature text,
    idempotency_key    text,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bookings_idem ON bookings (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_bookings_user       ON bookings (user_id, status);
CREATE INDEX IF NOT EXISTS ix_bookings_vendor     ON bookings (vendor_id, status);
CREATE INDEX IF NOT EXISTS ix_bookings_sboy       ON bookings (service_boy_id, status);
CREATE INDEX IF NOT EXISTS ix_bookings_scheduled  ON bookings (scheduled_at);

CREATE TABLE IF NOT EXISTS booking_items (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id  uuid           NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    kind        text           NOT NULL CHECK (kind IN ('base', 'extra', 'surcharge', 'fee', 'tax', 'discount')),
    label       text           NOT NULL,
    amount      numeric(12, 2) NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_bitems_booking ON booking_items (booking_id);

CREATE TABLE IF NOT EXISTS booking_events (                      -- audit trail + admin "recent activity"
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id  uuid        NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    from_status text,
    to_status   text        NOT NULL,
    actor_id    uuid        REFERENCES users (id),
    note        text,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_bevents_booking ON booking_events (booking_id, created_at);

CREATE TABLE IF NOT EXISTS job_media (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id  uuid        NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    kind        text        NOT NULL CHECK (kind IN ('before', 'after', 'completion', 'signature')),
    url         text        NOT NULL,
    created_by  uuid        REFERENCES users (id),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_jmedia_booking ON job_media (booking_id);

CREATE TABLE IF NOT EXISTS job_notes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id  uuid        NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    author_id   uuid        NOT NULL REFERENCES users (id),
    body        text        NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS job_issues (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id  uuid        NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    reported_by uuid        NOT NULL REFERENCES users (id),
    body        text        NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- MONEY (Stripe, USD)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wallets (
    user_id     uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    balance     numeric(12, 2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
    updated_at  timestamptz    NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wallet_transactions (                 -- append-only ledger
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        uuid           NOT NULL REFERENCES users (id),
    type           text           NOT NULL CHECK (type IN ('topup', 'payment', 'refund', 'adjustment')),
    amount         numeric(12, 2) NOT NULL,                       -- signed: + credit, - debit
    balance_after  numeric(12, 2) NOT NULL,
    reference      text,                                          -- booking id / stripe id
    created_at     timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_wtx_user ON wallet_transactions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payments (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id         uuid           REFERENCES bookings (id),
    user_id            uuid           NOT NULL REFERENCES users (id),
    provider           text           NOT NULL DEFAULT 'stripe',
    provider_ref       text           UNIQUE,                     -- Stripe PaymentIntent id
    amount             numeric(12, 2) NOT NULL,
    currency           text           NOT NULL DEFAULT 'usd',
    status             text           NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded', 'partially_refunded')),
    method             text,
    purpose            text           NOT NULL DEFAULT 'booking' CHECK (purpose IN ('booking', 'wallet_topup')),
    created_at         timestamptz    NOT NULL DEFAULT now(),
    updated_at         timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_payments_booking ON payments (booking_id);

CREATE TABLE IF NOT EXISTS payouts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient_id  uuid           NOT NULL REFERENCES users (id),
    amount        numeric(12, 2) NOT NULL,
    status        text           NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed')),
    period_start  date,
    period_end    date,
    provider_ref  text,
    created_at    timestamptz    NOT NULL DEFAULT now(),
    paid_at       timestamptz
);

CREATE TABLE IF NOT EXISTS earnings (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id      uuid           NOT NULL UNIQUE REFERENCES bookings (id),
    vendor_id       uuid           NOT NULL REFERENCES vendors (id),
    service_boy_id  uuid           REFERENCES service_boys (id),
    gross           numeric(12, 2) NOT NULL,
    platform_cut    numeric(12, 2) NOT NULL,
    vendor_amount   numeric(12, 2) NOT NULL,
    service_boy_amount numeric(12, 2) NOT NULL DEFAULT 0,
    status          text           NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
    payout_id       uuid           REFERENCES payouts (id),
    created_at      timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_earnings_vendor ON earnings (vendor_id);
CREATE INDEX IF NOT EXISTS ix_earnings_sboy   ON earnings (service_boy_id);

CREATE TABLE IF NOT EXISTS stripe_events (                       -- webhook idempotency
    event_id     text PRIMARY KEY,
    type         text        NOT NULL,
    received_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- ENGAGEMENT
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reviews (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id      uuid     NOT NULL UNIQUE REFERENCES bookings (id),
    user_id         uuid     NOT NULL REFERENCES users (id),
    vendor_id       uuid     NOT NULL REFERENCES vendors (id),
    service_id      uuid     REFERENCES services (id),
    service_boy_id  uuid     REFERENCES service_boys (id),
    rating          smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment         text,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_reviews_vendor ON reviews (vendor_id);

CREATE TABLE IF NOT EXISTS conversations (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id  uuid        NOT NULL UNIQUE REFERENCES bookings (id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id  uuid        NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    sender_id        uuid        NOT NULL REFERENCES users (id),
    body             text        NOT NULL,
    read_at          timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_messages_conv ON messages (conversation_id, created_at);

CREATE TABLE IF NOT EXISTS complaints (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id  uuid        REFERENCES bookings (id),
    raised_by   uuid        NOT NULL REFERENCES users (id),
    priority    text        NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
    status      text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
    subject     text,
    description text        NOT NULL,
    resolution  text,
    resolved_by uuid        REFERENCES users (id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_complaints_status ON complaints (status, priority);

CREATE TABLE IF NOT EXISTS notifications (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    type        text        NOT NULL,
    title       text        NOT NULL,
    body        text,
    data        jsonb       NOT NULL DEFAULT '{}',
    read_at     timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_notif_user ON notifications (user_id, read_at, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_audit_log (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id    uuid        NOT NULL REFERENCES users (id),
    action      text        NOT NULL,
    entity      text,
    entity_id   text,
    details     jsonb       NOT NULL DEFAULT '{}',
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DO $$
DECLARE t text;
BEGIN
    FOR t IN
        SELECT c.table_name
        FROM information_schema.columns c
        JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
        WHERE c.table_schema = current_schema() AND c.column_name = 'updated_at' AND tb.table_type = 'BASE TABLE'
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_' || t || '_updated_at' AND tgrelid = (quote_ident(current_schema()) || '.' || quote_ident(t))::regclass
        ) THEN
            EXECUTE format(
                'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at()',
                'trg_' || t || '_updated_at', t);
        END IF;
    END LOOP;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('001_schema') ON CONFLICT DO NOTHING;
