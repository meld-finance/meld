import { z } from 'zod';
import { InvestmentSubtypeOverride, needsInvestmentSubtypeReview } from './account-subtypes';

export const AccountType = z.enum([
  'depository',
  'credit',
  'investment',
  'loan',
  'mortgage',
  'other',
]);
export type AccountType = z.infer<typeof AccountType>;

export const AccountSource = z.enum(['plaid', 'manual']);
export type AccountSource = z.infer<typeof AccountSource>;

export const Account = z.object({
  id: z.string().uuid(),
  source: AccountSource,
  itemId: z.string().uuid().nullable(),
  institutionName: z.string().nullable(),
  name: z.string(),
  officialName: z.string().nullable(),
  mask: z.string().nullable(),
  type: AccountType,
  /** Effective subtype (`subtypeOverride ?? plaidSubtype`). */
  subtype: z.string().nullable(),
  /** Raw subtype reported by Plaid (or initial manual subtype). */
  plaidSubtype: z.string().nullable(),
  /** User-specified subtype override; null falls back to Plaid's subtype. */
  subtypeOverride: z.string().nullable(),
  currentBalance: z.number().nullable(),
  availableBalance: z.number().nullable(),
  creditLimit: z.number().nullable(),
  currency: z.string(),
  hidden: z.boolean(),
  /** Your share of a jointly held account, 0–100. Null means it's all yours. */
  ownershipPercent: z.number().nullable(),
  updatedAt: z.string(),
});
export type Account = z.infer<typeof Account>;

export const AccountUpdate = z.object({
  /** Hidden accounts are excluded from net worth, cash flow, budgets and lists. */
  hidden: z.boolean().optional(),
  /** Scales the balance and the account's transactions in every total; null resets to 100%. */
  ownershipPercent: z.number().gt(0).max(100).nullable().optional(),
  /** User-selected investment subtype override; null resets to Plaid's reported subtype. */
  subtypeOverride: InvestmentSubtypeOverride.nullable().optional(),
});
export type AccountUpdate = z.infer<typeof AccountUpdate>;

/** True when a visible/active investment account has an unclear Plaid subtype and no user override. */
export function needsAccountSubtypeReview(account: {
  type: AccountType;
  subtype: string | null;
  subtypeOverride?: string | null;
}): boolean {
  return account.type === 'investment' && needsInvestmentSubtypeReview(account.subtype, account.subtypeOverride);
}

/** The part of an account's balance that's yours. */
export function ownedBalance(account: { currentBalance: number | null; ownershipPercent?: number | null }): number {
  return Math.round((account.currentBalance ?? 0) * (account.ownershipPercent ?? 100)) / 100;
}

/** Liability-type accounts reduce net worth. */
export function isLiabilityType(type: AccountType): boolean {
  return type === 'credit' || type === 'loan' || type === 'mortgage';
}

/** Full human-readable account label: institution, official (or short) name, and last 4 digits. */
export function accountDisplayName(a: {
  name: string;
  officialName?: string | null;
  institutionName?: string | null;
  mask?: string | null;
}): string {
  const base = a.officialName?.trim() || a.name.trim();
  const inst = a.institutionName?.trim();
  const withInst = inst && !base.toLowerCase().includes(inst.toLowerCase()) ? `${inst} · ${base}` : base;
  return a.mask ? `${withInst} ••${a.mask}` : withInst;
}

/** Shared validator for sensitive account or policy numbers stored encrypted and masked in the UI. */
export const SensitiveAccountNumber = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9 -]{2,38}[A-Za-z0-9]$/, 'Use 4 to 40 letters, digits, spaces or dashes')
  .nullable()
  .optional();
