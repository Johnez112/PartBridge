/**
 * PartBridge application server: Express API, regional router, static frontend.
 * Phase 1: status endpoint that shows replication and catalog state of every region.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { PORT } from './config.js';
import { detectWriters } from './db/router.js';
import { api } from './lib/http.js';
import { clusterStatus } from './services/status.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '5mb' }));

app.get('/api/status', api(async () => clusterStatus()));

app.use(express.static(path.join(here, '..', 'public')));

/**
 * Starts the HTTP server after detecting which node is the writer in each region.
 * @returns {Promise<void>}
 */
async function main() {
  const writers = await detectWriters();
  console.log('[app] writers:', writers);
  app.listen(PORT, () => console.log(`[app] PartBridge listening on http://localhost:${PORT}`));
}

main().catch((err) => {
  console.error('[app] failed to start', err);
  process.exit(1);
});
