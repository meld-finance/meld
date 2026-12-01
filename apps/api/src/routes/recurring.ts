import { AutopayLinkInput, RecurringOverride } from '@meld/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { IdParams, parse } from '../lib/http';
import type { RouteDeps } from '../server';
import {
  createAutopayLink,
  deleteAutopayLink,
  getRecurringSummary,
  saveRecurringOverride,
  updateAutopayLink,
} from '../services/recurring';

const KeyParams = z.object({ key: z.string().min(1).max(200) });

export async function registerRecurringRoutes(app: FastifyInstance, { runtime, recheckAlerts }: RouteDeps) {
  const { getDb } = runtime;

  app.get('/recurring', () => getRecurringSummary(getDb()));

  app.put('/recurring/:key', async (req) => {
    const { key } = parse(KeyParams, req.params);
    await saveRecurringOverride(getDb(), key, parse(RecurringOverride, req.body));
    return { ok: true };
  });

  app.post('/autopay', async (req) => {
    const db = getDb();
    const row = await createAutopayLink(db, parse(AutopayLinkInput, req.body));
    recheckAlerts(db);
    return row;
  });

  app.put('/autopay/:id', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const row = await updateAutopayLink(db, id, parse(AutopayLinkInput, req.body));
    recheckAlerts(db);
    return row;
  });

  app.delete('/autopay/:id', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    await deleteAutopayLink(db, id);
    recheckAlerts(db);
    return { ok: true };
  });
}
