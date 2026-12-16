/**
 * PartBridge application server: Express API, regional router, 2PC coordinator and the
 * static single-page frontend.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { PORT } from './config.js';
import { detectWriters } from './db/router.js';
import { api } from './lib/http.js';
import { clusterStatus } from './services/status.js';
import { authRouter } from './routes/auth.js';
import { vehiclesRouter, searchRouter } from './routes/vehicles.js';
import { cartRouter } from './routes/cart.js';
import { checkoutRouter, ordersRouter } from './routes/orders.js';
import { adminRouter } from './routes/admin.js';
import { sellerRouter } from './routes/seller.js';
import { erpRouter } from './routes/erp.js';
import { startHealthMonitor } from './services/health.js';
import { startBackgroundJobs } from './services/jobs.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '10mb' }));

app.get('/api/status', api(async () => clusterStatus()));
app.use('/api/auth', authRouter);
app.use('/api/vehicles', vehiclesRouter);
app.use('/api/search', searchRouter);
app.use('/api/cart', cartRouter);
app.use('/api/checkout', checkoutRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/seller', sellerRouter);
app.use('/api/admin', adminRouter);
app.use('/api/erp', erpRouter);

app.use('/api', (req, res) => res.status(404).json({ error: `No API route ${req.method} ${req.originalUrl}` }));
// no-cache: the browser revalidates the ES modules on every load (no stale UI after a rebuild).
app.use(express.static(path.join(here, '..', 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

/**
 * Starts the HTTP server after detecting which node is the writer in each region.
 * @returns {Promise<void>}
 */
async function main() {
  const writers = await detectWriters();
  console.log('[app] writers:', writers);
  startBackgroundJobs();
  startHealthMonitor();
  app.listen(PORT, () => console.log(`[app] PartBridge listening on http://localhost:${PORT}`));
}

main().catch((err) => {
  console.error('[app] failed to start', err);
  process.exit(1);
});
