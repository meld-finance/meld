import type { CashflowPeriod, CategoryChange } from '@meld/shared';
import { router } from 'expo-router';

import { formatCategory, formatMonth, formatWholeCurrency, today } from '@/lib/format';

export { today };

export type PeriodMode = 'month' | 'lastYear' | 'ytd';

export type Period = {
  from: string;
  to: string;
  /** Short name for the period, e.g. "YTD 2026". */
  label: string;
  /** What the period is compared with, e.g. "the same period in 2025". */
  comparison: string;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** The date range a mode covers; `month` (YYYY-MM) applies to the monthly mode. Never runs past today. */
export function periodFor(mode: PeriodMode, month: string, now = today()): Period {
  const year = Number(now.slice(0, 4));
  if (mode === 'ytd') {
    return { from: `${year}-01-01`, to: now, label: `YTD ${year}`, comparison: `the same period in ${year - 1}` };
  }
  if (mode === 'lastYear') {
    return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31`, label: String(year - 1), comparison: String(year - 2) };
  }
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = `${month}-${pad(new Date(y, m, 0).getDate())}`;
  return {
    from: `${month}-01`,
    to: last < now ? last : now,
    label: formatMonth(month, true),
    comparison: formatMonth(`${y - 1}-${pad(m)}`, true),
  };
}

/** Opens a category's drill-down for the period, optionally pre-filtered to a subcategory. */
export function openCategory(category: string, p: Period, subcategory?: string) {
  router.push({
    pathname: '/category/[category]',
    params: {
      category,
      from: p.from,
      to: p.to,
      label: p.label,
      comparison: p.comparison,
      ...(subcategory ? { subcategory } : {}),
    },
  });
}

/** "2026-01-01" → "Jan 1, 2026". */
export function formatLongDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Percent change from `previous`, or null when there's nothing meaningful to compare against. */
export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return ((current - previous) / previous) * 100;
}

export function formatPercent(pct: number): string {
  const abs = Math.abs(pct);
  if (abs >= 1000) return '>999%';
  return `${abs < 10 && abs > 0 ? abs.toFixed(1).replace(/\.0$/, '') : Math.round(abs)}%`;
}

/** Share of a total formatted as a compact percentage (e.g. `14%`, `<1%`, `0%`). */
export function formatSharePct(amount: number, total: number): string {
  if (total <= 0 || amount <= 0) return '0%';
  const pct = (amount / total) * 100;
  if (pct < 0.5) return '<1%';
  return `${Math.round(pct)}%`;
}

/** Categories that get their own color; the rest fold into "Other". */
const MAX_NAMED = 7;
export const OTHER = '__other';

/**
 * Colors follow the category, not its rank in any one chart: the period's largest
 * categories take the categorical slots in order, and every chart on the page reuses that map.
 */
export function categorySlots(categories: CategoryChange[]): Map<string, number> {
  const named = categories.filter((c) => c.amount > 0).slice(0, MAX_NAMED);
  return new Map(named.map((c, i) => [c.category, i]));
}

export function categoryLabel(category: string): string {
  return category === OTHER ? 'Other' : formatCategory(category);
}

/** Folds amounts into the named categories plus "Other", in slot order. */
export function foldCategories(
  rows: { category: string; amount: number }[],
  slots: Map<string, number>,
): { category: string; amount: number }[] {
  const named = new Map<string, number>();
  let other = 0;
  for (const r of rows) {
    if (slots.has(r.category)) named.set(r.category, (named.get(r.category) ?? 0) + r.amount);
    else other += r.amount;
  }
  const folded = [...slots.keys()].map((category) => ({ category, amount: named.get(category) ?? 0 }));
  if (other > 0) folded.push({ category: OTHER, amount: other });
  return folded;
}

/** Categories that changed the most in dollars, either direction. */
export function topMovers(period: CashflowPeriod, count = 6): CategoryChange[] {
  return [...period.categories]
    .filter((c) => c.amount !== c.previous)
    .sort((a, b) => Math.abs(b.amount - b.previous) - Math.abs(a.amount - a.previous))
    .slice(0, count);
}

/** One line explaining a category's change, from the merchant that moved most. */
export function moverNote(change: CategoryChange): string {
  if (change.previous === 0) return 'New this period';
  if (change.amount === 0) return 'Nothing this period';
  const d = change.driver;
  if (!d) return '';
  const delta = d.amount - d.previous;
  const sign = delta > 0 ? '+' : '−';
  if (d.previous === 0) return `New: ${d.merchant} (${sign}${formatWholeCurrency(Math.abs(delta))})`;
  if (d.amount === 0) return `No ${d.merchant} this period (${sign}${formatWholeCurrency(Math.abs(delta))})`;
  return `Mostly ${d.merchant} (${sign}${formatWholeCurrency(Math.abs(delta))})`;
}
