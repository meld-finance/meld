import type { InvestmentTransactionQuery, TransactionQuery } from '@meld/shared';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

export const PAGE_SIZE = 100;

export const keys = {
  features: ['features'] as const,
  releases: ['releases'] as const,
  updates: ['updates'] as const,
  accounts: ['accounts'] as const,
  items: ['items'] as const,
  connections: ['connections'] as const,
  connectRecipes: ['connect', 'recipes'] as const,
  connectAccess: ['connect', 'access'] as const,
  investmentTransactions: (q: Omit<InvestmentTransactionQuery, 'limit' | 'offset'>) =>
    ['investments', 'transactions', q] as const,
  transactions: (q: Omit<TransactionQuery, 'limit' | 'offset'>) => ['transactions', q] as const,
  cardPaymentBreakdown: (id: string, from?: string, to?: string) =>
    ['transactions', 'card-breakdown', id, from ?? '', to ?? ''] as const,
  categories: ['transactions', 'categories'] as const,
  subcategories: (category: string) => ['transactions', 'subcategories', category] as const,
  categoryRules: ['category-rules'] as const,
  netWorth: ['networth'] as const,
  netWorthHistory: (days: number) => ['networth', 'history', days] as const,
  netWorthCompare: (days: number) => ['networth', 'compare', days] as const,
  cashflowPeriod: (from: string, to: string) => ['cashflow', 'period', from, to] as const,
  cashflowIncome: (from: string, to: string) => ['cashflow', 'income', from, to] as const,
  cashflowCategories: (months: number, end: string) => ['cashflow', 'categories', months, end] as const,
  categoryDetail: (category: string, from: string, to: string) => ['cashflow', 'category', category, from, to] as const,
  spending: (month: string) => ['spending', month] as const,
  budgets: (month: string) => ['budgets', month] as const,
  manualAssets: ['manual-assets'] as const,
  equity: ['equity'] as const,
  insurance: ['insurance'] as const,
  chatModels: ['chat', 'models'] as const,
  chatSessions: ['chat', 'sessions'] as const,
  chatSession: (id: string) => ['chat', 'sessions', id] as const,
  profile: ['profile'] as const,
  tax: ['tax'] as const,
  cash: ['cash'] as const,
  recurring: ['recurring'] as const,
  alerts: ['alerts'] as const,
  estate: ['estate'] as const,
  alertSettings: ['alerts', 'settings'] as const,
  retirement: ['retirement'] as const,
  /** null is the active scenario. */
  retirementScenario: (id: string | null) => ['retirement', 'scenario', id ?? 'active'] as const,
  simulations: (scenarioId: string) => ['retirement', 'simulations', scenarioId] as const,
};

/** Invalidates every listed query key in parallel. */
export function useInvalidate(queryKeys: readonly QueryKey[]) {
  const qc = useQueryClient();
  return () => Promise.all(queryKeys.map((queryKey) => qc.invalidateQueries({ queryKey })));
}

/** Anything that changes Plaid data invalidates accounts, items and transactions. */
export function useInvalidateFinancialData() {
  return useInvalidate([
    keys.accounts,
    keys.items,
    keys.connections,
    ['transactions'],
    ['networth'],
    ['cashflow'],
    ['spending'],
    ['budgets'],
    ['investments'],
    keys.equity,
    keys.retirement,
    keys.tax,
    keys.cash,
    keys.recurring,
    keys.alerts,
    keys.estate,
  ]);
}

/** Recategorizing changes spending, budgets, cash flow and rule counts too. */
export function useInvalidateCategories() {
  return useInvalidate([['transactions'], ['cashflow'], ['spending'], ['budgets'], keys.categoryRules, keys.tax]);
}
