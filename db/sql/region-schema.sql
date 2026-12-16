-- Regional schema. Created in every regional primary; the replica gets it by streaming.
-- Every region has the same tables but different rows (horizontal fragmentation by the
-- buyer's or the seller's home region, Part 1 sections 7 and 12).
-- psql variables: region_code, region_no, id_start, id_max
--
-- ID scheme: id = region_no * 10^9 + sequence. regionOfId(id) = floor(id / 1e9) tells the
-- application which region owns a row, so rows can reference rows in other regions
-- (e.g. order_line.listing_id) without a central lookup. There are no foreign keys
-- across regions; the application checks those references.

CREATE TABLE region_info (
  region_code text PRIMARY KEY,
  region_no   integer NOT NULL UNIQUE
);
INSERT INTO region_info VALUES (:'region_code', :region_no);

CREATE SEQUENCE pb_id_seq START WITH :id_start MINVALUE :id_start MAXVALUE :id_max;

/** Returns the region number encoded in a PartBridge id. */
CREATE FUNCTION region_of_id(id bigint) RETURNS integer
  LANGUAGE sql IMMUTABLE AS $$ SELECT (id / 1000000000)::integer $$;

-- ---------------------------------------------------------------- users and buyers

-- Login data, in the user's home region.
CREATE TABLE app_user (
  user_id       bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  email         text   NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text   NOT NULL,
  role          text   NOT NULL CHECK (role IN ('buyer', 'seller', 'customer_service', 'admin', 'erp')),
  display_name  text   NOT NULL,
  country       char(2) NOT NULL,
  buyer_id      bigint,
  seller_id     bigint,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Non-personal buyer data (horizontal fragment: buyer's home region).
CREATE TABLE buyer (
  buyer_id    bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  type        text    NOT NULL CHECK (type IN ('private', 'workshop')),
  country     char(2) NOT NULL,
  home_region text    NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Personal buyer data: vertical fragment of buyer with stricter access (Part 1 section 5.5).
CREATE TABLE buyer_private (
  buyer_id     bigint PRIMARY KEY REFERENCES buyer (buyer_id),
  full_name    text NOT NULL,
  company_name text,
  email        text NOT NULL,
  phone        text,
  street       text,
  postal_code  text,
  city         text,
  country      char(2) NOT NULL
);

-- ---------------------------------------------------------------- sellers and stock

CREATE TABLE seller (
  seller_id       bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  company         text    NOT NULL,
  business_id     text    NOT NULL,
  seller_type     text    NOT NULL CHECK (seller_type IN ('dismantler', 'retailer')),
  country         char(2) NOT NULL,
  city            text    NOT NULL,
  home_region     text    NOT NULL,
  currency        char(3) NOT NULL,
  commission_rate numeric(5,4) NOT NULL DEFAULT 0.08,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE warehouse (
  warehouse_id bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  seller_id    bigint  NOT NULL REFERENCES seller (seller_id),
  name         text    NOT NULL,
  country      char(2) NOT NULL,
  city         text    NOT NULL,
  postal_code  text,
  region       text    NOT NULL
);
CREATE INDEX warehouse_seller_idx ON warehouse (seller_id);

-- API keys of ERP integration users (Part 1 section 5.1). A key can only update the stock
-- and prices of one seller; only its SHA-256 hash is stored. pb_app has no access to this
-- table; keys are checked with the SECURITY DEFINER function erp_key_seller().
CREATE TABLE erp_api_key (
  key_id       bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  seller_id    bigint NOT NULL REFERENCES seller (seller_id),
  key_hash     text   NOT NULL UNIQUE,
  label        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

-- A seller's offer of a catalog part. part_id refers to the local catalog copy (no FK).
CREATE TABLE listing (
  listing_id      bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  seller_id       bigint  NOT NULL REFERENCES seller (seller_id),
  part_id         integer NOT NULL,
  sku             text    NOT NULL,
  title           text    NOT NULL,
  description     text,
  condition       text    NOT NULL CHECK (condition IN ('new', 'used')),
  price           numeric(12,2) NOT NULL CHECK (price >= 0),
  currency        char(3) NOT NULL,
  mileage_km      integer,
  warranty_months integer,
  status          text    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'sold_out')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (seller_id, sku)
);
CREATE INDEX listing_part_active_idx ON listing (part_id) WHERE status = 'active';
CREATE INDEX listing_seller_idx ON listing (seller_id);

CREATE TABLE stock (
  listing_id   bigint  NOT NULL REFERENCES listing (listing_id),
  warehouse_id bigint  NOT NULL REFERENCES warehouse (warehouse_id),
  quantity     integer NOT NULL CHECK (quantity >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (listing_id, warehouse_id)
);

-- 10 minute hold on stock while the buyer checks out (Part 1 section 13).
-- buyer_id may belong to another region (no FK).
CREATE TABLE reservation (
  reservation_id bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  listing_id     bigint  NOT NULL REFERENCES listing (listing_id),
  warehouse_id   bigint  NOT NULL REFERENCES warehouse (warehouse_id),
  buyer_id       bigint  NOT NULL,
  quantity       integer NOT NULL CHECK (quantity > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL
);
CREATE INDEX reservation_listing_idx ON reservation (listing_id, expires_at);
CREATE INDEX reservation_buyer_idx ON reservation (buyer_id);

CREATE TABLE review (
  review_id  bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  buyer_id   bigint   NOT NULL,                 -- buyer may live in another region
  seller_id  bigint   NOT NULL REFERENCES seller (seller_id),
  stars      smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  text       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_seller_idx ON review (seller_id);

-- ---------------------------------------------------------------- buyer-side orders

-- Shopping cart (in production: Redis). listing_id points to the seller's region.
CREATE TABLE cart_item (
  cart_item_id   bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  buyer_id       bigint  NOT NULL REFERENCES buyer (buyer_id),
  listing_id     bigint  NOT NULL,
  quantity       integer NOT NULL CHECK (quantity > 0),
  reservation_id bigint,                        -- reservation row in the seller's region
  added_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_id, listing_id)
);

-- "order" is a reserved word in SQL, hence customer_order.
CREATE TABLE customer_order (
  order_id        bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  buyer_id        bigint  NOT NULL REFERENCES buyer (buyer_id),
  status          text    NOT NULL CHECK (status IN ('pending', 'paid', 'partially_shipped', 'shipped', 'delivered', 'cancelled')),
  currency        char(3) NOT NULL,
  parts_amount    numeric(12,2) NOT NULL,
  shipping_amount numeric(12,2) NOT NULL DEFAULT 0,
  vat_amount      numeric(12,2) NOT NULL DEFAULT 0,   -- included in total_amount
  total_amount    numeric(12,2) NOT NULL,
  seller_count    integer NOT NULL DEFAULT 1,
  seller_regions  text[]  NOT NULL DEFAULT '{}',
  twopc_txid      bigint,                             -- coordinator transaction that created it
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_order_buyer_idx ON customer_order (buyer_id, created_at DESC);
CREATE INDEX customer_order_created_idx ON customer_order (created_at DESC);

-- listing_id and seller_id may belong to another region (no FK).
CREATE TABLE order_line (
  order_id          bigint  NOT NULL REFERENCES customer_order (order_id),
  listing_id        bigint  NOT NULL,
  seller_id         bigint  NOT NULL,
  title             text    NOT NULL,
  quantity          integer NOT NULL CHECK (quantity > 0),
  price             numeric(12,2) NOT NULL,             -- unit price in the order currency
  seller_price      numeric(12,2) NOT NULL,             -- unit price in the seller currency
  seller_currency   char(3) NOT NULL,
  PRIMARY KEY (order_id, listing_id)
);

-- Only the payment provider's reference is stored, never card data (PCI DSS, Part 1 11.3).
CREATE TABLE payment (
  payment_id    bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  order_id      bigint  NOT NULL REFERENCES customer_order (order_id),
  method        text    NOT NULL CHECK (method IN ('invoice', 'card', 'mobilepay', 'online_bank', 'swish', 'vipps', 'blik')),
  status        text    NOT NULL CHECK (status IN ('authorized', 'captured', 'voided', 'refunded')),
  amount        numeric(12,2) NOT NULL,
  currency      char(3) NOT NULL,
  psp_reference text    NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_order_idx ON payment (order_id);

-- One delivery per seller in the order. seller_order_id points to the seller's region.
CREATE TABLE delivery (
  delivery_id      bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  order_id         bigint  NOT NULL REFERENCES customer_order (order_id),
  seller_id        bigint  NOT NULL,
  seller_order_id  bigint,
  seller_name      text    NOT NULL,
  from_country     char(2) NOT NULL,
  to_country       char(2) NOT NULL,
  carrier          text    NOT NULL,
  tracking_code    text,
  est_days         integer NOT NULL,
  shipping_amount  numeric(12,2) NOT NULL DEFAULT 0,
  customs_required boolean NOT NULL DEFAULT false,    -- EU -> NO/IS (Part 1 section 11.2)
  status           text    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'shipped', 'delivered', 'cancelled')),
  shipped_at       timestamptz
);
CREATE INDEX delivery_order_idx ON delivery (order_id);

-- ---------------------------------------------------------------- seller-side orders

-- The seller's copy of an order, written to the seller's region in the same 2PC as the
-- buyer's order. Holds only the data needed to ship (GDPR data minimisation) and a
-- pseudonymous buyer reference instead of the buyer's identity.
CREATE TABLE seller_order (
  seller_order_id     bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  order_id            bigint  NOT NULL,                 -- customer_order in the buyer's region
  delivery_id         bigint,                           -- delivery in the buyer's region
  seller_id           bigint  NOT NULL REFERENCES seller (seller_id),
  buyer_ref           text    NOT NULL,                 -- pseudonym, e.g. 'B-FI-7G3K9Q'
  buyer_region        text    NOT NULL,
  ship_to_name        text    NOT NULL,
  ship_to_postal_code text,
  ship_to_city        text,
  ship_to_country     char(2) NOT NULL,
  status              text    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'shipped', 'delivered', 'cancelled')),
  total_amount        numeric(12,2) NOT NULL,           -- seller currency
  currency            char(3) NOT NULL,
  carrier             text,
  tracking_code       text,
  customs_required    boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  shipped_at          timestamptz
);
CREATE INDEX seller_order_seller_idx ON seller_order (seller_id, created_at DESC);
CREATE INDEX seller_order_created_idx ON seller_order (created_at DESC);

CREATE TABLE seller_order_line (
  seller_order_id bigint  NOT NULL REFERENCES seller_order (seller_order_id),
  listing_id      bigint  NOT NULL REFERENCES listing (listing_id),
  title           text    NOT NULL,
  quantity        integer NOT NULL CHECK (quantity > 0),
  unit_price      numeric(12,2) NOT NULL,               -- seller currency
  PRIMARY KEY (seller_order_id, listing_id)
);

-- What PartBridge owes the seller for one seller_order, in the seller's currency.
CREATE TABLE payout (
  payout_id         bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  seller_order_id   bigint  NOT NULL REFERENCES seller_order (seller_order_id),
  seller_id         bigint  NOT NULL REFERENCES seller (seller_id),
  gross_amount      numeric(12,2) NOT NULL,
  commission_rate   numeric(5,4)  NOT NULL,
  commission_amount numeric(12,2) NOT NULL,
  net_amount        numeric(12,2) NOT NULL,
  currency          char(3) NOT NULL,
  buyer_amount      numeric(12,2) NOT NULL,             -- what the buyer paid for these lines
  buyer_currency    char(3) NOT NULL,
  fx_rate           numeric(14,6) NOT NULL,             -- seller currency units per buyer currency unit
  status            text    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payout_seller_idx ON payout (seller_id, created_at DESC);

-- ---------------------------------------------------------------- local logs

-- Append-only audit log (Part 1 section 5.6). A trigger blocks UPDATE, DELETE and TRUNCATE.
CREATE TABLE audit_log (
  audit_id      bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  at            timestamptz NOT NULL DEFAULT now(),
  actor_user_id bigint,
  actor_role    text NOT NULL,
  actor_region  text,
  action        text NOT NULL,
  target_region text,
  details       jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC);

-- Coordinator decision log for two-phase commit (Part 1 section 13). One row per
-- distributed transaction, written in the coordinator (buyer) region.
CREATE TABLE twopc_log (
  txid               bigint PRIMARY KEY DEFAULT nextval('pb_id_seq'),
  coordinator_region text   NOT NULL,
  participants       text[] NOT NULL,
  kind               text   NOT NULL CHECK (kind IN ('checkout', 'ship')),
  decision           text   NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'commit', 'abort')),
  order_id           bigint,
  note               text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  decided_at         timestamptz,
  completed_at       timestamptz
);
CREATE INDEX twopc_log_pending_idx ON twopc_log (created_at) WHERE completed_at IS NULL;
