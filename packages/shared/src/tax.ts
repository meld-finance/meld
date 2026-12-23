import { z } from 'zod';
import { accountDisplayName, fromAccountRef } from './accounts';
import { FilingStatus } from './profile';

const amount = z.number().nonnegative().nullable();

export const WithholdingMode = z.enum(['ytd_pace', 'full_year']);
export type WithholdingMode = z.infer<typeof WithholdingMode>;

/**
 * What a tax estimate needs that Meld can't see in synced accounts, for one tax year. Every field is
 * optional; null means "use what Meld detected" where there's something to detect, else nothing.
 */
export const TaxSettings = z.object({
  /** Per-year override for gross W-2 cash wages (salary & bonus, before 401(k)/HSA/Sec 125 benefits, excluding RSUs); single/separate override, or legacy combined override when per-partner overrides are null. */
  wagesOverride: amount.default(null),
  /** Per-year override for your own gross W-2 cash wages when filing with a partner (partner still falls back to their Profile baseline if left null). */
  yourWagesOverride: amount.default(null),
  /** Per-year override for your partner's gross W-2 cash wages (your pay still falls back to your Profile baseline if left null). */
  partnerWagesOverride: amount.default(null),
  /** Per-year override for net self-employment (1099) profit (added on top of W-2 wages); single/separate override, or legacy combined override when per-partner overrides are null. */
  selfEmploymentIncome: amount,
  /** Per-year override for your own net self-employment profit when filing with a partner. */
  yourSelfEmploymentIncome: amount.default(null),
  /** Per-year override for your partner's net self-employment profit. */
  partnerSelfEmploymentIncome: amount.default(null),
  /** Additional W-2 RSU vest income for the year not tracked in Accounts → Investments → Equity (e.g., from a former employer's paystub or W-2). */
  additionalRsuIncome: amount.default(null),
  /** Taxable income not in gross pay or synced accounts: IRA distributions, Roth conversions, rental profit. */
  otherIncome: amount,
  /** Pre-tax 401(k)/403(b) deferrals for the whole year, both spouses. */
  pretax401k: amount,
  /** Annual Section 125 pre-tax payroll benefits (medical, dental, vision premiums, healthcare/dependent-care FSA, commuter). Excluded from federal/state taxable wages and Medicare wages. */
  pretaxBenefits: amount.default(null),
  /** HSA contributions for the whole year, payroll and direct. */
  hsaContributions: amount,
  hsaCoverage: z.enum(['self', 'family']).nullable(),
  /** Whether you (or, filing jointly, either of you) can contribute to a workplace retirement plan. */
  coveredByWorkplacePlan: z.boolean().nullable(),
  /** Withheld federal income tax (YTD pace or full-year total, per withholdingMode). */
  federalWithheld: amount,
  /** Withheld state income tax (YTD pace or full-year total, per withholdingMode). */
  stateWithheld: amount,
  /** Whether entered federal/state withholding is YTD on ongoing paychecks (projected to year-end) or already the full-year / final total. */
  withholdingMode: WithholdingMode.default('ytd_pace'),
  /** Estimated tax payments made for the year. */
  federalEstimatedPayments: amount,
  stateEstimatedPayments: amount,
  propertyTax: amount,
  /** Mortgage interest, charity and other itemized deductions, apart from state and local taxes. */
  otherItemized: amount,
  /** Optional custom effective state and local tax rate (%), overriding Meld's built-in state tables (for example, to include NYC or local municipal taxes). */
  stateFlatRate: z.number().min(0).max(20).nullable(),
  /** Realized gains from your broker's statements, in place of Meld's estimate. */
  realizedGainsOverride: z.object({ shortTerm: z.number(), longTerm: z.number() }).nullable(),
  /** Prior-year capital loss carryforward from last year's Schedule D (positive dollar amounts), applied before current-year netting. */
  capitalLossCarryforward: z
    .object({ shortTerm: z.number().nonnegative(), longTerm: z.number().nonnegative() })
    .nullable()
    .default(null),
});
export type TaxSettings = z.infer<typeof TaxSettings>;

/** Resolved full-year inputs passed to the pure tax estimator (used on server and for live client what-if previews). */
export const TaxCalcInputs = z.object({
  year: z.number(),
  filingStatus: FilingStatus,
  state: z.string().nullable(),
  childrenUnder17: z.number(),
  dependents: z.number(),
  wagesGross: z.number(),
  rsuVesting: z.number().default(0),
  selfEmployment: z.number(),
  otherIncome: z.number(),
  pretax401k: z.number(),
  pretaxBenefits: z.number().default(0),
  hsa: z.number(),
  iraDeduction: z.number(),
  selfEmployedRetirement: z.number(),
  interest: z.number(),
  ordinaryDividends: z.number(),
  qualifiedDividends: z.number(),
  shortTermGains: z.number(),
  longTermGains: z.number(),
  shortTermLossCarryforward: z.number().nonnegative().default(0),
  longTermLossCarryforward: z.number().nonnegative().default(0),
  propertyTax: z.number(),
  otherItemized: z.number(),
  stateFlatRate: z.number().nullable(),
});
export type TaxCalcInputs = z.infer<typeof TaxCalcInputs>;

export const EMPTY_TAX_SETTINGS: TaxSettings = {
  wagesOverride: null,
  yourWagesOverride: null,
  partnerWagesOverride: null,
  selfEmploymentIncome: null,
  yourSelfEmploymentIncome: null,
  partnerSelfEmploymentIncome: null,
  additionalRsuIncome: null,
  otherIncome: null,
  pretax401k: null,
  pretaxBenefits: null,
  hsaContributions: null,
  hsaCoverage: null,
  coveredByWorkplacePlan: null,
  federalWithheld: null,
  stateWithheld: null,
  withholdingMode: 'ytd_pace',
  federalEstimatedPayments: null,
  stateEstimatedPayments: null,
  propertyTax: null,
  otherItemized: null,
  stateFlatRate: null,
  realizedGainsOverride: null,
  capitalLossCarryforward: null,
};

export const WagesSource = z.enum(['override', 'profile', 'estimated', 'none']);
export type WagesSource = z.infer<typeof WagesSource>;

export const SelfEmploymentSource = z.enum(['override', 'profile', 'none']);
export type SelfEmploymentSource = z.infer<typeof SelfEmploymentSource>;

/** Income for the full year, as projected. */
export const TaxIncome = z.object({
  wages: z.number(),
  /** W-2 ordinary income from RSU vests (vested YTD + remaining scheduled this year). */
  rsuVesting: z.number(),
  selfEmployment: z.number(),
  interest: z.number(),
  ordinaryDividends: z.number(),
  qualifiedDividends: z.number(),
  /** Net short- and long-term capital gains, after netting; a net loss shows as negative. */
  shortTermGains: z.number(),
  longTermGains: z.number(),
  /** Net capital loss deducted against ordinary income this year (0 to $3,000, or $1,500 MFS). */
  capitalLossDeduction: z.number().default(0),
  /** Excess net capital loss carrying forward to next year (shortTermLossCarryforwardOut + longTermLossCarryforwardOut). */
  capitalLossCarryforward: z.number().default(0),
  /** Short-term portion of capital loss carrying forward to next year (consumed before long-term by the annual deduction). */
  shortTermLossCarryforwardOut: z.number().default(0),
  /** Long-term portion of capital loss carrying forward to next year. */
  longTermLossCarryforwardOut: z.number().default(0),
  other: z.number(),
  /** Pre-tax retirement, Section 125 benefits, and HSA money that never shows up in taxable income. */
  pretax401k: z.number(),
  pretaxBenefits: z.number().default(0),
  hsa: z.number(),
});
export type TaxIncome = z.infer<typeof TaxIncome>;

export const BracketSlice = z.object({ rate: z.number(), from: z.number(), upTo: z.number().nullable(), taxed: z.number() });
export type BracketSlice = z.infer<typeof BracketSlice>;

export const FederalTax = z.object({
  agi: z.number(),
  deduction: z.number(),
  itemized: z.boolean(),
  taxableIncome: z.number(),
  /** Taxable income at ordinary rates; the rest is long-term gains and qualified dividends. */
  ordinaryIncome: z.number(),
  /** Long-term gains and qualified dividends stacked on top of ordinary income. */
  preferentialIncome: z.number(),
  ordinaryTax: z.number(),
  capitalGainsTax: z.number(),
  netInvestmentIncomeTax: z.number(),
  /** Investment income subject to the 3.8% NIIT: min(net investment income, max(0, MAGI - niitThreshold)). */
  niitTaxed: z.number(),
  additionalMedicareTax: z.number(),
  selfEmploymentTax: z.number(),
  childTaxCredit: z.number(),
  total: z.number(),
  /** The ordinary bracket the next dollar of income lands in. */
  bracketRate: z.number(),
  /** Ordinary income that still fits in the current bracket; null in the top one. */
  bracketRoom: z.number().nullable(),
  brackets: z.array(BracketSlice),
  /** Federal LTCG/qualified dividend tiers (0%, 15%, 20%) and dollars taxed in each. */
  capitalGainsBrackets: z.array(BracketSlice),
  /** Federal LTCG bracket rate the next dollar of long-term gain lands in (0, 0.15, or 0.2). */
  capitalGainsBracketRate: z.number(),
  /** Long-term gains that would still be taxed at 0%. */
  zeroRateGainRoom: z.number(),
  /** Long-term gains that would still fit below the 20% threshold (at 0% or 15%). */
  fifteenRateGainRoom: z.number(),
  /** MAGI threshold above which the 3.8% Net Investment Income Tax applies. */
  niitThreshold: z.number(),
  /** MAGI headroom remaining before the 3.8% NIIT applies. */
  niitRoom: z.number(),
});
export type FederalTax = z.infer<typeof FederalTax>;

export const StateTax = z.object({
  state: z.string(),
  /** 'tables': Meld's built-in state brackets; 'flat': your custom state/local rate override; 'none': no broad state income tax. */
  method: z.enum(['tables', 'flat', 'none']),
  /** The year of the tables used, when they're not the tax year's. */
  tablesYear: z.number().nullable(),
  taxableIncome: z.number(),
  total: z.number(),
  bracketRate: z.number(),
  /** Taxable income still fitting in the current state bracket before the next bracket or surcharge; null at top/flat/none. */
  bracketRoom: z.number().nullable(),
  brackets: z.array(BracketSlice),
  /** HSA contributions added back into state AGI in nonconforming states (CA, NJ). */
  hsaAddedBack: z.number(),
  /** Disallowed federal capital loss deduction and prior-year carryforward added back in nonconforming states (PA, NJ). */
  capitalLossAddedBack: z.number().default(0),
  /** Combined state standard/itemized deduction and personal/dependent exemptions subtracted from state AGI. */
  deduction: z.number(),
  /** State personal/dependent/deduction credits subtracted after bracket tax. */
  credits: z.number(),
  /** Optional high-earner surtax threshold above state taxable income (e.g. CA 1% over $1M, MA 4% over threshold). */
  surcharge: z.object({ rate: z.number(), from: z.number() }).nullable(),
});
export type StateTax = z.infer<typeof StateTax>;

export const HarvestCandidate = z.object({
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  ticker: z.string().nullable(),
  name: z.string().nullable(),
  value: z.number(),
  costBasis: z.number(),
  /** Negative: the unrealized loss. */
  gain: z.number(),
  /** Share of the position bought within the last year (short-term), 0–1. */
  shortTermShare: z.number(),
  /** The latest purchase in any account within 30 days, which would make selling at a loss a wash sale. */
  recentPurchase: z.iso.date().nullable(),
  /** An RSU vest in the last 30 days for the same ticker (acquisition for wash-sale rules). */
  recentVest: z.iso.date().nullable().default(null),
  /** A scheduled RSU vest in the next 30 days for the same ticker (acquisition for wash-sale rules). */
  upcomingVest: z.iso.date().nullable().default(null),
});
export type HarvestCandidate = z.infer<typeof HarvestCandidate>;

export const BrokerCsvFormat = z.enum(['fidelity', 'schwab', 'vanguard', 'etrade', 'generic']);
export type BrokerCsvFormat = z.infer<typeof BrokerCsvFormat>;

export const RealizedGainsPreviewRequest = z.object({
  filename: z.string().min(1).max(255),
  csv: z.string().min(1).max(5_000_000),
});
export type RealizedGainsPreviewRequest = z.infer<typeof RealizedGainsPreviewRequest>;

export const RealizedGainsImportRequest = RealizedGainsPreviewRequest.extend({
  accountMap: z.record(z.string(), z.string().uuid().nullable()),
});
export type RealizedGainsImportRequest = z.infer<typeof RealizedGainsImportRequest>;

export const RealizedGainsPreviewAccount = z.object({
  accountKey: z.string(),
  accountMask: z.string().nullable(),
  suggestedAccountId: z.string().uuid().nullable(),
  matchReason: z.string().nullable(),
  lotCount: z.number().int(),
  saleCount: z.number().int(),
  matchedPlaidSales: z.number().int(),
  proceeds: z.number(),
  costBasis: z.number(),
  shortTermGain: z.number(),
  longTermGain: z.number(),
  replacesExistingLots: z.number().int(),
});
export type RealizedGainsPreviewAccount = z.infer<typeof RealizedGainsPreviewAccount>;

export const RealizedGainsPreview = z.object({
  broker: BrokerCsvFormat,
  targetYear: z.number().int(),
  detectedYears: z.array(z.number().int()),
  rowCount: z.number().int(),
  skippedOtherYearCount: z.number().int(),
  accounts: z.array(RealizedGainsPreviewAccount),
  availableAccounts: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
      officialName: z.string().nullable(),
      institutionName: z.string().nullable(),
      mask: z.string().nullable(),
      subtype: z.string().nullable(),
    }),
  ),
  totals: z.object({
    lotCount: z.number().int(),
    saleCount: z.number().int(),
    proceeds: z.number(),
    costBasis: z.number(),
    shortTermGain: z.number(),
    longTermGain: z.number(),
    washSaleDisallowed: z.number(),
  }),
  warnings: z.array(z.string()),
});
export type RealizedGainsPreview = z.infer<typeof RealizedGainsPreview>;

export const RealizedGainsImportResult = z.object({
  importId: z.string().uuid(),
  broker: BrokerCsvFormat,
  year: z.number().int(),
  lotCount: z.number().int(),
  saleCount: z.number().int(),
  matchedPlaidSales: z.number().int(),
  shortTermGain: z.number(),
  longTermGain: z.number(),
});
export type RealizedGainsImportResult = z.infer<typeof RealizedGainsImportResult>;

export const RealizedGainImportSummary = z.object({
  id: z.string().uuid(),
  broker: BrokerCsvFormat,
  filename: z.string(),
  createdAt: z.string(),
  lotCount: z.number().int(),
  saleCount: z.number().int(),
  shortTermGain: z.number(),
  longTermGain: z.number(),
  accounts: z.array(
    z.object({
      accountId: z.string().uuid().nullable(),
      accountName: z.string(),
      accountMask: z.string().nullable(),
      lotCount: z.number().int(),
    }),
  ),
});
export type RealizedGainImportSummary = z.infer<typeof RealizedGainImportSummary>;

export const RealizedSaleItem = z.object({
  accountId: z.string().uuid().nullable(),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  ticker: z.string().nullable(),
  name: z.string().nullable(),
  date: z.iso.date(),
  quantity: z.number().nullable(),
  proceeds: z.number(),
  costBasis: z.number(),
  shortTerm: z.number(),
  longTerm: z.number(),
  gain: z.number(),
  source: z.enum(['verified', 'estimated']),
  matchedPlaid: z.boolean().default(false),
  broker: BrokerCsvFormat.nullable().default(null),
  lotCount: z.number().int().default(0),
  rough: z.boolean().default(false),
});
export type RealizedSaleItem = z.infer<typeof RealizedSaleItem>;

export const HarvestedSale = z.object({
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  ticker: z.string().nullable(),
  name: z.string().nullable(),
  date: z.iso.date(),
  proceeds: z.number(),
  costBasis: z.number(),
  /** Negative: the realized loss. */
  gain: z.number(),
  shortTermShare: z.number(),
  source: z.enum(['verified', 'estimated']).default('estimated'),
  rough: z.boolean().default(false),
  rebuyClearDate: z.iso.date().nullable().default(null),
});
export type HarvestedSale = z.infer<typeof HarvestedSale>;

export const HarvestSummary = z.object({
  annualDeductionLimit: z.number(),
  harvestedLossesYtd: z.number(),
  netRealizedGainsYtd: z.number(),
  priorCarryforward: z.number(),
  netCapitalPosition: z.number(),
  remainingForThisYear: z.number(),
  ordinaryDeductionUsed: z.number(),
  carryforwardToNextYear: z.number(),
  usingBrokerOverride: z.boolean(),
  verifiedByCsv: z.boolean().default(false),
});
export type HarvestSummary = z.infer<typeof HarvestSummary>;

export const TaxSuggestion = z.object({
  id: z.string(),
  kind: z.enum(['save', 'warning', 'info']),
  title: z.string(),
  detail: z.string(),
  /** Estimated tax saved this year (negative: a cost now), or null when it isn't a this-year saving. */
  impact: z.number().nullable(),
  /** What to ask Ask Meld to go further. */
  question: z.string(),
});
export type TaxSuggestion = z.infer<typeof TaxSuggestion>;

/** A move with a date on it: what to do, by when, and what it's worth. */
export const ChecklistItem = z.object({
  /** Stable within a year, so a tick sticks. */
  id: z.string(),
  due: z.iso.date(),
  /** What happens on the due date: "Last trading day", "Last paycheck", "Payment due", "Filing deadline". */
  dueLabel: z.string(),
  title: z.string(),
  detail: z.string(),
  /** Estimated tax saved this year, when there is one. */
  impact: z.number().nullable(),
  /** The suggestion this puts a date on, if any. */
  suggestionId: z.string().nullable(),
  /** Rests on something Meld can't see (an FSA, payroll timing), so it may not apply. */
  general: z.boolean(),
  /** Ticked off. */
  done: z.boolean(),
  question: z.string(),
});
export type ChecklistItem = z.infer<typeof ChecklistItem>;

export const ChecklistDone = z.object({ id: z.string().min(1).max(60), done: z.boolean() });
export type ChecklistDone = z.infer<typeof ChecklistDone>;

export const TaxPlan = z.object({
  year: z.number(),
  asOf: z.iso.date(),
  /** Share of the year gone, 0–1; past years are 1. */
  elapsed: z.number(),
  /** The year of the federal tables used, when they're not the tax year's. */
  federalTablesYear: z.number().nullable(),
  filingStatus: FilingStatus.nullable(),
  /** What's needed before there's an estimate: 'filingStatus', 'income'. */
  missing: z.array(z.enum(['filingStatus', 'income'])),
  settings: TaxSettings,
  /** What Meld found in synced accounts so far this year (your ownership share). */
  detected: z.object({
    paychecks: z.number(),
    projectedPaychecks: z.number().default(0),
    estimatedGrossWages: z.number().default(0),
    contractorDeposits: z.number(),
    projectedContractorDeposits: z.number().default(0),
    interest: z.number(),
    ordinaryDividends: z.number(),
    qualifiedDividends: z.number(),
    capitalGainDistributions: z.number(),
    realizedShortTerm: z.number(),
    realizedLongTerm: z.number(),
    /** The realized gains rest on transactions that didn't add up, so treat them as rough. */
    realizedRough: z.boolean(),
    sales: z.number(),
    /** Sales verified from an uploaded broker realized-gains CSV. */
    verifiedSales: z.number().int().default(0),
    /** Remaining taxable sales estimated with average cost. */
    estimatedSales: z.number().int().default(0),
    /** True when Plaid's current holding cost basis diverges from average-cost replay on unverified sales. */
    basisMismatch: z.boolean().default(false),
    k401Contributions: z.number(),
    k401Accounts: z.number(),
    /** Roth 401(k)/403(b)/TSP contributions (share the employee deferral limit with pre-tax 401(k)/403(b)). */
    roth401kContributions: z.number().default(0),
    /** Governmental 457(b) contributions (separate deferral limit that stacks on top of 401(k)/403(b)). */
    k457bContributions: z.number().default(0),
    k457bAccounts: z.number().default(0),
    hsaContributions: z.number(),
    hsaAccount: z.boolean(),
    iraContributions: z.number(),
    rothContributions: z.number(),
    /** Pre-tax IRA balances, which make a backdoor Roth partly taxable. */
    traditionalIraBalance: z.number(),
    /** All pre-tax retirement balances subject to RMDs (traditional IRAs plus pre-tax 401(k)/403(b)/457(b)/TSP). */
    pretaxRetirementBalance: z.number().default(0),
    has529: z.boolean(),
    rsuVestedYtd: z.number(),
    rsuScheduledRemaining: z.number(),
    rsuWithheldYtd: z.number(),
    rsuProjectedWithholdingRemaining: z.number(),
    rsuWithholdingGap: z.number(),
    rsuZeroBasisTickers: z.array(z.string()),
  }),
  /** Where the earned income figures came from. */
  incomeSources: z.object({
    wages: WagesSource,
    selfEmployment: SelfEmploymentSource,
    profileWages: z.number().nullable(),
    profileSelfEmployment: z.number().nullable(),
    includePartner: z.boolean().default(false),
    hasPartner: z.boolean().default(false),
    partnerName: z.string().nullable().default(null),
    yourProfileWages: z.number().nullable().default(null),
    partnerProfileWages: z.number().nullable().default(null),
    yourProfileSelfEmployment: z.number().nullable().default(null),
    partnerProfileSelfEmployment: z.number().nullable().default(null),
    resolvedWagesGross: z.number().default(0),
  }),
  /** Visible investment accounts whose Plaid subtype is unclear and not yet overridden. */
  unclearAccounts: z
    .array(
      z.object({
        id: z.string().uuid(),
        name: z.string(),
        officialName: z.string().nullable().default(null),
        institutionName: z.string().nullable().default(null),
        mask: z.string().nullable().default(null),
      }),
    )
    .default([]),
  income: TaxIncome.nullable(),
  federal: FederalTax.nullable(),
  state: StateTax.nullable(),
  totalTax: z.number().nullable(),
  /** Total tax over gross income. */
  effectiveRate: z.number().nullable(),
  /** Federal and state tax on the next $1,000 of ordinary income. */
  marginalRate: z.number().nullable(),
  /** Projected tax minus projected withholding and estimated payments; null without withholding entered. */
  balanceDue: z.number().nullable(),
  harvest: z.array(HarvestCandidate),
  harvestedSales: z.array(HarvestedSale).default([]),
  harvestSummary: HarvestSummary,
  /** Verified and estimated realized sales for the tax year, newest first. */
  realizedSales: z.array(RealizedSaleItem).default([]),
  /** Uploaded broker realized-gains CSV imports for the tax year. */
  realizedImports: z.array(RealizedGainImportSummary).default([]),
  suggestions: z.array(TaxSuggestion),
  /** Dated moves still ahead for this tax year, soonest first; empty once every deadline has passed. */
  checklist: z.array(ChecklistItem),
  /** Where the numbers rest on assumptions. */
  notes: z.array(z.string()),
  /** Resolved full-year inputs passed to `estimateTax` for live client what-if previews, or null until an estimate exists. */
  calcInputs: TaxCalcInputs.nullable(),
});
export type TaxPlan = z.infer<typeof TaxPlan>;

export type RealizedSalesAccountSummary = {
  key: string;
  accountId: string | null;
  label: string;
  saleCount: number;
  proceeds: number;
  costBasis: number;
  shortTerm: number;
  longTerm: number;
  gain: number;
  hasRough: boolean;
};

const round2Tax = (n: number) => Math.round(n * 100) / 100;

/** Aggregates realized sales (verified or estimated) per account, sorted by sale count then net gain magnitude. */
export function summarizeRealizedSalesByAccount(sales: readonly RealizedSaleItem[]): RealizedSalesAccountSummary[] {
  const byAccount = new Map<string, RealizedSalesAccountSummary>();
  for (const s of sales) {
    const key = s.accountId ?? `unlinked:${s.broker ?? 'unknown'}:${s.accountMask ?? s.accountName}`;
    const existing = byAccount.get(key);
    if (existing) {
      existing.saleCount += 1;
      existing.proceeds = round2Tax(existing.proceeds + s.proceeds);
      existing.costBasis = round2Tax(existing.costBasis + s.costBasis);
      existing.shortTerm = round2Tax(existing.shortTerm + s.shortTerm);
      existing.longTerm = round2Tax(existing.longTerm + s.longTerm);
      existing.gain = round2Tax(existing.gain + s.gain);
      existing.hasRough ||= s.rough;
    } else {
      byAccount.set(key, {
        key,
        accountId: s.accountId,
        label: accountDisplayName(fromAccountRef(s)),
        saleCount: 1,
        proceeds: round2Tax(s.proceeds),
        costBasis: round2Tax(s.costBasis),
        shortTerm: round2Tax(s.shortTerm),
        longTerm: round2Tax(s.longTerm),
        gain: round2Tax(s.gain),
        hasRough: s.rough,
      });
    }
  }
  return [...byAccount.values()].sort(
    (a, b) => b.saleCount - a.saleCount || Math.abs(b.gain) - Math.abs(a.gain) || a.label.localeCompare(b.label),
  );
}

/** Formats summarized per-account sales into a concise natural-language list (e.g. "Vanguard (4) and Fidelity (2)"). */
export function formatRealizedAccountsSummary(accounts: readonly RealizedSalesAccountSummary[], maxNamed = 3): string {
  if (accounts.length === 0) return '';
  if (accounts.length === 1) {
    const a = accounts[0]!;
    return `${a.label} (${a.saleCount} ${a.saleCount === 1 ? 'sale' : 'sales'})`;
  }
  if (accounts.length <= maxNamed) {
    const parts = accounts.map((a) => `${a.label} (${a.saleCount})`);
    if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
    return `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
  }
  const head = accounts.slice(0, maxNamed).map((a) => `${a.label} (${a.saleCount})`);
  const rest = accounts.length - maxNamed;
  return `${head.join(', ')}, and ${rest} more account${rest === 1 ? '' : 's'}`;
}

export type DetectedWagesInputState = {
  /** Rounded detected gross W-2 estimate from paychecks (0 if no paychecks detected). */
  estimatedGross: number;
  /** Value to save for `TaxSettings.wagesOverride` to use detected gross (`null` restores live auto-estimation when no Profile W-2 baseline exists). */
  overrideValue: number | null;
  /** True when the saved and draft inputs already resolve to the detected gross estimate. */
  usingDetected: boolean;
  /** Which mode currently resolves to detected gross, for status copy. */
  usingMode: 'auto' | 'pinned' | 'profile' | null;
  /** True when a valid non-null draft W-2 override is lower than detected annualized net paychecks. */
  belowDetectedPaychecks: boolean;
};

/** Determines whether the W-2 gross input already uses detected paychecks, what override value applies detected gross, and whether the draft is below net paychecks. */
export function getDetectedWagesInputState(params: {
  estimatedGrossWages: number;
  paychecks: number;
  projectedPaychecks: number;
  profileWages: number | null;
  savedWagesOverride: number | null;
  draftWagesOverride: number | null;
  draftInvalid?: boolean;
}): DetectedWagesInputState {
  const estimatedGross = Math.round(params.estimatedGrossWages);
  if (estimatedGross <= 0) {
    return {
      estimatedGross: 0,
      overrideValue: null,
      usingDetected: false,
      usingMode: null,
      belowDetectedPaychecks: false,
    };
  }
  const overrideValue = params.profileWages === null ? null : estimatedGross;
  const usingAuto =
    params.profileWages === null && params.savedWagesOverride === null && params.draftWagesOverride === null;
  const usingPinned =
    params.savedWagesOverride !== null &&
    Math.round(params.savedWagesOverride) === estimatedGross &&
    params.draftWagesOverride !== null &&
    Math.round(params.draftWagesOverride) === estimatedGross;
  const usingProfile =
    params.profileWages !== null &&
    Math.round(params.profileWages) === estimatedGross &&
    params.savedWagesOverride === null &&
    params.draftWagesOverride === null;
  const usingMode: DetectedWagesInputState['usingMode'] = usingAuto
    ? 'auto'
    : usingPinned
      ? 'pinned'
      : usingProfile
        ? 'profile'
        : null;
  const belowDetectedPaychecks =
    params.paychecks > 0 &&
    params.draftWagesOverride !== null &&
    !params.draftInvalid &&
    params.draftWagesOverride < params.projectedPaychecks;
  return {
    estimatedGross,
    overrideValue,
    usingDetected: usingMode !== null,
    usingMode,
    belowDetectedPaychecks,
  };
}
