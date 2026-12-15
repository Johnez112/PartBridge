-- Parts catalog tables. The same definitions are created in catalog-db (master) and in
-- every regional primary (copies kept up to date by logical replication, publication
-- catalog_pub). The copies have no foreign keys: logical replication owns their content.
-- Every table has a primary key, which logical replication requires.

CREATE TABLE vehicle_model (
  model_id    integer PRIMARY KEY,
  make        text     NOT NULL,
  model       text     NOT NULL,
  generation  text     NOT NULL,
  variant     text     NOT NULL,          -- e.g. '1.6 TDI'
  engine      text     NOT NULL,          -- engine code, e.g. 'CXXB'
  fuel        text     NOT NULL,
  power_kw    smallint,
  year_from   smallint NOT NULL,
  year_to     smallint NOT NULL,
  platform    text     NOT NULL           -- models on one platform share body/chassis parts
);
CREATE INDEX vehicle_model_make_model_idx ON vehicle_model (make, model, generation);

CREATE TABLE part (
  part_id      integer PRIMARY KEY,
  oe_number    text NOT NULL UNIQUE,      -- normalised: uppercase, no spaces, dashes or dots
  oe_display   text NOT NULL,             -- as printed by the manufacturer
  manufacturer text NOT NULL,
  name         text NOT NULL,
  category     text NOT NULL
);
CREATE INDEX part_category_idx ON part (category);

CREATE TABLE compatibility (
  part_id  integer NOT NULL,
  model_id integer NOT NULL,
  PRIMARY KEY (part_id, model_id)
);
CREATE INDEX compatibility_model_idx ON compatibility (model_id, part_id);

-- Currency rates: units of currency per 1 EUR. Every region converts with the same rates.
CREATE TABLE fx_rate (
  currency   char(3) PRIMARY KEY,
  per_eur    numeric(14,6) NOT NULL CHECK (per_eur > 0),
  updated_at timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE catalog_version (
  version_id   integer PRIMARY KEY,
  version      text        NOT NULL UNIQUE,   -- e.g. '2026-12-15.1'
  published_at timestamptz NOT NULL DEFAULT now(),
  note         text,
  part_count   integer,
  model_count  integer
);
