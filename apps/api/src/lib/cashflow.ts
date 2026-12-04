import type { CashflowPeriod, CategoryChange, IncomeCategoryChange } from '@meld/shared';
import { pushMap, round2 } from './format';

const INCOME = 'INCOME';

export type CashflowPeriodRow = {
  category: string;
  subcategory: string | null;
  merchant: string;
  /** Plaid convention: positive = outflow, negative = inflow. */
  amount: number;
  previous: number;
  count: number;
};

type GroupTotals<K> = { key: K; amount: number; previous: number; count: number };

function aggregateGroup<K>(
  rows: readonly CashflowPeriodRow[],
  keyOf: (row: CashflowPeriodRow) => K,
  sign: 1 | -1,
): GroupTotals<K>[] {
  const byKey = new Map<K, { amount: number; previous: number; count: number }>();
  for (const r of rows) {
    const key = keyOf(r);
    const cur = byKey.get(key) ?? { amount: 0, previous: 0, count: 0 };
    byKey.set(key, {
      amount: cur.amount + sign * r.amount,
      previous: cur.previous + sign * r.previous,
      count: cur.count + r.count,
    });
  }
  return [...byKey]
    .map(([key, t]) => ({ key, amount: round2(t.amount), previous: round2(t.previous), count: t.count }))
    .filter((t) => t.amount > 0 || t.previous > 0)
    .map((t) => ({ ...t, amount: Math.max(t.amount, 0), previous: Math.max(t.previous, 0) }))
    .sort((a, b) => b.amount - a.amount || b.previous - a.previous);
}

function topMerchantDriver(rows: readonly CashflowPeriodRow[]): CategoryChange['driver'] {
  const byMerchant = new Map<string, { amount: number; previous: number }>();
  for (const r of rows) {
    const cur = byMerchant.get(r.merchant) ?? { amount: 0, previous: 0 };
    byMerchant.set(r.merchant, { amount: cur.amount + r.amount, previous: cur.previous + r.previous });
  }
  let best: { merchant: string; amount: number; previous: number; absDelta: number } | null = null;
  for (const [merchant, t] of byMerchant) {
    const absDelta = Math.abs(t.amount - t.previous);
    if (!best || absDelta > best.absDelta) {
      best = { merchant, amount: t.amount, previous: t.previous, absDelta };
    }
  }
  if (!best || round2(best.absDelta) <= 0) return null;
  return { merchant: best.merchant, amount: round2(best.amount), previous: round2(best.previous) };
}

/** Aggregates grouped transaction rows into spending categories (with subcategories) and income types (with sources). */
export function buildCashflowPeriodBreakdown(
  rows: readonly CashflowPeriodRow[],
): Omit<CashflowPeriod, 'from' | 'to' | 'previousFrom' | 'previousTo'> {
  let income = 0;
  let previousIncome = 0;
  let spending = 0;
  let previousSpending = 0;
  const bySpendingCategory = new Map<string, CashflowPeriodRow[]>();
  const byIncomeSub = new Map<string | null, CashflowPeriodRow[]>();

  for (const r of rows) {
    if (r.category === INCOME) {
      income -= r.amount;
      previousIncome -= r.previous;
      pushMap(byIncomeSub, r.subcategory, r);
      continue;
    }
    spending += r.amount;
    previousSpending += r.previous;
    pushMap(bySpendingCategory, r.category, r);
  }

  const categories: CategoryChange[] = [];
  for (const [category, catRows] of bySpendingCategory) {
    const amount = round2(catRows.reduce((s, r) => s + r.amount, 0));
    const previous = round2(catRows.reduce((s, r) => s + r.previous, 0));
    // Net refunds can leave a category at or below zero; it isn't spending then.
    if (amount <= 0 && previous <= 0) continue;
    const count = catRows.reduce((s, r) => s + r.count, 0);
    const subcategories = aggregateGroup(catRows, (r) => r.subcategory, 1).map((t) => ({
      subcategory: t.key,
      amount: t.amount,
      previous: t.previous,
      count: t.count,
    }));
    categories.push({
      category,
      amount: Math.max(amount, 0),
      previous: Math.max(previous, 0),
      count,
      driver: topMerchantDriver(catRows),
      subcategories,
    });
  }
  categories.sort((a, b) => b.amount - a.amount || b.previous - a.previous);

  const incomeCategories: IncomeCategoryChange[] = [];
  for (const [subcategory, subRows] of byIncomeSub) {
    const amount = round2(subRows.reduce((s, r) => s - r.amount, 0));
    const previous = round2(subRows.reduce((s, r) => s - r.previous, 0));
    if (amount <= 0 && previous <= 0) continue;
    const count = subRows.reduce((s, r) => s + r.count, 0);
    const sources = aggregateGroup(subRows, (r) => r.merchant, -1).map((t) => ({
      source: t.key,
      amount: t.amount,
      previous: t.previous,
      count: t.count,
    }));
    incomeCategories.push({
      subcategory,
      amount: Math.max(amount, 0),
      previous: Math.max(previous, 0),
      count,
      sources,
    });
  }
  incomeCategories.sort((a, b) => b.amount - a.amount || b.previous - a.previous);

  return {
    income: round2(income),
    spending: round2(spending),
    previousIncome: round2(previousIncome),
    previousSpending: round2(previousSpending),
    categories,
    incomeCategories,
  };
}
