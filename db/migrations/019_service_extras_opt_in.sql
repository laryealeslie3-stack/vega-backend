-- 019: extras are offered with a service only when its vendor switched them on.
-- Until now an extra the vendor left alone was offered too, without being stored. Those choices are written
-- down here once, so services and requests that already exist keep exactly the extras their vendor was shown.
CREATE OR REPLACE FUNCTION pg_temp.with_extras(p_vendor uuid, p_category uuid, p_current jsonb) RETURNS jsonb LANGUAGE sql AS $$
    SELECT p_current || COALESCE(jsonb_object_agg(r.rule_key, jsonb_build_object('enabled', COALESCE(o.is_enabled, true)) || COALESCE(p_current -> r.rule_key, '{}'::jsonb)), '{}'::jsonb)
      FROM vega.categories c
     CROSS JOIN LATERAL vega.fn_pricing_for_slug(c.slug) r
      LEFT JOIN vega.vendor_pricing_overrides o ON o.vendor_id = p_vendor AND o.category_id = p_category AND o.rule_key = r.rule_key
     WHERE c.id = p_category AND c.slug IN ('home', 'car', 'office') AND r.rule_key LIKE 'extra.%';
$$;

DO $$
BEGIN
    -- Once only: running it again must not switch on extras for services added later
    IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '019_service_extras_opt_in') THEN
        UPDATE services SET pricing_overrides = pg_temp.with_extras(vendor_id, category_id, pricing_overrides);
        UPDATE service_requests SET pricing_overrides = pg_temp.with_extras(vendor_id, category_id, pricing_overrides) WHERE status = 'pending';
    END IF;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('019_service_extras_opt_in') ON CONFLICT DO NOTHING;
