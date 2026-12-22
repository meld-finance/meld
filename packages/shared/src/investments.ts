import { z } from 'zod';
import { TaxTreatment, taxTreatment } from './account-subtypes';
import { Account as AccountSchema } from './accounts';
import { LiabilityDetails as LiabilityDetailsSchema } from './liabilities';
import { ManualAssetKind, Month } from './overview';

export const PassiveTaxBucket = z.enum(['taxable', 'retirement']);
export type PassiveTaxBucket = z.infer<typeof PassiveTaxBucket>;

export function passiveTaxBucket(accountType: string, accountSubtype: string | null): PassiveTaxBucket {
  if (accountType === 'depository') {
    return accountSubtype?.toLowerCase() === 'hsa' ? 'retirement' : 'taxable';
  }
  const t = taxTreatment(accountSubtype);
  return t === 'tax_deferred' || t === 'tax_free' ? 'retirement' : 'taxable';
}
// --- What's inside a security ------------------------------------------------

export const AssetClass = z.enum(['us_stocks', 'intl_stocks', 'bonds', 'cash', 'other']);
export type AssetClass = z.infer<typeof AssetClass>;

/** GICS sectors. */
export const Sector = z.enum([
  'technology',
  'financials',
  'healthcare',
  'consumer_discretionary',
  'industrials',
  'communication_services',
  'consumer_staples',
  'energy',
  'utilities',
  'real_estate',
  'materials',
]);
export type Sector = z.infer<typeof Sector>;

export const Region = z.enum(['united_states', 'canada', 'europe', 'japan', 'asia_pacific', 'emerging_markets', 'other']);
export type Region = z.infer<typeof Region>;

export const BondType = z.enum(['treasury', 'government_related', 'mortgage_backed', 'corporate', 'municipal', 'international', 'other']);
export type BondType = z.infer<typeof BondType>;

/**
 * Approximate make-up of one security, looking through funds to what they hold. Every group is a
 * set of fractions summing to 1: asset classes of the whole security, sectors and regions of its
 * stock portion, bond types of its bond portion. A group is empty when it doesn't apply or is unknown.
 */
export const SecurityProfile = z.object({
  /** A short label, e.g. "US total market", "Technology", "Target date 2050". */
  category: z.string(),
  assetClasses: z.partialRecord(AssetClass, z.number()),
  sectors: z.partialRecord(Sector, z.number()),
  regions: z.partialRecord(Region, z.number()),
  bondTypes: z.partialRecord(BondType, z.number()),
  /**
   * For a security that's mostly bonds: its published SEC yield (a fraction) and average duration
   * in years, each null when not known. Absent on profiles from before it was asked for.
   */
  bondStats: z.object({ secYield: z.number().nullable(), duration: z.number().nullable() }).optional(),
});
export type SecurityProfile = z.infer<typeof SecurityProfile>;

/** At least this share in bonds makes a security a bond fund. */
export const BOND_FUND_SHARE = 0.5;

/** Cash needs no lookup. */
export const CASH_PROFILE: SecurityProfile = {
  category: 'Cash',
  assetClasses: { cash: 1 },
  sectors: {},
  regions: {},
  bondTypes: {},
};

// --- Holdings -------------------------------------------------------------------

/** Plaid's terms for an individual bond, CD or T-bill. */
export const FixedIncomeTerms = z.object({
  /** As a percent (4.5 = 4.5%). */
  yieldPercent: z.number().nullable(),
  /** coupon, coupon_equivalent, discount or yield: how Plaid's institution computed the rate. */
  yieldType: z.string().nullable(),
  maturityDate: z.string().nullable(),
  issueDate: z.string().nullable(),
  /** Paid at maturity, per unit held. */
  faceValue: z.number().nullable(),
});
export type FixedIncomeTerms = z.infer<typeof FixedIncomeTerms>;

export const Holding = z.object({
  id: z.string().uuid(),
  accountId: z.string().uuid(),
  securityId: z.string().uuid(),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  accountSubtype: z.string().nullable(),
  taxTreatment: TaxTreatment,
  ticker: z.string().nullable(),
  name: z.string().nullable(),
  /** Plaid security type: equity, etf, mutual fund, fixed income, cash, derivative, cryptocurrency, other. */
  securityType: z.string().nullable(),
  quantity: z.number(),
  price: z.number().nullable(),
  value: z.number().nullable(),
  costBasis: z.number().nullable(),
  /** Vested share quantity reported by the institution, when provided. */
  vestedQuantity: z.number().nullable().default(null),
  /** Vested market value reported by the institution, when provided. */
  vestedValue: z.number().nullable().default(null),
  /** What the security holds; null until it's been looked up, or when it couldn't be. */
  profile: SecurityProfile.nullable(),
  /** Terms of an individual bond; null for everything else. */
  fixedIncome: FixedIncomeTerms.nullable(),
});
export type Holding = z.infer<typeof Holding>;

export const LinkedManualAssetSummary = z.object({
  id: z.string().uuid(),
  kind: ManualAssetKind,
  name: z.string(),
  address: z.string().nullable(),
  /** Full current asset value (before ownership share). */
  value: z.number(),
  ownershipPercent: z.number().nullable(),
  /** Your ownership share of the asset's current value. */
  ownedValue: z.number(),
  /** Sum of your ownership share of all visible loans linked to this asset. */
  totalLinkedDebt: z.number(),
  /** Your equity share (`ownedValue - totalLinkedDebt`). */
  equity: z.number(),
  equityPct: z.number().nullable(),
  ltvPct: z.number().nullable(),
});
export type LinkedManualAssetSummary = z.infer<typeof LinkedManualAssetSummary>;

export const AccountDetail = z.object({
  account: AccountSchema,
  liability: LiabilityDetailsSchema.nullable(),
  holdings: z.array(Holding),
  /** Linked manual asset (e.g. home) and equity breakdown when a loan is secured against one. */
  linkedAsset: LinkedManualAssetSummary.nullable().optional().default(null),
});

export type AccountDetail = z.infer<typeof AccountDetail>;

export const InvestmentAccount = z.object({
  id: z.string().uuid(),
  name: z.string(),
  officialName: z.string().nullable().default(null),
  institutionName: z.string().nullable(),
  mask: z.string().nullable().default(null),
  subtype: z.string().nullable(),
  taxTreatment: TaxTreatment,
  /** Sum of the account's holdings (your share). */
  value: z.number(),
});
export type InvestmentAccount = z.infer<typeof InvestmentAccount>;

/** Holdings and accounts count only your ownership share of a joint account. */
export const InvestmentsSummary = z.object({
  totalValue: z.number(),
  holdings: z.array(Holding),
  /** Accounts with holdings, largest first. */
  accounts: z.array(InvestmentAccount),
  /** Investment account balances now vs. the snapshot nearest six months ago; null without history. */
  change: z.object({ since: z.string(), previous: z.number(), current: z.number() }).nullable(),
  /** Securities still waiting for a look inside. */
  unprofiled: z.number(),
  /** Whether an AI provider is configured to do that lookup. */
  canProfile: z.boolean(),
});
export type InvestmentsSummary = z.infer<typeof InvestmentsSummary>;

export const ProfileResult = z.object({ profiled: z.number(), unrecognized: z.number() });
export type ProfileResult = z.infer<typeof ProfileResult>;

// --- Look-through exposure ------------------------------------------------------

type Weights<K extends string> = Partial<Record<K, number>>;

/** Drops negative or non-finite weights and scales the rest to sum to 1; empty if nothing is left. */
export function normalizeWeights<K extends string>(weights: Weights<K>): Weights<K> {
  const entries = (Object.entries(weights) as [K, number][]).filter(([, w]) => Number.isFinite(w) && w > 0);
  const sum = entries.reduce((s, [, w]) => s + w, 0);
  return sum > 0 ? (Object.fromEntries(entries.map(([k, w]) => [k, w / sum])) as Weights<K>) : {};
}

function addWeighted<K extends string>(into: Weights<K>, weights: Weights<K>, amount: number): number {
  let added = 0;
  for (const [k, w] of Object.entries(normalizeWeights(weights)) as [K, number][]) {
    into[k] = (into[k] ?? 0) + amount * w;
    added += amount * w;
  }
  return added;
}

/** Dollar exposure across holdings, looking through funds. */
export type Exposure = {
  total: number;
  assetClasses: Weights<AssetClass>;
  /** Value of holdings that haven't been looked up. */
  unclassified: number;
  /** Dollars in stocks, and how much of that has known sectors and regions. */
  stocks: number;
  sectors: Weights<Sector>;
  sectorsKnown: number;
  regions: Weights<Region>;
  regionsKnown: number;
  bonds: number;
  bondTypes: Weights<BondType>;
  bondTypesKnown: number;
};

export function lookThrough(holdings: Pick<Holding, 'value' | 'profile'>[]): Exposure {
  const e: Exposure = {
    total: 0,
    assetClasses: {},
    unclassified: 0,
    stocks: 0,
    sectors: {},
    sectorsKnown: 0,
    regions: {},
    regionsKnown: 0,
    bonds: 0,
    bondTypes: {},
    bondTypesKnown: 0,
  };
  for (const h of holdings) {
    const value = h.value ?? 0;
    e.total += value;
    const classes = h.profile ? normalizeWeights(h.profile.assetClasses) : {};
    if (!h.profile || !Object.keys(classes).length) {
      e.unclassified += value;
      continue;
    }
    addWeighted(e.assetClasses, classes, value);
    const stocks = value * ((classes.us_stocks ?? 0) + (classes.intl_stocks ?? 0));
    const bonds = value * (classes.bonds ?? 0);
    e.stocks += stocks;
    e.bonds += bonds;
    e.sectorsKnown += addWeighted(e.sectors, h.profile.sectors, stocks);
    e.regionsKnown += addWeighted(e.regions, h.profile.regions, stocks);
    e.bondTypesKnown += addWeighted(e.bondTypes, h.profile.bondTypes, bonds);
  }
  return e;
}

/** Positions grouped by security across accounts, largest first. */
export function positionsBySecurity(holdings: Holding[]): { securityId: string; holdings: Holding[]; value: number }[] {
  const groups = new Map<string, Holding[]>();
  for (const h of holdings) groups.set(h.securityId, [...(groups.get(h.securityId) ?? []), h]);
  return [...groups]
    .map(([securityId, list]) => ({ securityId, holdings: list, value: list.reduce((s, h) => s + (h.value ?? 0), 0) }))
    .sort((a, b) => b.value - a.value);
}

// --- Income ---------------------------------------------------------------------

export const IncomeTotals = z.object({
  /** Dividends and fund capital gain distributions. */
  dividends: z.number(),
  interest: z.number(),
  /** The part of dividends and interest bought back into securities. */
  reinvested: z.number(),
});
export type IncomeTotals = z.infer<typeof IncomeTotals>;

/** Income from investment transactions in visible accounts, at your ownership share. */
export const InvestmentIncome = z.object({
  asOf: z.string(),
  ytd: IncomeTotals,
  ytdTaxable: IncomeTotals,
  ytdRetirement: IncomeTotals,
  /** YTD cash-sweep interest and money-market / cash-fund payouts inside investment accounts. */
  ytdSettlement: z.number(),
  /** The same stretch of last year, Jan 1 to today's date. */
  previousYtd: IncomeTotals,
  trailing12: IncomeTotals,
  /** The last 24 months including this one, oldest first. */
  months: z.array(IncomeTotals.extend({ month: Month })),
  /** Year to date, largest first. */
  byAccount: z.array(
    IncomeTotals.extend({
      accountId: z.string().uuid(),
      accountName: z.string(),
      accountOfficialName: z.string().nullable().default(null),
      institutionName: z.string().nullable().default(null),
      accountMask: z.string().nullable().default(null),
      accountSubtype: z.string().nullable().default(null),
      taxTreatment: TaxTreatment,
    }),
  ),
  /**
   * Dividends and interest per security in each account over the last 12 months, scaled to a year
   * when the account's transactions start later than that. Only securities that paid something.
   */
  byHolding: z.array(
    z.object({
      accountId: z.string().uuid(),
      securityId: z.string().uuid(),
      annualIncome: z.number(),
      /** How many days of history the figure is based on (365 when it's a full year). */
      days: z.number(),
    }),
  ),
});
export type InvestmentIncome = z.infer<typeof InvestmentIncome>;

// --- Performance ----------------------------------------------------------------

/** What came from markets vs. what you put in or took out, over one stretch of time. */
export const PerformanceTotals = z.object({
  startValue: z.number(),
  endValue: z.number(),
  /** Money added: deposits, contributions and shares transferred in. */
  contributions: z.number(),
  /** Money taken out, as a positive number. */
  withdrawals: z.number(),
  /** endValue − startValue − (contributions − withdrawals): what markets, dividends and interest earned. */
  gain: z.number(),
  /** Time-weighted return as a fraction (0.1 = 10%): growth with the timing and size of deposits taken out. */
  return: z.number().nullable(),
});
export type PerformanceTotals = z.infer<typeof PerformanceTotals>;

export const PerformancePeriod = PerformanceTotals.extend({
  /** 1m, 3m, ytd, 1y, all, or a calendar year like 2025. */
  key: z.string(),
  label: z.string(),
  start: z.string(),
  end: z.string(),
  /** The return as a yearly rate; null for stretches under a year. */
  annualized: z.number().nullable(),
  byAccount: z.array(
    PerformanceTotals.extend({
      accountId: z.string().uuid(),
      accountName: z.string(),
      accountOfficialName: z.string().nullable().default(null),
      institutionName: z.string().nullable().default(null),
      accountMask: z.string().nullable().default(null),
      accountSubtype: z.string().nullable().default(null),
    }),
  ),
});
export type PerformancePeriod = z.infer<typeof PerformancePeriod>;

export const PerformancePoint = z.object({
  date: z.string(),
  value: z.number(),
  /** Net money in (+) or out (−) that day. */
  flow: z.number(),
  /** Growth of $1 invested at the start, from time-weighted returns. */
  index: z.number(),
});
export type PerformancePoint = z.infer<typeof PerformancePoint>;

/** Investment growth separated from deposits and withdrawals, at your ownership share. */
export const InvestmentPerformance = z.object({
  asOf: z.string(),
  /** Daily, oldest first. */
  points: z.array(PerformancePoint),
  periods: z.array(PerformancePeriod),
  /** Values before this date are estimated from transactions and market prices; from it on they're recorded balances. */
  estimatedBefore: z.string().nullable(),
  /** Holdings with no market price history, valued from prices in their own transactions instead. */
  approximated: z.array(z.string()),
  /** Accounts whose transactions start well after the rest (or never do); earlier values assume no trades or deposits. */
  limitedHistory: z.array(
    z.object({
      accountName: z.string(),
      accountOfficialName: z.string().nullable().default(null),
      institutionName: z.string().nullable().default(null),
      accountMask: z.string().nullable().default(null),
      accountSubtype: z.string().nullable().default(null),
      since: z.string().nullable(),
    }),
  ),
});
export type InvestmentPerformance = z.infer<typeof InvestmentPerformance>;

// --- Activity / investment transactions -----------------------------------------

export const InvestmentActivityKind = z.enum(['trades', 'buys', 'sells', 'income', 'transfers', 'all']);
export type InvestmentActivityKind = z.infer<typeof InvestmentActivityKind>;

export const InvestmentTransaction = z.object({
  id: z.string().uuid(),
  accountId: z.string().uuid(),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  accountSubtype: z.string().nullable().default(null),
  securityId: z.string().uuid().nullable(),
  ticker: z.string().nullable(),
  securityName: z.string().nullable(),
  securityType: z.string().nullable(),
  date: z.string(),
  name: z.string(),
  type: z.string(),
  subtype: z.string().nullable(),
  quantity: z.number().nullable(),
  price: z.number().nullable(),
  amount: z.number().nullable(),
  fees: z.number().nullable(),
});
export type InvestmentTransaction = z.infer<typeof InvestmentTransaction>;

export const InvestmentTransactionQuery = z.object({
  accountId: z.string().uuid().optional(),
  kind: InvestmentActivityKind.default('trades'),
  search: z.string().trim().min(1).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type InvestmentTransactionQuery = z.input<typeof InvestmentTransactionQuery>;

export const InvestmentTransactionPage = z.object({
  transactions: z.array(InvestmentTransaction),
  total: z.number().int(),
  /** Distinct calendar years (YYYY, newest first) with synced investment transactions in visible accounts. */
  years: z.array(z.string()).default([]),
});
export type InvestmentTransactionPage = z.infer<typeof InvestmentTransactionPage>;
