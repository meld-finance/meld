import type {
  Account,
  AccountDetail,
  AccountUpdate,
  CashPlan,
  CashSettings,
  InvestmentIncome,
  InvestmentPerformance,
  InvestmentsSummary,
  InvestmentTransactionPage,
  InvestmentTransactionQuery,
  LiabilitySummary,
  LoanPaymentCandidate,
  ManualLiabilityBalanceUpdate,
  ManualLiabilityInput,
  PlaidItemSummary,
  ProfileResult,
  SyncResult,
} from '@meld/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../api';
import { keys, PAGE_SIZE, useInvalidateFinancialData } from './keys';

export function useAccounts({ includeHidden = false } = {}) {
  return useQuery({
    queryKey: [...keys.accounts, { includeHidden }],
    queryFn: () => api<Account[]>(`/accounts${includeHidden ? '?includeHidden=true' : ''}`),
  });
}

export function useAccountDetail(id: string) {
  return useQuery({ queryKey: [...keys.accounts, 'detail', id], queryFn: () => api<AccountDetail>(`/accounts/${id}`) });
}

export function useInvestments() {
  return useQuery({ queryKey: ['investments'], queryFn: () => api<InvestmentsSummary>('/investments') });
}

export function useInvestmentIncome() {
  return useQuery({ queryKey: ['investments', 'income'], queryFn: () => api<InvestmentIncome>('/investments/income') });
}

/** Off until wanted: the first load of the day fetches price history. */
export function useInvestmentPerformance(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['investments', 'performance'],
    queryFn: () => api<InvestmentPerformance>('/investments/performance'),
  });
}

export function useInvestmentTransactions(
  filters: Omit<InvestmentTransactionQuery, 'limit' | 'offset'>,
  enabled = true,
) {
  return useInfiniteQuery({
    enabled,
    queryKey: keys.investmentTransactions(filters),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(pageParam) });
      for (const [k, v] of Object.entries(filters)) if (v) params.set(k, String(v));
      return api<InvestmentTransactionPage>(`/investments/transactions?${params}`);
    },
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.transactions.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
  });
}

/** Asks the AI what's inside held funds that haven't been looked at yet. */
export function useProfileSecurities() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<ProfileResult>('/investments/profile', { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['investments'] }),
  });
}

export function useLiabilities() {
  return useQuery({ queryKey: [...keys.accounts, 'liabilities'], queryFn: () => api<LiabilitySummary[]>('/liabilities') });
}

export function useUpdateAccount() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: ({ id, ...update }: AccountUpdate & { id: string }) =>
      api(`/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(update) }),
    onSuccess: invalidate,
  });
}

export function useCreateManualLiability() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (input: ManualLiabilityInput) =>
      api<AccountDetail>('/manual-liabilities', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: invalidate,
  });
}

export function useUpdateManualLiability() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: ({ id, ...input }: ManualLiabilityInput & { id: string }) =>
      api<AccountDetail>(`/manual-liabilities/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
    onSuccess: invalidate,
  });
}

export function useUpdateManualLiabilityBalance() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: ({ id, ...input }: ManualLiabilityBalanceUpdate & { id: string }) =>
      api<AccountDetail>(`/manual-liabilities/${id}/balance`, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: invalidate,
  });
}

export function useDeleteManualLiability() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (id: string) => api(`/manual-liabilities/${id}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}

export function useLoanPaymentCandidates(id: string, enabled = true) {
  return useQuery({
    enabled: enabled && Boolean(id),
    queryKey: [...keys.accounts, 'payment-candidates', id],
    queryFn: () => api<LoanPaymentCandidate[]>(`/manual-liabilities/${id}/payment-candidates`),
  });
}

export function useItems() {
  return useQuery({ queryKey: keys.items, queryFn: () => api<PlaidItemSummary[]>('/items') });
}

export function useExchangePublicToken() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (publicToken: string) =>
      api<SyncResult & { itemId: string }>('/plaid/exchange', {
        method: 'POST',
        body: JSON.stringify({ publicToken }),
      }),
    onSuccess: invalidate,
  });
}

export function useSyncItem() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (itemId: string) => api<SyncResult>(`/items/${itemId}/sync`, { method: 'POST' }),
    onSettled: invalidate,
  });
}

export function useRemoveItem() {
  const invalidate = useInvalidateFinancialData();
  return useMutation({
    mutationFn: (itemId: string) => api(`/items/${itemId}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}

/** Liquid cash, what it earns, and the emergency fund it adds up to. */
export function useCashPlan() {
  return useQuery({ queryKey: keys.cash, queryFn: () => api<CashPlan>('/cash') });
}

export function useSaveCashSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: CashSettings) => api<CashSettings>('/cash/settings', { method: 'PUT', body: JSON.stringify(settings) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.cash }),
  });
}
