import { z } from 'zod';
import { formatAccountSubtype, InvestmentSubtypeOverride, needsInvestmentSubtypeReview } from './account-subtypes';

export const AccountType = z.enum([
  'depository',
  'credit',
  'investment',
  'loan',
  'mortgage',
  'other',
]);
export type AccountType = z.infer<typeof AccountType>;

export const AccountSource = z.enum(['plaid', 'manual', 'direct']);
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

export type AccountLabelInput = {
  name: string;
  officialName?: string | null;
  institutionName?: string | null;
  subtype?: string | null;
  mask?: string | null;
};

export type AccountRef = {
  accountName: string;
  accountOfficialName?: string | null;
  institutionName?: string | null;
  accountSubtype?: string | null;
  accountMask?: string | null;
};

/** Adapts an API DTO's `account*` reference fields to `AccountLabelInput`. */
export function fromAccountRef(r: AccountRef): AccountLabelInput {
  return {
    name: r.accountName,
    officialName: r.accountOfficialName,
    institutionName: r.institutionName,
    subtype: r.accountSubtype,
    mask: r.accountMask,
  };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isMaskOnly(text: string, mask?: string | null): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^(?:[*•xX.]{2,}|#)\s*[-–—]?\s*[A-Za-z0-9]{2,6}$/.test(t)) return true;
  if (/^\d{4,6}$/.test(t)) return true;
  const m = mask?.trim();
  if (m && new RegExp(`^[*•xX.#\\-–—\\s]*${escapeRegex(m)}$`, 'i').test(t)) return true;
  return false;
}

function endsWithMask(text: string, mask: string): boolean {
  const m = mask.trim();
  if (!m) return false;
  return new RegExp(`(?:^|[*•xX]{2,}|[-–—#]|\\.\\.\\.)\\s*${escapeRegex(m)}$`, 'i').test(text.trim());
}

/** Best descriptive name for an account, falling back from officialName → name → formatted subtype when Plaid puts just a mask in the name. */
export function accountTitle(a: AccountLabelInput): string {
  const official = a.officialName?.trim() ?? '';
  const short = a.name.trim();
  const mask = a.mask?.trim();
  if (official && !isMaskOnly(official, mask)) return official;
  if (short && !isMaskOnly(short, mask)) return short;
  const sub = formatAccountSubtype(a.subtype ?? null);
  if (sub) return sub;
  return official || short || (mask ? `••${mask}` : 'Account');
}

/** Full human-readable account label: institution, official (or short) name, and last 4 digits. */
export function accountDisplayName(a: AccountLabelInput): string {
  const title = accountTitle(a);
  const inst = a.institutionName?.trim();
  const mask = a.mask?.trim();
  if (isMaskOnly(title, mask)) {
    const tail = mask ? `••${mask}` : title;
    return inst ? `${inst} · ${tail}` : tail;
  }
  const withInst = inst && !title.toLowerCase().includes(inst.toLowerCase()) ? `${inst} · ${title}` : title;
  return mask && !endsWithMask(withInst, mask) ? `${withInst} ••${mask}` : withInst;
}

/** Shared validator for sensitive account or policy numbers stored encrypted and masked in the UI. */
export const SensitiveAccountNumber = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9 -]{2,38}[A-Za-z0-9]$/, 'Use 4 to 40 letters, digits, spaces or dashes')
  .nullable()
  .optional();
