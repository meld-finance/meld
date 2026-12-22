import {
  AccountUpdate,
  InvestmentTransactionQuery,
  ManualLiabilityBalanceUpdate,
  ManualLiabilityInput,
  type AccountDetail,
} from '@meld/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAI } from '../ai/provider';
import { accounts, holdings } from '../db/schema';
import { HttpError, IdParams, parse } from '../lib/http';
import { getLiability, listAccounts, listLiabilities, listHoldings } from '../services/accounts';
import { getInvestmentIncome, getInvestmentsSummary, profileSecurities, queryInvestmentTransactions } from '../services/investments';
import {
  createManualLiability,
  deleteManualLiability,
  getLinkedAssetSummary,
  suggestLoanPaymentTransactions,
  updateManualLiability,
  updateManualLiabilityBalance,
} from '../services/manual-liabilities';
import { recordSnapshot } from '../services/overview';
import { getInvestmentPerformance } from '../services/performance';
import type { RouteDeps } from '../server';

export async function registerAccountRoutes(app: FastifyInstance, { ai, runtime, recheckAlerts }: RouteDeps) {
  const { getDb } = runtime;

  app.get('/accounts', (req) => {
    const { includeHidden } = parse(z.object({ includeHidden: z.stringbool().default(false) }), req.query);
    return listAccounts(getDb(), includeHidden ? undefined : eq(accounts.hidden, false));
  });

  app.get('/accounts/:id', async (req): Promise<AccountDetail> => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const [account] = await listAccounts(db, eq(accounts.id, id));
    if (!account) throw new HttpError(404, 'Account not found');
    const [liability, accountHoldings] = await Promise.all([
      getLiability(db, id),
      listHoldings(db, eq(holdings.accountId, id)),
    ]);
    return {
      account,
      liability,
      holdings: accountHoldings,
      linkedAsset: await getLinkedAssetSummary(db, liability?.linkedManualAssetId),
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
      recheckAlerts(db);
    }
    return { ok: true };
  });

  app.get('/investments', () => getInvestmentsSummary(getDb(), ai));
  app.get('/investments/income', () => getInvestmentIncome(getDb()));
  app.get('/investments/performance', () => getInvestmentPerformance(getDb()));
  app.get('/investments/transactions', (req) => queryInvestmentTransactions(getDb(), parse(InvestmentTransactionQuery, req.query)));
  app.post('/investments/profile', () => profileSecurities(getDb(), requireAI(ai)));

  app.get('/liabilities', () => listLiabilities(getDb()));

  app.post('/manual-liabilities', async (req) => {
    const db = getDb();
    const detail = await createManualLiability(db, parse(ManualLiabilityInput, req.body));
    recheckAlerts(db);
    return detail;
  });

  app.patch('/manual-liabilities/:id', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const detail = await updateManualLiability(db, id, parse(ManualLiabilityInput, req.body));
    recheckAlerts(db);
    return detail;
  });

  app.post('/manual-liabilities/:id/balance', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const detail = await updateManualLiabilityBalance(db, id, parse(ManualLiabilityBalanceUpdate, req.body));
    recheckAlerts(db);
    return detail;
  });

  app.delete('/manual-liabilities/:id', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    await deleteManualLiability(db, id);
    recheckAlerts(db);
    return { ok: true };
  });

  app.get('/manual-liabilities/:id/payment-candidates', (req) =>
    suggestLoanPaymentTransactions(getDb(), parse(IdParams, req.params).id),
  );
}
