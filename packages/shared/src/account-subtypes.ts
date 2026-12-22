import { z } from 'zod';

export const TaxTreatment = z.enum(['taxable', 'tax_deferred', 'tax_free', 'unknown']);
export type TaxTreatment = z.infer<typeof TaxTreatment>;

// Plaid investment account subtypes, grouped by how withdrawals are taxed.
const TAX_DEFERRED = new Set([
  '401a', '401k', '403b', '457b', 'cash balance plan', 'ira', 'keogh', 'lif', 'lira', 'lrif', 'lrsp', 'pension',
  'prif', 'profit sharing plan', 'qshr', 'rdsp', 'resp', 'retirement', 'rlif', 'rrif', 'rrsp',
  'sarsep', 'sep ira', 'simple ira', 'sipp', 'solo 401k', 'thrift savings plan',
]);
const TAX_FREE = new Set([
  'roth', 'roth 401k', 'roth 403b', 'roth 457b', 'roth solo 401k', 'roth tsp', 'hsa', '529', 'tfsa', 'isa',
  'education savings account',
]);
const TAXABLE = new Set([
  'brokerage', 'cash isa', 'crypto exchange', 'fixed annuity', 'gic', 'health reimbursement arrangement',
  'mutual fund', 'non-custodial wallet', 'non-taxable brokerage account', 'other annuity', 'other insurance',
  'stock plan', 'trust', 'ugma', 'utma', 'variable annuity',
]);

/** Maps a Plaid or user-overridden investment subtype to its tax treatment. */
export function taxTreatment(subtype: string | null): TaxTreatment {
  const s = subtype?.toLowerCase();
  if (!s) return 'unknown';
  if (TAX_DEFERRED.has(s)) return 'tax_deferred';
  if (TAX_FREE.has(s)) return 'tax_free';
  if (TAXABLE.has(s)) return 'taxable';
  return 'unknown';
}

/** Governmental 457(b) plans have a separate deferral limit and no 10% early-withdrawal penalty after leaving the job. */
export function is457bSubtype(subtype: string | null): boolean {
  const s = subtype?.toLowerCase();
  return s === '457b' || s === 'roth 457b';
}

const K401_PRETAX_SUBTYPES = new Set(['401k', '401a', '403b', 'thrift savings plan', 'solo 401k']);
const K401_ROTH_SUBTYPES = new Set(['roth 401k', 'roth 403b', 'roth tsp', 'roth solo 401k']);
const TRADITIONAL_IRA_SUBTYPES = new Set(['ira', 'sep ira', 'simple ira', 'sarsep', 'keogh']);
const PRETAX_RETIREMENT_SUBTYPES = new Set([
  ...K401_PRETAX_SUBTYPES,
  ...TRADITIONAL_IRA_SUBTYPES,
  '457b',
  'cash balance plan',
  'profit sharing plan',
  'retirement',
]);

export const isK401PretaxSubtype = (subtype: string | null): boolean => !!subtype && K401_PRETAX_SUBTYPES.has(subtype.toLowerCase());
export const isK401RothSubtype = (subtype: string | null): boolean => !!subtype && K401_ROTH_SUBTYPES.has(subtype.toLowerCase());
export const isTraditionalIraSubtype = (subtype: string | null): boolean => !!subtype && TRADITIONAL_IRA_SUBTYPES.has(subtype.toLowerCase());
export const isPretaxRetirementSubtype = (subtype: string | null): boolean =>
  !!subtype && PRETAX_RETIREMENT_SUBTYPES.has(subtype.toLowerCase());

export const INVESTMENT_SUBTYPE_OPTIONS = [
  {
    value: '401k',
    label: '401(k)',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; RMDs apply',
  },
  {
    value: '403b',
    label: '403(b)',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; shares 401(k) deferral limit',
  },
  {
    value: '457b',
    label: '457(b)',
    bucketLabel: 'Pre-tax',
    hint: 'Separate deferral limit; no 10% early penalty after leaving work',
  },
  {
    value: '401a',
    label: '401(a)',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; RMDs apply',
  },
  {
    value: 'thrift savings plan',
    label: 'TSP',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; shares 401(k) deferral limit',
  },
  {
    value: 'solo 401k',
    label: 'Solo 401(k)',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; RMDs apply',
  },
  {
    value: 'ira',
    label: 'Traditional IRA',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; RMDs and pro-rata IRA rules apply',
  },
  {
    value: 'sep ira',
    label: 'SEP IRA',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; RMDs and pro-rata IRA rules apply',
  },
  {
    value: 'simple ira',
    label: 'SIMPLE IRA',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; RMDs and pro-rata IRA rules apply',
  },
  {
    value: 'cash balance plan',
    label: 'Cash Balance Plan',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; RMDs apply',
  },
  {
    value: 'pension',
    label: 'Pension',
    bucketLabel: 'Pre-tax',
    hint: 'Taxed as ordinary income in retirement; RMDs may apply',
  },
  {
    value: 'roth',
    label: 'Roth IRA',
    bucketLabel: 'Tax-free',
    hint: 'Qualified withdrawals are tax-free; no lifetime RMDs',
  },
  {
    value: 'roth 401k',
    label: 'Roth 401(k)',
    bucketLabel: 'Tax-free',
    hint: 'Qualified withdrawals are tax-free; shares 401(k) deferral limit',
  },
  {
    value: 'roth 403b',
    label: 'Roth 403(b)',
    bucketLabel: 'Tax-free',
    hint: 'Qualified withdrawals are tax-free; shares 401(k) deferral limit',
  },
  {
    value: 'roth 457b',
    label: 'Roth 457(b)',
    bucketLabel: 'Tax-free',
    hint: 'Qualified withdrawals are tax-free; separate deferral limit and no 10% penalty after leaving work',
  },
  {
    value: 'roth tsp',
    label: 'Roth TSP',
    bucketLabel: 'Tax-free',
    hint: 'Qualified withdrawals are tax-free; shares 401(k) deferral limit',
  },
  {
    value: 'roth solo 401k',
    label: 'Roth Solo 401(k)',
    bucketLabel: 'Tax-free',
    hint: 'Qualified withdrawals are tax-free; shares 401(k) deferral limit',
  },
  {
    value: 'hsa',
    label: 'HSA',
    bucketLabel: 'Tax-free',
    hint: 'Tax-free for medical expenses; no lifetime RMDs',
  },
  {
    value: 'brokerage',
    label: 'Brokerage',
    bucketLabel: 'Taxable',
    hint: 'Dividends and capital gains are taxable; no RMDs or early penalty',
  },
  {
    value: 'stock plan',
    label: 'Stock Plan',
    bucketLabel: 'Taxable',
    hint: 'Dividends and capital gains are taxable; unvested shares excluded',
  },
  {
    value: 'trust',
    label: 'Trust',
    bucketLabel: 'Taxable',
    hint: 'Dividends and capital gains are taxable; no RMDs or early penalty',
  },
  {
    value: '529',
    label: '529 Plan',
    bucketLabel: 'Education',
    hint: 'Excluded from retirement savings automatically',
  },
  {
    value: 'ugma',
    label: 'UGMA',
    bucketLabel: 'Custodial',
    hint: 'Excluded from retirement savings automatically',
  },
  {
    value: 'utma',
    label: 'UTMA',
    bucketLabel: 'Custodial',
    hint: 'Excluded from retirement savings automatically',
  },
  {
    value: 'other',
    label: 'Other',
    bucketLabel: 'Other',
    hint: 'Detailed retirement models this like a taxable account',
  },
] as const;

type OverrideValue = (typeof INVESTMENT_SUBTYPE_OPTIONS)[number]['value'];
export const InvestmentSubtypeOverride = z.enum(
  INVESTMENT_SUBTYPE_OPTIONS.map((o) => o.value) as [OverrideValue, ...OverrideValue[]],
);
export type InvestmentSubtypeOverride = z.infer<typeof InvestmentSubtypeOverride>;

export const INVESTMENT_SUBTYPE_LABELS: Record<string, string> = {
  ...Object.fromEntries(INVESTMENT_SUBTYPE_OPTIONS.map((o) => [o.value, o.label])),
  'profit sharing plan': 'Profit Sharing Plan',
  sep: 'SEP IRA',
  simple: 'SIMPLE IRA',
  'mutual fund': 'Mutual Fund',
  'education savings account': 'Coverdell ESA',
  retirement: 'Retirement (unspecified)',
};

/** Formats an account subtype code into a human-friendly label when known. */
export function formatInvestmentSubtype(subtype: string | null): string | null {
  if (!subtype) return null;
  return INVESTMENT_SUBTYPE_LABELS[subtype.toLowerCase()] ?? subtype;
}

const OTHER_SUBTYPE_LABELS: Record<string, string> = {
  checking: 'Checking',
  savings: 'Savings',
  'money market': 'Money market',
  cd: 'CD',
  'credit card': 'Credit card',
  mortgage: 'Mortgage',
  auto: 'Auto loan',
  student: 'Student loan',
  'home equity': 'Home equity',
  heloc: 'HELOC',
  personal: 'Personal loan',
  'line of credit': 'Line of credit',
  other: 'Loan',
  paypal: 'PayPal',
};

/** Turns a raw account subtype into a clean display label. */
export function formatAccountSubtype(subtype: string | null): string | null {
  const trimmed = subtype?.trim();
  if (!trimmed) return null;
  const key = trimmed.toLowerCase();
  if (key in INVESTMENT_SUBTYPE_LABELS) return INVESTMENT_SUBTYPE_LABELS[key]!;
  if (key in OTHER_SUBTYPE_LABELS) return OTHER_SUBTYPE_LABELS[key]!;
  if (trimmed === key) return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
  return trimmed;
}

/** True when Plaid's investment subtype is missing, unrecognized, or generic ('retirement'). */
export function isUnclearInvestmentSubtype(subtype: string | null): boolean {
  const s = subtype?.trim().toLowerCase() ?? '';
  if (!s || s === 'retirement') return true;
  return taxTreatment(s) === 'unknown';
}

/**
 * True when an investment account relies on an unclear Plaid subtype and hasn't been
 * confirmed or overridden by the user (explicitly selecting any override, including 'other', clears it).
 */
export function needsInvestmentSubtypeReview(
  subtype: string | null,
  subtypeOverride?: string | null,
): boolean {
  if (subtypeOverride) return false;
  return isUnclearInvestmentSubtype(subtype);
}
