import { AccountUpdate, type AccountDetail } from '@meld/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAI } from '../ai/provider';
import { accounts, holdings } from '../db/schema';
import { HttpError, IdParams, parse } from '../lib/http';
import { getLiability, listAccounts, listLiabilities, listHoldings } from '../services/accounts';
import { evaluateAlerts } from '../services/alerts';
import { getInvestmentIncome, getInvestmentsSummary, profileSecurities } from '../services/investments';
import { recordSnapshot } from '../services/overview';
import { getInvestmentPerformance } from '../services/performance';
import type { AppDeps } from '../server';

export async function registerAccountRoutes(app: FastifyInstance, { db: initialDb, env, ai, runtime }: AppDeps) {
  const getDb = () => runtime?.getDb() ?? initialDb;
  const isDemo = () => runtime?.isDemo() ?? env.MELD_DEMO;

  app.get('/accounts', (req) => {
    const { includeHidden } = parse(z.object({ includeHidden: z.stringbool().default(false) }), req.query);
    return listAccounts(getDb(), includeHidden ? undefined : eq(accounts.hidden, false));
  });

  app.get('/accounts/:id', async (req): Promise<AccountDetail> => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const [account] = await listAccounts(db, eq(accounts.id, id));
    if (!account) throw new HttpError(404, 'Account not found');
    return {
      account,
      liability: await getLiability(db, id),
      holdings: await listHoldings(db, eq(holdings.accountId, id)),
    };
  });
  app.patch('/accounts/:id', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const update = parse(AccountUpdate, req.body);
    const existing = await db.query.accounts.findFirst({
      where: eq(accounts.id, id),
      columns: { id: true, type: true },
    });
    if (!existing) throw new HttpError(404, 'Account not found');
    if (update.subtypeOverride !== undefined && update.subtypeOverride !== null && existing.type !== 'investment') {
      throw new HttpError(400, 'Account type override is only supported for investment accounts');
    }
    if (Object.keys(update).length > 0) {
      await db.update(accounts).set(update).where(eq(accounts.id, id));
    }
    // Hiding, changing ownership, or reclassifying an account changes snapshots and/or estate alerts.
    if (update.hidden !== undefined || update.ownershipPercent !== undefined || update.subtypeOverride !== undefined) {
      await recordSnapshot(db);
    }
    if (update.hidden !== undefined || update.subtypeOverride !== undefined) {
      void evaluateAlerts(db, isDemo() ? async () => {} : undefined).catch((err) => app.log.error({ err }, 'Alert check failed'));
    }
    return { ok: true };
  });

  app.get('/investments', () => getInvestmentsSummary(getDb(), ai));
  app.get('/investments/income', () => getInvestmentIncome(getDb()));
  app.get('/investments/performance', () => getInvestmentPerformance(getDb()));
  app.post('/investments/profile', () => profileSecurities(getDb(), requireAI(ai)));

  app.get('/liabilities', () => listLiabilities(getDb()));
}
