import { BudgetUpsert, CashflowPeriodQuery, CategoryDetailQuery, Month } from '@meld/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { budgets } from '../db/schema';
import { HttpError, parse } from '../lib/http';
import { localDate } from '../lib/networth';
import { getIncomeSummary } from '../services/income';
import {
  getBudgetStatus,
  getCashflow,
  getCashflowPeriod,
  getCategoryDetail,
  getNetWorth,
  getNetWorthHistory,
  getSnapshotAsOf,
  getSpendingByCategory,
  getSpendingByMonth,
} from '../services/overview';
import type { RouteDeps } from '../server';

const currentMonth = () => localDate().slice(0, 7);
const MonthQuery = z.object({ month: Month.default(currentMonth) });
const DaysQuery = (fallback: number) => z.object({ days: z.coerce.number().int().min(1).max(3650).default(fallback) });

function sinceDays(query: unknown, defaultDays: number): string {
  const { days } = parse(DaysQuery(defaultDays), query);
  const since = new Date();
  since.setDate(since.getDate() - days);
  return localDate(since);
}

export async function registerOverviewRoutes(app: FastifyInstance, { runtime }: RouteDeps) {
  const { getDb } = runtime;

  app.get('/networth', () => getNetWorth(getDb()));

  app.get('/networth/history', (req) => getNetWorthHistory(getDb(), sinceDays(req.query, 365)));

  app.get('/networth/compare', (req) => getSnapshotAsOf(getDb(), sinceDays(req.query, 30)));

  app.get('/cashflow', (req) => {
    const { months } = parse(z.object({ months: z.coerce.number().int().min(1).max(36).default(6) }), req.query);
    return getCashflow(getDb(), months);
  });

  app.get('/cashflow/period', (req) => {
    const { from, to } = parse(CashflowPeriodQuery, req.query);
    return getCashflowPeriod(getDb(), from, to);
  });

  app.get('/cashflow/income', (req) => {
    const { from, to } = parse(CashflowPeriodQuery, req.query);
    return getIncomeSummary(getDb(), from, to);
  });

  app.get('/cashflow/category', (req) => {
    const { category, from, to } = parse(CategoryDetailQuery, req.query);
    return getCategoryDetail(getDb(), category, from, to);
  });

  app.get('/cashflow/categories', (req) => {
    const { months, end } = parse(
      z.object({ months: z.coerce.number().int().min(1).max(36).default(12), end: Month.default(currentMonth) }),
      req.query,
    );
    return getSpendingByMonth(getDb(), months, end);
  });

  app.get('/spending', (req) => getSpendingByCategory(getDb(), parse(MonthQuery, req.query).month));

  app.get('/budgets', (req) => getBudgetStatus(getDb(), parse(MonthQuery, req.query).month));

  app.put('/budgets', async (req) => {
    const { category, monthlyTarget } = parse(BudgetUpsert, req.body);
    await getDb()
      .insert(budgets)
      .values({ category, monthlyTarget })
      .onConflictDoUpdate({ target: budgets.category, set: { monthlyTarget } });
    return { ok: true };
  });

  app.delete('/budgets/:category', async (req) => {
    const { category } = parse(z.object({ category: z.string().min(1) }), req.params);
    const [row] = await getDb().delete(budgets).where(eq(budgets.category, category)).returning({ id: budgets.id });
    if (!row) throw new HttpError(404, 'Budget not found');
    return { ok: true };
  });
}
