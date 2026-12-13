import { z } from 'zod';
import { classifyTransaction } from '../categorize/merchant';
import { extractMask, normalizeText } from '../hash';
import { normalizeDateString } from '../parsers/csv';
import type { CanonicalAccount, CanonicalAccountType, CanonicalTransaction, SyncEnvelope } from '../types';

export const FinanceKitAccountPayload = z.object({
  id: z.string().min(1),
  institutionName: z.string().default('Apple Wallet'),
  displayName: z.string().min(1),
  accountDescription: z.string().nullable().optional(),
  /** 'asset' (Apple Cash, Apple Savings, UK checking) or 'liability' (Apple Card) */
  accountType: z.enum(['asset', 'liability']),
  currencyCode: z.string().default('USD'),
  balanceAmount: z.number(),
  availableAmount: z.number().nullable().optional(),
  creditLimit: z.number().nullable().optional(),
  openingDate: z.string().nullable().optional(),
});
export type FinanceKitAccountPayload = z.infer<typeof FinanceKitAccountPayload>;

export const FinanceKitTransactionPayload = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  /** Positive unsigned amount paired with `creditDebitIndicator` per Apple's `FinanceKit.Transaction`. */
  amount: z.number(),
  currencyCode: z.string().default('USD'),
  /** 'debit' = purchase / money out; 'credit' = payment, refund, Daily Cash, deposit, interest */
  creditDebitIndicator: z.enum(['debit', 'credit']),
  transactionDate: z.string(),
  postedDate: z.string().nullable().optional(),
  transactionDescription: z.string().min(1),
  merchantName: z.string().nullable().optional(),
  merchantCategoryCode: z.number().int().nullable().optional(),
  status: z.enum(['pending', 'booked', 'authorized', 'Memo']).or(z.string()).default('booked'),
});
export type FinanceKitTransactionPayload = z.infer<typeof FinanceKitTransactionPayload>;

export const FinanceKitSyncPayload = z.object({
  deviceName: z.string().optional(),
  accounts: z.array(FinanceKitAccountPayload),
  transactions: z.array(FinanceKitTransactionPayload).default([]),
});
export type FinanceKitSyncPayload = z.infer<typeof FinanceKitSyncPayload>;

const MCC_CATEGORIES: { range: [number, number]; primary: string; detailed: string }[] = [
  { range: [5411, 5499], primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES' },
  { range: [5811, 5813], primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_RESTAURANT' },
  { range: [5814, 5814], primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_FAST_FOOD' },
  { range: [5541, 5542], primary: 'TRANSPORTATION', detailed: 'TRANSPORTATION_GAS' },
  { range: [4111, 4131], primary: 'TRANSPORTATION', detailed: 'TRANSPORTATION_PUBLIC_TRANSIT' },
  { range: [3000, 3299], primary: 'TRAVEL', detailed: 'TRAVEL_FLIGHTS' },
  { range: [3501, 3999], primary: 'TRAVEL', detailed: 'TRAVEL_LODGING' },
  { range: [4899, 4900], primary: 'RENT_AND_UTILITIES', detailed: 'RENT_AND_UTILITIES_GAS_AND_ELECTRICITY' },
  { range: [5912, 5912], primary: 'MEDICAL', detailed: 'MEDICAL_PHARMACIES_AND_SUPPLEMENTS' },
  { range: [8011, 8099], primary: 'MEDICAL', detailed: 'MEDICAL_PRIMARY_CARE' },
];

function classifyByMcc(mcc: number | null | undefined): { primary: string; detailed: string } | null {
  if (!mcc) return null;
  const hit = MCC_CATEGORIES.find((m) => mcc >= m.range[0] && mcc <= m.range[1]);
  return hit ? { primary: hit.primary, detailed: hit.detailed } : null;
}

/**
 * Converts on-device Apple FinanceKit (`FinanceStore`) accounts and transactions (Apple Card,
 * Apple Cash, Apple Savings, and FinanceKit Open Banking institutions) pushed over Tailscale
 * into canonical `SyncEnvelope`s grouped by institution.
 */
export function parseFinanceKitPayload(rawPayload: FinanceKitSyncPayload): SyncEnvelope[] {
  const payload = FinanceKitSyncPayload.parse(rawPayload);
  const byInst = new Map<string, SyncEnvelope>();
  const instByAcctId = new Map<string, string>();

  for (const a of payload.accounts) {
    const instName = normalizeText(a.institutionName || 'Apple Wallet');
    instByAcctId.set(a.id, instName);
    let env = byInst.get(instName);
    if (!env) {
      env = {
        provider: 'financekit',
        institution: { externalId: `fk_inst:${instName.toLowerCase().replace(/\s+/g, '_')}`, name: instName },
        accounts: [],
        transactions: [],
        securities: [],
        holdings: [],
        investmentTransactions: [],
        liabilities: [],
        statementChecks: [],
      };
      byInst.set(instName, env);
    }

    const name = normalizeText(a.displayName);
    const isLiability = a.accountType === 'liability';
    const type: CanonicalAccountType = isLiability ? 'credit' : 'depository';
    const subtype = isLiability
      ? 'credit card'
      : /savings/i.test(`${name} ${a.accountDescription ?? ''}`)
        ? 'savings'
        : 'checking';

    const acct: CanonicalAccount = {
      externalId: `fk_acct:${a.id}`,
      name,
      officialName: a.accountDescription ? normalizeText(a.accountDescription) : name,
      mask: extractMask(a.accountDescription ?? name),
      type,
      subtype,
      currentBalance: Math.abs(a.balanceAmount),
      availableBalance: a.availableAmount ?? null,
      creditLimit: a.creditLimit ?? null,
      currency: a.currencyCode,
    };
    env.accounts.push(acct);
  }

  for (const t of payload.transactions) {
    const instName = instByAcctId.get(t.accountId) ?? 'Apple Wallet';
    const env = byInst.get(instName);
    if (!env) continue;

    const date =
      normalizeDateString(t.postedDate ?? t.transactionDate) ??
      new Date(t.transactionDate).toISOString().slice(0, 10);
    const authDate = normalizeDateString(t.transactionDate);
    const signedAmount =
      t.creditDebitIndicator === 'credit' ? -Math.abs(t.amount) : Math.abs(t.amount);
    const amount = Math.round(signedAmount * 100) / 100;
    const desc = normalizeText(t.transactionDescription);
    const merch = t.merchantName ? normalizeText(t.merchantName) : null;
    const classified = classifyTransaction(desc, amount, merch);
    const mccFallback = !classified.categoryPrimary ? classifyByMcc(t.merchantCategoryCode) : null;
    const statusLower = t.status.toLowerCase();

    const txn: CanonicalTransaction = {
      externalId: `fk_txn:${t.accountId}:${t.id}`,
      accountExternalId: `fk_acct:${t.accountId}`,
      amount: Object.is(amount, -0) ? 0 : amount,
      currency: t.currencyCode,
      date,
      authorizedDate: authDate,
      name: desc,
      merchantName: classified.merchantName ?? merch,
      categoryPrimary: classified.categoryPrimary ?? mccFallback?.primary ?? null,
      categoryDetailed: classified.categoryDetailed ?? mccFallback?.detailed ?? null,
      pending: statusLower === 'pending' || statusLower === 'authorized',
      fitid: t.id,
      rawConfidence: 'exact',
    };
    env.transactions.push(txn);
  }

  return [...byInst.values()];
}
