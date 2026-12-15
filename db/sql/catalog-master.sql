-- Catalog master only (catalog-db): integrity constraints, publication and the
-- replication role used by the regional subscriptions (Part 1 sections 5.3 and 6.4).
-- psql variable: catalog_repl_pw

ALTER TABLE compatibility
  ADD CONSTRAINT compatibility_part_fk  FOREIGN KEY (part_id)  REFERENCES part (part_id),
  ADD CONSTRAINT compatibility_model_fk FOREIGN KEY (model_id) REFERENCES vehicle_model (model_id);

CREATE PUBLICATION catalog_pub
  FOR TABLE vehicle_model, part, compatibility, fx_rate, catalog_version;

-- catalog_repl may only replicate and read the catalog tables.
CREATE ROLE catalog_repl WITH REPLICATION LOGIN PASSWORD :'catalog_repl_pw';
GRANT SELECT ON vehicle_model, part, compatibility, fx_rate, catalog_version TO catalog_repl;

-- The application reads the master only for the admin view; the admin publishes new
-- catalog versions (sellers can never change the catalog).
GRANT SELECT ON vehicle_model, part, compatibility, fx_rate, catalog_version TO pb_app;
GRANT SELECT, INSERT, UPDATE ON vehicle_model, part, compatibility, fx_rate, catalog_version TO pb_admin;
