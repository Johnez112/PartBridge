# PartBridge – Part 2 prototype

LUT CT80A0000 Data-Intensive Systems (2026), Group 7: Joona Pigg, Miro Raike, Samuel Kosola, Tommi Paakkunainen.

A working prototype of the PartBridge design from Part 1: a car spare parts marketplace for nine countries,
with four regional PostgreSQL clusters (primary + synchronous streaming replica), a catalog master replicated
to every region with logical replication, and a Node.js application that routes queries to regions and
coordinates cross-region orders with two-phase commit.

> Status: code complete (phases 0–3). Phase 4 (video and submission) is done by the team.

## Quick start

Requirements: Docker Desktop (with WSL 2 on Windows). Nothing else needs to be installed.
Step-by-step guide for the team (in Finnish): [docs/OHJE-RYHMALLE.md](docs/OHJE-RYHMALLE.md).

```bash
docker compose up --build
```

The first start takes a few minutes: nine databases initialise, the replicas clone their primaries, and the
`setup` container switches on synchronous replication, creates the catalog subscriptions and loads the mock data.
When `setup` prints `done`, open <http://localhost:3000>.

Reset everything (all data is regenerated identically on the next start):

```bash
docker compose down -v
```

## Containers

| Service | Host port | Role |
| --- | --- | --- |
| `catalog-db` | 5440 | Catalog master, `wal_level=logical`, publication `catalog_pub` |
| `fi-primary` / `fi-replica` | 5441 / 5442 | Finland region (FI, EE) |
| `se-primary` / `se-replica` | 5443 / 5444 | Sweden region (SE, DK) |
| `no-primary` / `no-replica` | 5445 / 5446 | Norway region (NO, IS) |
| `pl-primary` / `pl-replica` | 5447 / 5448 | Poland region (PL, LT, LV) |
| `vehicle-registry` | 4100 | Mock external plate lookup API |
| `setup` | – | One-shot: sync replication, subscriptions, seed (idempotent) |
| `app` | 3000 | Express: regional router, 2PC coordinator, web UI |

Every database is named `partbridge`. Superuser for inspection: `postgres` / `postgres`.

## Checking replication (phase 1 gate)

```bash
docker compose exec fi-primary psql -U postgres -d partbridge -c "SELECT application_name, state, sync_state FROM pg_stat_replication"
docker compose exec pl-replica psql -U postgres -d partbridge -c "SELECT count(*) FROM part"
curl http://localhost:3000/api/status
```

Expected: `fi_replica | streaming | sync` in every region and the same part count in every region.

## Demos and failure tests (Part 1 requirements R1–R8)

Every API response contains a `trace`; the **Database activity** panel at the bottom of every page shows which
region, node (primary / replica) and role served each step, including every `PREPARE TRANSACTION` and
`COMMIT PREPARED` of a cross-region order.

| Test | How | Expected |
| --- | --- | --- |
| Replication | `docker compose exec fi-primary psql -U postgres -d partbridge -c "SELECT application_name, sync_state FROM pg_stat_replication"` | `fi_replica`, `sync` |
| Catalog copy (R1) | Admin → Regions → *Publish catalogue update* | new version in all 4 regions within seconds |
| Listing change (R2) | Seller → Products → *Edit* price, buyer searches | new price visible immediately (`remote_apply`) |
| Double sale (R3) | `docker compose exec app node scripts/race-demo.js` | one buyer gets the gearbox, the other gets "already sold" |
| Cross-region order (R8) | Workshop: search `ABC-123`, add the Polish gearbox + Finnish parts, *Place order* | 2PC across FI and PL; seller order + payout appear in PL |
| Replica down (R4) | `docker compose stop fi-replica` | reads fall back to `fi-primary`; after ~10 s the primary switches to asynchronous mode (Admin → Health monitor); `docker compose start fi-replica` restores sync |
| Primary down (R4) | `docker compose stop fi-primary`, then Admin → *Promote replica…* (FI) | search keeps working; writes resume on `fi-replica` after promotion. Promotion is refused while the primary answers (split brain) |
| Region down (R5) | `docker compose stop no-primary no-replica` | search returns 3/4 regions with a warning; other regions work normally |
| Catalog down | `docker compose stop catalog-db` | search still works from the regional copies |
| Registry down | `docker compose stop vehicle-registry` | the buyer chooses make and model manually |
| Coordinator crash (R8) | Cart → *Demo: simulate a failure* → "Coordinator crashes after PREPARE" | Admin shows the in-doubt transaction and its locked stock; *Run recovery* (or the automatic job after 60 s) rolls it back |
| Personal data (R6) | Admin opens a region | no buyer names; the switch is in Admin → Audit log |
| RLS | Seller edits another seller's listing id (`PATCH /api/seller/listings/:id`) | 0 rows → HTTP 404 |

Fault injection (`X-Fault` header: `stop-after-prepare`, `stop-after-decision`, `fail-in-<REGION>`) is accepted only when
`ALLOW_FAULT_INJECTION=true` (the default in `docker-compose.yml` for the demo).

After a promotion the old primary is stale. Reset the whole system with `docker compose down -v` and
`docker compose up --build` before the next demo.

JSDoc coverage check (every function has a description, `@param` and `@returns`): `node app/scripts/check-jsdoc.js`.

## Sharing the running system with teammates

The databases run on one machine, but teammates can use the web UI through a free Cloudflare quick tunnel
(no account, nothing to install besides Docker):

```bash
docker compose --profile share up -d tunnel
docker compose logs tunnel        # look for https://<random-words>.trycloudflare.com
```

Send that link to the team. Anyone who has it can log in with the demo accounts, so stop the tunnel after
testing with `docker compose stop tunnel`. The link changes every time the tunnel starts.

**Permanent address (optional).** With a domain on your Cloudflare account, create a named tunnel in the
Cloudflare dashboard (Zero Trust → Networks → Tunnels → *Create a tunnel* → Cloudflared), add a public
hostname such as `partbridge.example.com` pointing to the service `http://app:3000`, copy the tunnel token and run:

```bash
TUNNEL_TOKEN=<token> docker compose --profile share-named up -d tunnel-named
```

(PowerShell: `$env:TUNNEL_TOKEN="<token>"; docker compose --profile share-named up -d tunnel-named`.)
Cloudflare Workers / Pages cannot run this app: the Express server must reach the nine databases on the
host machine, so the whole app stays in Docker and Cloudflare only forwards the traffic.

## ERP integration API (optional, Part 1 section 5.1)

A seller's inventory system updates stock and prices with an API key. The key prefix names the seller's region;
the key works only for its own seller (row-level security with role `erp`) and cannot read customer data.
Only the SHA-256 hash of a key is stored (`erp_api_key`, readable only through a `SECURITY DEFINER` function).

```bash
curl -X PUT http://localhost:3000/api/erp/v1/stock \
  -H "content-type: application/json" -H "X-Api-Key: pb_PL_baltic_demo_7f3c9e2a" \
  -d '{"items":[{"sku":"BAP-10421","quantity":2,"price":199}]}'
```

Demo keys: `pb_PL_baltic_demo_7f3c9e2a` (Baltic Auto Parts), `pb_FI_varaosa_demo_2b81d4c6` (Varaosa Center).
A SKU of another seller is reported in `unknownSkus` and left unchanged.

## Demo accounts

All passwords: `demo1234`.

| Email | Role | Region |
| --- | --- | --- |
| workshop@tampere-auto.fi | repair shop (Workshop Tampere Oy) | FI |
| mikko@example.fi | private buyer | FI |
| anna@example.se | private buyer (Stockholm) | SE |
| sales@balticautoparts.pl | seller, dismantler in Poznań | PL |
| myynti@varaosacenter.fi | seller | FI |
| cs.fi@partbridge.eu | customer service | FI |
| admin@partbridge.eu | administrator | FI |

Showcase plate: `ABC-123` (FI) = Volkswagen Golf VII 1.6 TDI 2015, engine CXXB.

## Repository layout

| Path | Contents |
| --- | --- |
| `docker-compose.yml` | All containers |
| `db/sql/` | Schemas: catalog tables, regional schema, roles, grants and row-level security |
| `db/primary/init.sh`, `db/catalog/init.sh` | Init scripts of the primaries and the catalog master |
| `db/replica/entrypoint.sh` | Replica bootstrap with `pg_basebackup` |
| `app/src/db/router.js` | Regional router: the only place that opens database connections |
| `app/src/setup/` | One-shot setup job |
| `app/src/seed/` | Deterministic mock-data generator |
| `app/src/registry/` | Mock vehicle registry |
| `app/src/services/twopc.js` | 2PC coordinator, decision log, recovery |
| `app/src/services/health.js` | Health monitor (sync/async switching) |
| `app/src/routes/` | HTTP API (auth, search, cart, checkout, orders, seller, admin, ERP) |
| `app/public/` | Single-page frontend (vanilla JS modules, no build step) |
| `app/scripts/` | `race-demo.js`, `check-jsdoc.js` |
| `seed-data/` | Mock-data content (JSON), maintained by the team |

## Mock data

The generator (`app/src/seed/`) uses a seeded PRNG, so every install gets the same data. All content
(vehicle models, part categories, names, cities, seller name parts, exchange rates, showcase rows) is read from
`seed-data/*.json`; every file starts with a `_format` key that describes its structure.
Preview the volumes without databases: `cd app && npm install && npm run seed:dry`.

| Data | Volume |
| --- | --- |
| Vehicle models (one row per engine) | 77 |
| Parts / compatibility rows | ~3 300 / ~11 300 |
| Sellers / warehouses | 185 / ~270 |
| Listings with stock | ~45 000 |
| Buyers | ~5 500 |
| Orders (90 days, ~30 % cross-region) | 5 000, plus ~6 000 seller orders and payouts |
| Reviews | 6 000 |
| Registry plates | 250 per country |

## Third-party software

| Component | Use | License |
| --- | --- | --- |
| [PostgreSQL 16](https://www.postgresql.org/) (`postgres:16` image) | databases, replication, 2PC | PostgreSQL License |
| [Node.js 22](https://nodejs.org/) (`node:22-slim` image) | runtime | MIT |
| [express](https://expressjs.com/) | HTTP server | MIT |
| [pg](https://node-postgres.com/) | PostgreSQL client | MIT |
| [bcryptjs](https://github.com/dcodeIO/bcrypt.js) | password hashing | MIT |
| [jsonwebtoken](https://github.com/auth0/node-jsonwebtoken) | login tokens | MIT |
| [csv-parse](https://csv.js.org/parse/) | CSV import | MIT |
| [cloudflared](https://github.com/cloudflare/cloudflared) (`cloudflare/cloudflared` image) | optional tunnel for sharing the demo | Apache-2.0 |

Algorithms taken from elsewhere:

| Algorithm | Where | Source |
| --- | --- | --- |
| Mulberry32 pseudo-random number generator (the `next()` function) | `app/src/seed/prng.js` | Tommy Ettinger, public domain, <https://gist.github.com/tommyettinger/46a874533244883189143505d203312c> |
| Fisher–Yates shuffle | `app/src/seed/prng.js` | R. A. Fisher and F. Yates (1938); D. Knuth, *The Art of Computer Programming*, vol. 2 |

## Production-only features (not in the prototype)

TLS everywhere, OAuth 2.0 / OpenID Connect with MFA, disk and backup encryption, Patroni + etcd automatic
failover, Redis cache, Kafka for ERP stock updates, OpenSearch, object storage for images.

