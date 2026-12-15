/**
 * Admin API: region overview, catalog publication, in-doubt 2PC transactions and audit log.
 */
import { Router } from 'express';
import { REGION_CODES } from '../config.js';
import { api } from '../lib/http.js';
import { requireAuth } from '../lib/auth.js';
import { regionsOverview, regionDetail, publishCatalog, auditLog, lockedStock, promoteReplica } from '../services/admin.js';
import { listInDoubt, recoverInDoubt } from '../services/twopc.js';
import { audit } from '../services/audit.js';

export const adminRouter = Router();
adminRouter.use(requireAuth('admin'));

adminRouter.get('/regions', api(async () => regionsOverview()));

adminRouter.get('/regions/:code', api(async (req) => regionDetail(req.user, String(req.params.code).toUpperCase(), req.query.from)));

adminRouter.post('/regions/:code/promote', api(async (req) => promoteReplica(req.user, String(req.params.code).toUpperCase())));

adminRouter.post('/catalog/publish', api(async (req) => publishCatalog(req.user, req.body?.note)));

adminRouter.get('/twopc', api(async () => {
  const inDoubt = await listInDoubt();
  const regions = [...new Set(inDoubt.prepared.map((p) => p.region))];
  const locks = (await Promise.all(regions.map((r) => lockedStock(r).then((rows) => rows.map((x) => ({ region: r, ...x }))).catch(() => [])))).flat();
  return { ...inDoubt, lockedStock: locks };
}));

adminRouter.post('/twopc/recover', api(async (req) => {
  // Manual recovery skips only transactions younger than 5 s (they may still be running).
  const actions = await recoverInDoubt(Number(req.body?.minAgeSeconds ?? 5));
  if (actions.length) await audit(req.user.region, req.user, 'admin.twopc_recovery', { actions }).catch(() => {});
  return { actions, ...(await listInDoubt()) };
}));

adminRouter.get('/audit', api(async (req) => auditLog(Math.min(Number(req.query.limit) || 200, 500))));

adminRouter.get('/region-codes', api(async () => ({ regions: REGION_CODES })));
