-- =====================================================================
-- OPTIONAL — only if you ALREADY ran the migrations and the objects are in the `public` schema.
-- Moves every Vega table, view, sequence and function from public into the `vega` schema (data is kept).
-- A fresh installation does not need this: the migrations create everything in `vega` directly.
-- Run once, in a transaction, ideally with the API stopped.
-- =====================================================================
BEGIN;
CREATE SCHEMA IF NOT EXISTS vega;

DO $$
DECLARE r record;
BEGIN
    -- tables (their indexes, constraints and triggers move with them)
    FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
              AND tablename IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN
                  ('schema_migrations','users','refresh_tokens','password_resets','device_tokens','addresses','vendors','vendor_documents',
                   'service_areas','vendor_areas','categories','services','service_area_map','service_requests','service_boys',
                   'vendor_availability','vendor_time_off','pricing_rules','platform_settings','promotions','promo_redemptions','bookings',
                   'booking_items','booking_events','job_media','job_notes','job_issues','wallets','wallet_transactions','payments',
                   'payouts','earnings','stripe_events','reviews','conversations','messages','complaints','notifications',
                   'admin_audit_log','vendor_categories','quote_requests','vendor_pricing_overrides')) LOOP
        EXECUTE format('ALTER TABLE public.%I SET SCHEMA vega', r.tablename);
    END LOOP;

    -- views
    FOR r IN SELECT viewname FROM pg_views WHERE schemaname = 'public' AND viewname LIKE 'v\_%' LOOP
        EXECUTE format('ALTER VIEW public.%I SET SCHEMA vega', r.viewname);
    END LOOP;

    -- sequences that are not owned by a column
    IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relname = 'booking_code_seq' AND c.relkind = 'S') THEN
        ALTER SEQUENCE public.booking_code_seq SET SCHEMA vega;
    END IF;

    -- functions
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND (p.proname LIKE 'fn\_%') LOOP
        EXECUTE format('ALTER FUNCTION %s SET SCHEMA vega', r.sig);
    END LOOP;
END $$;
COMMIT;

-- Tip: also make `vega` the default for the account the API connects with, so plain SQL tools see it:
--   ALTER ROLE <your_api_user> SET search_path TO vega, public;
