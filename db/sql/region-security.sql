-- Grants, row-level security, login lookup and the append-only audit log for a regional
-- database (Part 1 section 5). Roles pb_app and pb_admin are created by roles.sql.
--
-- The application starts every transaction with
--   SELECT set_config('app.role', ..., true), set_config('app.user_id', ..., true), ...
-- and the policies read those settings through the helper functions below.
-- Role 'system' is only ever set by server-side coordinator code, never from client input.

-- ---------------------------------------------------------------- context helpers

/** Returns the application role of the current transaction (buyer, seller, customer_service, admin, system). */
CREATE FUNCTION app_role() RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.role', true), '') $$;

/** Returns the logged-in user's id, or NULL. */
CREATE FUNCTION app_user_id() RETURNS bigint
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::bigint $$;

/** Returns the logged-in buyer's id, or NULL. */
CREATE FUNCTION app_buyer_id() RETURNS bigint
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.buyer_id', true), '')::bigint $$;

/** Returns the logged-in seller's id, or NULL. */
CREATE FUNCTION app_seller_id() RETURNS bigint
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.seller_id', true), '')::bigint $$;

/** Returns true for server-side code and customer service, which may see all orders of the region. */
CREATE FUNCTION app_is_staff() RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('app.role', true), '') IN ('system', 'customer_service'), false) $$;

-- ---------------------------------------------------------------- grants: pb_app

GRANT USAGE ON SCHEMA public TO pb_app, pb_admin;
GRANT USAGE ON SEQUENCE pb_id_seq TO pb_app, pb_admin;
GRANT EXECUTE ON FUNCTION app_role(), app_user_id(), app_buyer_id(), app_seller_id(), app_is_staff(), region_of_id(bigint) TO pb_app, pb_admin;

-- Catalog copies and region info: read only.
GRANT SELECT ON vehicle_model, part, compatibility, fx_rate, catalog_version, region_info TO pb_app, pb_admin;

-- app_user: every column except password_hash can be read; login goes through auth_lookup().
GRANT SELECT (user_id, email, role, display_name, country, buyer_id, seller_id, created_at) ON app_user TO pb_app;
GRANT INSERT ON app_user TO pb_app;
GRANT UPDATE (display_name) ON app_user TO pb_app;

GRANT SELECT, INSERT, UPDATE ON
  buyer, buyer_private, seller, warehouse, listing, stock, reservation, review,
  cart_item, customer_order, order_line, payment, delivery,
  seller_order, seller_order_line, payout, twopc_log
TO pb_app;
GRANT DELETE ON cart_item, reservation TO pb_app;
GRANT SELECT, INSERT ON audit_log TO pb_app;

-- ---------------------------------------------------------------- grants: pb_admin
-- Non-personal data only: no buyer_private, no ship_to_* columns, no e-mail addresses.

GRANT SELECT ON buyer, seller, warehouse, listing, stock, reservation, review,
  customer_order, order_line, payment, delivery, seller_order_line, payout,
  twopc_log, audit_log TO pb_admin;
GRANT SELECT (seller_order_id, order_id, delivery_id, seller_id, buyer_ref, buyer_region,
  status, total_amount, currency, carrier, tracking_code, customs_required, created_at, shipped_at)
  ON seller_order TO pb_admin;
GRANT SELECT (user_id, role, country, created_at) ON app_user TO pb_admin;
GRANT INSERT ON audit_log TO pb_admin;

-- Failover and synchronous/asynchronous switching by the health monitor (Part 1 section 12.1).
GRANT EXECUTE ON FUNCTION pg_promote(boolean, integer) TO pb_admin;
GRANT EXECUTE ON FUNCTION pg_reload_conf() TO pb_admin;
GRANT ALTER SYSTEM ON PARAMETER synchronous_standby_names TO pb_admin;

-- ---------------------------------------------------------------- row-level security

ALTER TABLE app_user          ENABLE ROW LEVEL SECURITY;
ALTER TABLE buyer             ENABLE ROW LEVEL SECURITY;
ALTER TABLE buyer_private     ENABLE ROW LEVEL SECURITY;
ALTER TABLE seller            ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse         ENABLE ROW LEVEL SECURITY;
ALTER TABLE listing           ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock             ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservation       ENABLE ROW LEVEL SECURITY;
ALTER TABLE review            ENABLE ROW LEVEL SECURITY;
ALTER TABLE cart_item         ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_order    ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_line        ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment           ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery          ENABLE ROW LEVEL SECURITY;
ALTER TABLE seller_order      ENABLE ROW LEVEL SECURITY;
ALTER TABLE seller_order_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout            ENABLE ROW LEVEL SECURITY;
ALTER TABLE twopc_log         ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log         ENABLE ROW LEVEL SECURITY;

-- app_user: own row; registration is done by server code as 'system'.
CREATE POLICY app_user_own ON app_user FOR SELECT TO pb_app
  USING (user_id = (SELECT app_user_id()) OR (SELECT app_role()) = 'system');
CREATE POLICY app_user_insert ON app_user FOR INSERT TO pb_app
  WITH CHECK ((SELECT app_role()) = 'system');
CREATE POLICY app_user_update ON app_user FOR UPDATE TO pb_app
  USING (user_id = (SELECT app_user_id()));

-- buyer and buyer_private: the buyer themself, customer service and server code.
CREATE POLICY buyer_own ON buyer FOR ALL TO pb_app
  USING (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_is_staff()))
  WITH CHECK (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_role()) = 'system');
CREATE POLICY buyer_private_own ON buyer_private FOR ALL TO pb_app
  USING (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_is_staff()))
  WITH CHECK (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_role()) = 'system');

-- seller and warehouse: public profile; only the seller (or server code) changes it.
CREATE POLICY seller_read ON seller FOR SELECT TO pb_app USING (true);
CREATE POLICY seller_insert ON seller FOR INSERT TO pb_app
  WITH CHECK ((SELECT app_role()) = 'system');
CREATE POLICY seller_update ON seller FOR UPDATE TO pb_app
  USING (seller_id = (SELECT app_seller_id()) OR (SELECT app_role()) = 'system');
CREATE POLICY warehouse_read ON warehouse FOR SELECT TO pb_app USING (true);
CREATE POLICY warehouse_write ON warehouse FOR INSERT TO pb_app
  WITH CHECK (seller_id = (SELECT app_seller_id()) OR (SELECT app_role()) = 'system');
CREATE POLICY warehouse_update ON warehouse FOR UPDATE TO pb_app
  USING (seller_id = (SELECT app_seller_id()) OR (SELECT app_role()) = 'system');

-- listing: buyers see active listings; sellers see and change only their own (Part 1 5.2).
CREATE POLICY listing_read ON listing FOR SELECT TO pb_app
  USING (status = 'active' OR seller_id = (SELECT app_seller_id()) OR (SELECT app_is_staff()));
CREATE POLICY seller_own_listings ON listing FOR UPDATE TO pb_app
  USING (seller_id = (SELECT app_seller_id()) OR (SELECT app_role()) = 'system')
  WITH CHECK (seller_id = (SELECT app_seller_id()) OR (SELECT app_role()) = 'system');
CREATE POLICY seller_own_listings_insert ON listing FOR INSERT TO pb_app
  WITH CHECK (seller_id = (SELECT app_seller_id()) OR (SELECT app_role()) = 'system');

-- stock: readable by everyone; changed by the owning seller or by checkout (system).
CREATE POLICY stock_read ON stock FOR SELECT TO pb_app USING (true);
CREATE POLICY stock_insert ON stock FOR INSERT TO pb_app
  WITH CHECK ((SELECT app_role()) = 'system' OR EXISTS (
    SELECT 1 FROM listing l WHERE l.listing_id = stock.listing_id AND l.seller_id = (SELECT app_seller_id())));
CREATE POLICY stock_update ON stock FOR UPDATE TO pb_app
  USING ((SELECT app_role()) = 'system' OR EXISTS (
    SELECT 1 FROM listing l WHERE l.listing_id = stock.listing_id AND l.seller_id = (SELECT app_seller_id())));

-- reservation: everyone may count holds (availability), only the holder changes them.
CREATE POLICY reservation_read ON reservation FOR SELECT TO pb_app USING (true);
CREATE POLICY reservation_insert ON reservation FOR INSERT TO pb_app
  WITH CHECK (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_role()) = 'system');
CREATE POLICY reservation_change ON reservation FOR UPDATE TO pb_app
  USING (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_role()) = 'system');
CREATE POLICY reservation_delete ON reservation FOR DELETE TO pb_app
  USING (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_role()) = 'system');

-- review: public; written by the buyer.
CREATE POLICY review_read ON review FOR SELECT TO pb_app USING (true);
CREATE POLICY review_insert ON review FOR INSERT TO pb_app
  WITH CHECK (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_role()) = 'system');

-- cart_item: the buyer's own cart.
CREATE POLICY cart_own ON cart_item FOR ALL TO pb_app
  USING (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_role()) = 'system')
  WITH CHECK (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_role()) = 'system');

-- customer_order: own orders, customer service of this region and server code.
CREATE POLICY customer_order_own ON customer_order FOR ALL TO pb_app
  USING (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_is_staff()))
  WITH CHECK (buyer_id = (SELECT app_buyer_id()) OR (SELECT app_is_staff()));
-- order_line, payment and delivery inherit the rule from customer_order.
CREATE POLICY order_line_via_order ON order_line FOR ALL TO pb_app
  USING (EXISTS (SELECT 1 FROM customer_order o WHERE o.order_id = order_line.order_id))
  WITH CHECK (EXISTS (SELECT 1 FROM customer_order o WHERE o.order_id = order_line.order_id));
CREATE POLICY payment_via_order ON payment FOR ALL TO pb_app
  USING (EXISTS (SELECT 1 FROM customer_order o WHERE o.order_id = payment.order_id))
  WITH CHECK (EXISTS (SELECT 1 FROM customer_order o WHERE o.order_id = payment.order_id));
CREATE POLICY delivery_via_order ON delivery FOR ALL TO pb_app
  USING (EXISTS (SELECT 1 FROM customer_order o WHERE o.order_id = delivery.order_id))
  WITH CHECK (EXISTS (SELECT 1 FROM customer_order o WHERE o.order_id = delivery.order_id));

-- seller_order, seller_order_line and payout: the seller's own, customer service, server code.
CREATE POLICY seller_order_own ON seller_order FOR ALL TO pb_app
  USING (seller_id = (SELECT app_seller_id()) OR (SELECT app_is_staff()))
  WITH CHECK (seller_id = (SELECT app_seller_id()) OR (SELECT app_is_staff()));
CREATE POLICY seller_order_line_via_order ON seller_order_line FOR ALL TO pb_app
  USING (EXISTS (SELECT 1 FROM seller_order so WHERE so.seller_order_id = seller_order_line.seller_order_id))
  WITH CHECK (EXISTS (SELECT 1 FROM seller_order so WHERE so.seller_order_id = seller_order_line.seller_order_id));
CREATE POLICY payout_own ON payout FOR ALL TO pb_app
  USING (seller_id = (SELECT app_seller_id()) OR (SELECT app_is_staff()))
  WITH CHECK (seller_id = (SELECT app_seller_id()) OR (SELECT app_is_staff()));

-- twopc_log: coordinator code only.
CREATE POLICY twopc_system ON twopc_log FOR ALL TO pb_app
  USING ((SELECT app_role()) = 'system')
  WITH CHECK ((SELECT app_role()) = 'system');

-- audit_log: anyone may append; only server code reads it through pb_app.
CREATE POLICY audit_append ON audit_log FOR INSERT TO pb_app, pb_admin WITH CHECK (true);
CREATE POLICY audit_read_system ON audit_log FOR SELECT TO pb_app
  USING ((SELECT app_role()) = 'system');

-- pb_admin reads every row of the tables it has (column-limited) grants on.
CREATE POLICY admin_read ON app_user          FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON buyer             FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON seller            FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON warehouse         FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON listing           FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON stock             FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON reservation       FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON review            FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON customer_order    FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON order_line        FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON payment           FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON delivery          FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON seller_order      FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON seller_order_line FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON payout            FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON twopc_log         FOR SELECT TO pb_admin USING (true);
CREATE POLICY admin_read ON audit_log         FOR SELECT TO pb_admin USING (true);

-- ---------------------------------------------------------------- login lookup

/**
 * Returns the login record for an e-mail address, including the password hash.
 * SECURITY DEFINER: pb_app cannot read password_hash directly, only through this
 * function, and only for the address being logged in.
 */
CREATE FUNCTION auth_lookup(p_email text)
RETURNS TABLE (user_id bigint, password_hash text, role text, display_name text,
               country char(2), buyer_id bigint, seller_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.user_id, u.password_hash, u.role, u.display_name, u.country, u.buyer_id, u.seller_id
  FROM app_user u
  WHERE u.email = lower(trim(p_email))
$$;
REVOKE ALL ON FUNCTION auth_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup(text) TO pb_app;

-- ---------------------------------------------------------------- ERP API keys

ALTER TABLE erp_api_key ENABLE ROW LEVEL SECURITY;  -- no policies and no grants: unreadable for pb_app

/**
 * Returns the seller that owns an ERP API key (by SHA-256 hash) and records its use,
 * or NULL for an unknown key. SECURITY DEFINER: the key table itself stays hidden.
 */
CREATE FUNCTION erp_key_seller(p_key_hash text) RETURNS bigint
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE erp_api_key SET last_used_at = now() WHERE key_hash = p_key_hash RETURNING seller_id
$$;
REVOKE ALL ON FUNCTION erp_key_seller(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erp_key_seller(text) TO pb_app;

-- ---------------------------------------------------------------- append-only audit log

/** Trigger function that rejects every change to audit_log except INSERT. */
CREATE FUNCTION audit_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% is not allowed)', TG_OP;
END
$$;
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();
