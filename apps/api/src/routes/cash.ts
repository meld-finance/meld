import { CashSettings } from '@meld/shared';
import type { FastifyInstance } from 'fastify';
import { parse } from '../lib/http';
import type { RouteDeps } from '../server';
import { getCashPlan, saveCashSettings } from '../services/cash';

export async function registerCashRoutes(app: FastifyInstance, { runtime }: RouteDeps) {
  const { getDb } = runtime;
  app.get('/cash', () => getCashPlan(getDb()));
  app.put('/cash/settings', (req) => saveCashSettings(getDb(), parse(CashSettings, req.body)));
}
