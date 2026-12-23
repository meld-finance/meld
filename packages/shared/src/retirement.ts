import { z } from 'zod';
import { TaxTreatment } from './account-subtypes';
import { remainingLoanBalance } from './liabilities';
import { Child, FilingStatus, partnerName } from './profile';
import {
  applyBucketLump,
  buildRetirementNudges,
  buildRetirementTaxContext,
  ContributionSplit,
  initBucketState,
  normalizeContributionSplit,
  PlanningMode,
  RothConversionBracket,
  scaleBucketState,
  stepBucketYear,
  summarizeBuckets,
  totalBuckets,
  WithdrawalOrder,
  type BucketBalances,
  type BucketWithdrawals,
  type DetailedRetirementConfig,
  type RetirementNudge,
  type RetirementTaxContext,
} from './retirement-tax';
import { claimingFactor, estimateSocialSecurityMonthly, formatFullRetirementAge, resolveCoupleSocialSecurity } from './social-security';
import { estimateAfterTaxIncome } from './tax-tables';

/** Special `childId` value indicating a life event is timed to your partner's age. */
export const PARTNER_AGE_ID = 'partner' as const;

/** A property you plan to sell to help fund retirement. Properties not listed aren't counted. */
export const PropertySale = z.object({
  /** A manual asset of kind `home`. */
  assetId: z.string().uuid(),
  sellAge: z.number().int().min(18).max(120),
  /** The mortgage on it, paid off from the sale. */
  mortgageAccountId: z.string().uuid().nullable(),
  /** Rent minus costs per year until the sale; negative if it costs more than it earns. */
  netRentAnnual: z.number().nullable(),
});
export type PropertySale = z.infer<typeof PropertySale>;

/**
 * What a life event changes:
 * - `spending`: yearly spending in retirement, e.g. kids leaving home or a mortgage paid off.
 * - `income`: money coming in, e.g. part-time work; it covers spending in retirement and is saved before.
 * - `saving`: what you put away each year before retiring, e.g. a raise or catch-up contributions.
 * - `once`: a one-time sum in (positive) or out (negative) of savings at `startAge`, e.g. an inheritance.
 */
export const LifeEventKind = z.enum(['spending', 'income', 'saving', 'once']);
export type LifeEventKind = z.infer<typeof LifeEventKind>;

/** A life event: a change to spending, income or saving over a span of ages, or a one-time sum. */
export const SpendingChange = z.object({
  label: z.string().trim().min(1).max(60),
  kind: LifeEventKind.default('spending'),
  /** Whose ages startAge and endAge are: a child's id from the profile, or null for yours. */
  childId: z.string().min(1).max(40).nullable().default(null),
  startAge: z.number().int().min(0).max(120),
  /** The first age it no longer applies; null if it never ends. Ignored for `once`. */
  endAge: z.number().int().min(0).max(120).nullable(),
  /** Yearly, in today's dollars; negative for less. For `once`, the sum itself. */
  annualChange: z.number(),
  /** Entered per month; annualChange is still yearly. Never set for `once`. */
  monthly: z.boolean().default(false),
});
export type SpendingChange = z.infer<typeof SpendingChange>;

/**
 * Retirement assumptions. Every number is optional: null means "use the default" (see
 * RETIREMENT_DEFAULTS and RetirementSummary['defaults']). Amounts are yearly, in today's dollars.
 */
export const RetirementPlan = z.object({
  retirementAge: z.number().int().min(18).max(100).nullable(),
  lifeExpectancy: z.number().int().min(50).max(120).nullable(),
  /** What you and your employer put in each year, all accounts together. */
  annualContribution: z.number().nonnegative().nullable(),
  /** Partner's retirement age (in partner's own ages); used when a partner is on the profile. */
  partnerRetirementAge: z.number().int().min(18).max(100).nullable(),
  /** Partner's plan-to age (in partner's own ages); plan extends to the later of both horizons. */
  partnerLifeExpectancy: z.number().int().min(50).max(120).nullable(),
  /** What your partner and their employer put in each year while working. */
  partnerAnnualContribution: z.number().nonnegative().nullable(),
  /** Yearly return after inflation, in percent. */
  expectedReturn: z.number().min(-5).max(15).nullable(),
  /** Yearly spending today; spending changes and the slowdown with age adjust it from there. */
  annualSpending: z.number().nonnegative().nullable(),
  /** How much less you spend each year after SPENDING_DECLINE_AGE, in percent. */
  spendingDeclinePercent: z.number().min(0).max(5).nullable(),
  /** Yearly benefit at full retirement age (the statement's figure); empty estimates it from income. */
  socialSecurityAnnual: z.number().nonnegative().nullable(),
  /** When you claim; the benefit shrinks before full retirement age and grows after, up to 70. */
  socialSecurityAge: z.number().int().min(62).max(70).nullable(),
  /** Partner's yearly Social Security benefit at their full retirement age; empty estimates from their income. */
  partnerSocialSecurityAnnual: z.number().nonnegative().nullable(),
  /** When partner claims Social Security (62–70). */
  partnerSocialSecurityAge: z.number().int().min(62).max(70).nullable(),
  pensionAnnual: z.number().nonnegative().nullable(),
  /** Partner's yearly pension once retired. */
  partnerPensionAnnual: z.number().nonnegative().nullable(),
  /** Savings outside investment accounts that you'll put toward retirement, e.g. earmarked cash. */
  otherSavings: z.number().nonnegative().nullable(),
  /** Yearly rise in property values after inflation, in percent. */
  propertyAppreciation: z.number().min(-5).max(10).nullable(),
  /** Agent fees and closing costs on a sale, as a percent of the price. */
  sellingCostPercent: z.number().min(0).max(20).nullable(),
  /** Investment accounts you've left out (e.g. saving for a house). */
  excludedAccountIds: z.array(z.string().uuid()),
  properties: z.array(PropertySale),
  spendingChanges: z.array(SpendingChange),
  /** 'simple' uses a single savings pool; 'detailed' tracks pre-tax, Roth & taxable buckets with taxes & RMDs. */
  planningMode: PlanningMode.default('simple'),
  /** Detailed mode: which tax bucket to draw from first in retirement. */
  withdrawalOrder: WithdrawalOrder.default('taxable_first'),
  /** Detailed mode: optional federal bracket ceiling (%) to fill with Roth conversions each year. */
  rothConversionBracket: RothConversionBracket.nullable().default(null),
  /** Detailed mode: how ongoing contributions split across pre-tax, Roth, and taxable (%). Null uses account mix. */
  contributionSplit: ContributionSplit.nullable().default(null),
  /** Detailed mode: automatically add IRS age-50 and 60–63 catch-up contributions while working. */
  includeCatchUps: z.boolean().default(false),
  /** Detailed mode: optional two-letter US state override for retirement taxes (null uses Profile state). */
  retirementState: z.string().trim().length(2).nullable().default(null),
  /** Detailed mode: override for taxable brokerage cost basis (% of value); null uses synced holdings basis. */
  taxableBasisPercent: z.number().min(0).max(100).nullable().default(null),
  /** Detailed mode: past Roth contributions accessible tax- and penalty-free before age 59½. */
  rothContributionBasis: z.number().nonnegative().nullable().default(null),
  /** Detailed mode: early pre-tax withdrawals before age 60 avoid the 10% penalty (e.g. Rule of 55, 72(t)). */
  penaltyFreeEarlyAccess: z.boolean().default(false),
});
export type RetirementPlan = z.infer<typeof RetirementPlan>;

export const EMPTY_RETIREMENT_PLAN: RetirementPlan = {
  retirementAge: null,
  lifeExpectancy: null,
  annualContribution: null,
  partnerRetirementAge: null,
  partnerLifeExpectancy: null,
  partnerAnnualContribution: null,
  expectedReturn: null,
  annualSpending: null,
  spendingDeclinePercent: null,
  socialSecurityAnnual: null,
  socialSecurityAge: null,
  partnerSocialSecurityAnnual: null,
  partnerSocialSecurityAge: null,
  pensionAnnual: null,
  partnerPensionAnnual: null,
  otherSavings: null,
  propertyAppreciation: null,
  sellingCostPercent: null,
  excludedAccountIds: [],
  properties: [],
  spendingChanges: [],
  planningMode: 'simple',
  withdrawalOrder: 'taxable_first',
  rothConversionBracket: null,
  contributionSplit: null,
  includeCatchUps: false,
  retirementState: null,
  taxableBasisPercent: null,
  rothContributionBasis: null,
  penaltyFreeEarlyAccess: false,
};

export const RETIREMENT_DEFAULTS = {
  retirementAge: 65,
  lifeExpectancy: 95,
  expectedReturn: 5,
  socialSecurityAge: 67,
  /** Roughly the long-run rise in US home prices above inflation. */
  propertyAppreciation: 1,
  sellingCostPercent: 6,
  /** Households 75 and older spend about a fifth less than those 65–74 (BLS Consumer Expenditure Survey). */
  spendingDeclinePercent: 1,
} as const;

/** The age spending starts to slow. */
export const SPENDING_DECLINE_AGE = 75;

export const RetirementAccount = z.object({
  id: z.string().uuid(),
  name: z.string(),
  officialName: z.string().nullable().default(null),
  institutionName: z.string().nullable(),
  mask: z.string().nullable().default(null),
  subtype: z.string().nullable(),
  plaidSubtype: z.string().nullable().default(null),
  subtypeOverride: z.string().nullable().default(null),
  taxTreatment: TaxTreatment,
  /** Your share of the balance. */
  value: z.number(),
  included: z.boolean(),
  /** Education and custodial accounts are always left out; others only when you exclude them. */
  excludedReason: z.enum(['education', 'user']).nullable(),
});
export type RetirementAccount = z.infer<typeof RetirementAccount>;

export const RetirementProperty = z.object({
  id: z.string().uuid(),
  name: z.string(),
  address: z.string().nullable(),
  /** Your share of today's value. */
  value: z.number(),
});
export type RetirementProperty = z.infer<typeof RetirementProperty>;

export const RetirementMortgage = z.object({
  id: z.string().uuid(),
  name: z.string(),
  officialName: z.string().nullable().default(null),
  institutionName: z.string().nullable(),
  mask: z.string().nullable().default(null),
  /** Your share of what's owed. */
  balance: z.number(),
  interestRatePct: z.number().nullable(),
  /** Your share of the monthly payment; P&I when escrow is tracked separately, else may include escrow. */
  monthlyPayment: z.number().nullable(),
  /** Manual home asset this mortgage is linked to, if any. */
  linkedManualAssetId: z.string().uuid().nullable().default(null),
});
export type RetirementMortgage = z.infer<typeof RetirementMortgage>;

/** A named version of the plan. One is active: the one Ask Meld and the rest of Meld use. */
export const RetirementScenario = z.object({
  id: z.string().uuid(),
  name: z.string(),
  active: z.boolean(),
});
export type RetirementScenario = z.infer<typeof RetirementScenario>;

export const ScenarioName = z.string().trim().min(1).max(60);

export const CreateScenario = z.object({
  name: ScenarioName,
  /** A scenario whose plan to copy; empty starts from scratch. */
  copyFrom: z.string().uuid().nullable().default(null),
});
export type CreateScenario = z.infer<typeof CreateScenario>;

export const UpdateScenario = z.object({
  name: ScenarioName.optional(),
  /** Only true: making another scenario active is how this one stops being. */
  active: z.literal(true).optional(),
});
export type UpdateScenario = z.infer<typeof UpdateScenario>;

export const RetirementSummary = z.object({
  /** The scenario `plan` belongs to. */
  scenario: RetirementScenario,
  /** Every scenario with its plan, oldest first, for comparing. */
  scenarios: z.array(RetirementScenario.extend({ plan: RetirementPlan })),
  plan: RetirementPlan,
  /** What Meld fills in when a field is left empty; null when it can't tell. */
  defaults: z.object({
    /** From the profile's birth year. */
    currentAge: z.number().nullable(),
    birthYear: z.number().nullable(),
    /** Married, from the filing status: enables spousal Social Security rules. */
    married: z.boolean(),
    /** Spending over the last 12 months of cash flow. */
    annualSpending: z.number().nullable(),
    /** Household gross income from the profile (yours + partner's). */
    annualIncome: z.number().nullable(),
    /** Your own gross income from the profile. */
    yourIncome: z.number().nullable(),
    /** Tax filing status from the profile, for estimating after-tax bridge income. */
    filingStatus: FilingStatus.nullable(),
    /** Two-letter US state code from the profile, for estimating after-tax bridge income. */
    state: z.string().nullable(),
    /** Partner details from the profile, when present. */
    partner: z
      .object({
        name: z.string().nullable(),
        currentAge: z.number().nullable(),
        birthYear: z.number().nullable(),
        annualIncome: z.number().nullable(),
      })
      .nullable(),
    /** From the profile, for spending changes that follow a child's age. */
    children: z.array(Child),
    /** Weighted cost-basis percentage inferred from synced taxable investment holdings (0–100); null if unknown. */
    taxableBasisPercent: z.number().nullable().default(null),
  }),
  /** Visible investment accounts, largest first. */
  accounts: z.array(RetirementAccount),
  /** Homes entered on the Accounts tab, largest first. */
  properties: z.array(RetirementProperty),
  /** Visible mortgage accounts, to pair with a property. */
  mortgages: z.array(RetirementMortgage),
});
export type RetirementSummary = z.infer<typeof RetirementSummary>;

const EDUCATION = new Set(['529', 'education savings account', 'coverdell', 'coverdell esa', 'resp', 'ugma', 'utma']);

/** College savings and custodial accounts belong to (or are earmarked for) someone else. */
export function isEducationAccount(subtype: string | null): boolean {
  return !!subtype && EDUCATION.has(subtype.toLowerCase());
}

/** A property sale as the projection sees it. */
export type SaleEvent = {
  name: string;
  age: number;
  /** Your share of the price after appreciation and selling costs, less the mortgage left. */
  proceeds: number;
  /** Net rent each year until the sale. */
  netRentAnnual: number;
};

/** Resolved partner parameters mapped onto both their own ages and your timeline ages. */
export type ResolvedPartner = {
  name: string;
  currentAge: number;
  birthYear: number;
  /** Partner's retirement age (in partner's ages). */
  retirementAge: number;
  /** Partner's retirement age expressed in your ages. */
  retirementAgeInYours: number;
  /** Partner's plan-to age (in partner's ages). */
  lifeExpectancy: number;
  /** Partner's yearly retirement savings while working. */
  annualContribution: number;
  /** Partner's estimated after-tax annual pay if still working during bridge years. */
  bridgeIncomeAnnual: number;
  /** Partner's yearly Social Security benefit as received from their claiming age. */
  socialSecurityAnnual: number;
  /** Partner's Social Security claiming age (in partner's ages). */
  socialSecurityAge: number;
  /** Partner's Social Security claiming age expressed in your ages. */
  socialSecurityAgeInYours: number;
  /** Partner's yearly pension once retired. */
  pensionAnnual: number;
};

export type RetirementPhase = 'working' | 'bridge' | 'retired';

/** Everything the projection needs, with defaults filled in. */
export type RetirementInputs = {
  currentAge: number;
  retirementAge: number;
  /** Effective joint plan-to age in your ages (extended when a younger partner plans further out). */
  lifeExpectancy: number;
  /** Your own plan-to age (same as `lifeExpectancy` unless a younger partner extends the horizon). */
  yourLifeExpectancy?: number;
  startingBalance: number;
  annualContribution: number;
  /** Your estimated after-tax annual pay if still working while your partner is retired. */
  bridgeIncomeAnnual?: number;
  /** Percent, after inflation. */
  expectedReturn: number;
  /** Today's; see spendingAt. */
  annualSpending: number;
  /** Life events of every kind, in your ages: events that follow a child or partner are converted. */
  spendingChanges: SpendingChange[];
  /** Percent a year after SPENDING_DECLINE_AGE. */
  spendingDeclinePercent: number;
  /** Yearly, as received from the claiming age. */
  socialSecurityAnnual: number;
  socialSecurityAge: number;
  pensionAnnual: number;
  sales: SaleEvent[];
  /** Partner inputs when a partner with a birth year is configured; null/undefined otherwise. */
  partner?: ResolvedPartner | null;
  /** Present in Detailed mode: enables 3-bucket tax-aware withdrawals, RMDs, and Roth conversions. */
  detailed?: DetailedRetirementConfig | null;
};

/** Your age when the first spouse/person retires (when withdrawals or bridge cash flows begin). */
export function firstRetireAge(i: Pick<RetirementInputs, 'retirementAge' | 'partner'>): number {
  return i.partner ? Math.min(i.retirementAge, i.partner.retirementAgeInYours) : i.retirementAge;
}

/** Your age when both partners (or just you) are retired. */
export function fullRetireAge(i: Pick<RetirementInputs, 'retirementAge' | 'partner'>): number {
  return i.partner ? Math.max(i.retirementAge, i.partner.retirementAgeInYours) : i.retirementAge;
}

/** Household retirement phase at your `age`. */
export function yearPhase(i: Pick<RetirementInputs, 'retirementAge' | 'partner'>, age: number): RetirementPhase {
  const youWorking = age < i.retirementAge;
  if (!i.partner) return youWorking ? 'working' : 'retired';
  const partnerWorking = age < i.partner.retirementAgeInYours;
  if (youWorking && partnerWorking) return 'working';
  if (!youWorking && !partnerWorking) return 'retired';
  return 'bridge';
}

/** Social Security at full retirement age, yearly: from the plan, else estimated from income. */
export function socialSecurityAtFullAge(
  plan: Pick<RetirementPlan, 'socialSecurityAnnual'>,
  defaults: Pick<RetirementSummary['defaults'], 'annualIncome' | 'married'>,
  retirementAge: number,
): { annual: number; estimated: boolean } {
  if (plan.socialSecurityAnnual !== null) return { annual: plan.socialSecurityAnnual, estimated: false };
  if (!defaults.annualIncome) return { annual: 0, estimated: false };
  return { annual: 12 * estimateSocialSecurityMonthly(defaults.annualIncome, retirementAge, defaults.married), estimated: true };
}

export type MissingInput = 'birth year' | 'retirement spending';

/** `inputs` is null exactly when something in `missing` can't be defaulted. */
export type ResolvedPlan = { inputs: RetirementInputs | null; missing: MissingInput[] };

type SummaryParts = {
  defaults: Omit<RetirementSummary['defaults'], 'yourIncome' | 'filingStatus' | 'state' | 'partner' | 'taxableBasisPercent'> &
    Partial<Pick<RetirementSummary['defaults'], 'yourIncome' | 'filingStatus' | 'state' | 'partner' | 'taxableBasisPercent'>>;
  accounts: RetirementAccount[];
  properties: RetirementProperty[];
  mortgages: RetirementMortgage[];
};

/** The summary's accounts as another scenario's plan counts them. */
export function withPlan<T extends Pick<RetirementSummary, 'accounts'>>(summary: T, plan: Pick<RetirementPlan, 'excludedAccountIds'>): T {
  const excluded = new Set(plan.excludedAccountIds);
  return {
    ...summary,
    accounts: summary.accounts.map((a) => {
      if (a.excludedReason === 'education') return a;
      const out = excluded.has(a.id);
      return { ...a, included: !out, excludedReason: out ? 'user' : null };
    }),
  };
}

/** Counted balance: included accounts plus other savings. */
export function retirementBalance(summary: Pick<RetirementSummary, 'accounts'>, plan: Pick<RetirementPlan, 'otherSavings'>) {
  return summary.accounts.filter((a) => a.included).reduce((sum, a) => sum + a.value, 0) + (plan.otherSavings ?? 0);
}

/** Breakdown of a future property sale in today's dollars. */
export type SaleBreakdown = {
  futurePrice: number;
  sellingCosts: number;
  mortgageLeft: number;
  proceeds: number;
};

/**
 * Breakdown and net proceeds of selling a property `years` from now. The price is in today's
 * dollars; the mortgage left is in future dollars, which overstates it a little and keeps the estimate conservative.
 */
export function saleBreakdown(
  property: Pick<RetirementProperty, 'value'>,
  mortgage: Pick<RetirementMortgage, 'balance' | 'interestRatePct' | 'monthlyPayment'> | null,
  years: number,
  appreciationPct: number,
  sellingCostPct: number,
): SaleBreakdown {
  const price = property.value * (1 + appreciationPct / 100) ** years;
  const owed = mortgage ? remainingLoanBalance(mortgage.balance, mortgage.interestRatePct, mortgage.monthlyPayment, years * 12) : 0;
  return {
    futurePrice: Math.round(price),
    sellingCosts: Math.round(price * (sellingCostPct / 100)),
    mortgageLeft: Math.round(owed),
    proceeds: Math.round(price * (1 - sellingCostPct / 100) - owed),
  };
}

/**
 * Net proceeds of selling a property `years` from now. The price is in today's dollars; the mortgage
 * left is in future dollars, which overstates it a little and keeps the estimate conservative.
 */
export function saleProceeds(
  property: Pick<RetirementProperty, 'value'>,
  mortgage: Pick<RetirementMortgage, 'balance' | 'interestRatePct' | 'monthlyPayment'> | null,
  years: number,
  appreciationPct: number,
  sellingCostPct: number,
): number {
  return saleBreakdown(property, mortgage, years, appreciationPct, sellingCostPct).proceeds;
}

/** Resolves solo or couple Social Security figures given plan overrides, profile defaults, and retirement/claim ages. */
export function resolvePlanSocialSecurity(
  plan: Pick<RetirementPlan, 'socialSecurityAnnual'> &
    Partial<Pick<RetirementPlan, 'partnerSocialSecurityAnnual' | 'partnerRetirementAge' | 'partnerSocialSecurityAge'>>,
  defaults: Pick<RetirementSummary['defaults'], 'annualIncome' | 'married'> & { birthYear: number } & Partial<
      Pick<RetirementSummary['defaults'], 'yourIncome' | 'partner'>
    >,
  yourRetireAge: number,
  yourClaimAge: number,
) {
  const partner = defaults.partner ?? null;
  const yourFullRetirementAge = formatFullRetirementAge(defaults.birthYear);
  if (partner && partner.birthYear !== null && partner.currentAge !== null) {
    const partnerRetireAge = plan.partnerRetirementAge ?? Math.max(RETIREMENT_DEFAULTS.retirementAge, partner.currentAge);
    const partnerClaimAge = plan.partnerSocialSecurityAge ?? RETIREMENT_DEFAULTS.socialSecurityAge;
    const couple = resolveCoupleSocialSecurity({
      married: defaults.married,
      yourBirthYear: defaults.birthYear,
      yourIncome: 'yourIncome' in defaults ? (defaults.yourIncome ?? null) : defaults.annualIncome,
      yourRetireAge,
      yourOverrideAnnual: plan.socialSecurityAnnual,
      yourClaimAge,
      partnerBirthYear: partner.birthYear,
      partnerIncome: partner.annualIncome,
      partnerRetireAge,
      partnerOverrideAnnual: plan.partnerSocialSecurityAnnual ?? null,
      partnerClaimAge,
    });
    return {
      couple,
      partnerRetireAge,
      partnerClaimAge,
      yourAnnual: couple.yours.claimedAnnual,
      partnerAnnual: couple.partner.claimedAnnual,
      yourFullRetirementAge,
      partnerFullRetirementAge: formatFullRetirementAge(partner.birthYear),
      full: null,
    };
  }
  const full = socialSecurityAtFullAge(plan, defaults, yourRetireAge);
  return {
    couple: null,
    partnerRetireAge: null,
    partnerClaimAge: null,
    yourAnnual: Math.round(full.annual * claimingFactor(defaults.birthYear, yourClaimAge)),
    partnerAnnual: 0,
    yourFullRetirementAge,
    partnerFullRetirementAge: null,
    full,
  };
}

/** Convenience wrapper around `buildRetirementNudges` for plan + summary inputs. */
export function buildPlanNudges(
  plan: Pick<
    RetirementPlan,
    | 'planningMode'
    | 'retirementState'
    | 'otherSavings'
    | 'withdrawalOrder'
    | 'rothConversionBracket'
    | 'penaltyFreeEarlyAccess'
    | 'rothContributionBasis'
  >,
  defaults: Pick<RetirementSummary['defaults'], 'birthYear' | 'filingStatus' | 'state'>,
  accounts: RetirementSummary['accounts'],
  inputs: RetirementInputs,
  projectedAtRetirement: number,
): RetirementNudge[] {
  if (defaults.birthYear === null) return [];
  return buildRetirementNudges({
    planningMode: plan.planningMode,
    currentAge: inputs.currentAge,
    birthYear: defaults.birthYear,
    retirementAge: inputs.retirementAge,
    firstRetireAge: firstRetireAge(inputs),
    filingStatus: defaults.filingStatus,
    state: defaults.state,
    retirementState: plan.retirementState,
    accounts,
    otherSavings: plan.otherSavings ?? 0,
    projectedAtRetirement,
    withdrawalOrder: plan.withdrawalOrder,
    rothConversionBracket: plan.rothConversionBracket,
    penaltyFreeEarlyAccess: plan.penaltyFreeEarlyAccess,
    rothContributionBasis: plan.rothContributionBasis,
  });
}

/** Fills empty fields from defaults; null inputs when age or spending can't be known. */
export function resolvePlan(plan: RetirementPlan, summary: SummaryParts): ResolvedPlan {
  const d = summary.defaults;
  const { currentAge, birthYear } = d;
  const annualSpending = plan.annualSpending ?? d.annualSpending;
  const missing: MissingInput[] = [
    ...(currentAge === null || birthYear === null ? (['birth year'] as const) : []),
    ...(annualSpending === null ? (['retirement spending'] as const) : []),
  ];
  if (currentAge === null || birthYear === null || annualSpending === null) return { inputs: null, missing };
  const retirementAge = plan.retirementAge ?? Math.max(RETIREMENT_DEFAULTS.retirementAge, currentAge);
  const appreciation = plan.propertyAppreciation ?? RETIREMENT_DEFAULTS.propertyAppreciation;
  const sellingCost = plan.sellingCostPercent ?? RETIREMENT_DEFAULTS.sellingCostPercent;
  const socialSecurityAge = plan.socialSecurityAge ?? RETIREMENT_DEFAULTS.socialSecurityAge;
  const yourEnd = Math.max(plan.lifeExpectancy ?? RETIREMENT_DEFAULTS.lifeExpectancy, retirementAge + 1, currentAge + 1);
  const yourIncome = 'yourIncome' in d ? (d.yourIncome ?? null) : d.annualIncome;
  const partnerInput = d.partner ?? null;
  const filingStatus = d.filingStatus ?? (d.married ? 'married_joint' : 'single');
  const state = d.state ?? null;

  const sales = plan.properties.flatMap((p): SaleEvent[] => {
    // A property or mortgage removed since the plan was saved drops out.
    const property = summary.properties.find((x) => x.id === p.assetId);
    if (!property) return [];
    const mortgage = summary.mortgages.find((m) => m.id === p.mortgageAccountId) ?? null;
    const age = Math.max(p.sellAge, currentAge);
    return [
      {
        name: property.name,
        age,
        proceeds: saleProceeds(property, mortgage, age - currentAge, appreciation, sellingCost),
        netRentAnnual: p.netRentAnnual ?? 0,
      },
    ];
  });

  const ssResolved = resolvePlanSocialSecurity(plan, { ...d, birthYear }, retirementAge, socialSecurityAge);
  const socialSecurityAnnual = ssResolved.yourAnnual;
  const hasPartner = !!(partnerInput && partnerInput.birthYear !== null && partnerInput.currentAge !== null);
  let resolvedPartner: ResolvedPartner | null = null;
  let lifeExpectancy = yourEnd;

  if (hasPartner && partnerInput && partnerInput.birthYear !== null && partnerInput.currentAge !== null) {
    const ageShift = partnerInput.birthYear - birthYear;
    const partnerRetirementAge = ssResolved.partnerRetireAge!;
    const partnerRetirementAgeInYours = partnerRetirementAge + ageShift;
    const partnerEndOwn = Math.max(
      plan.partnerLifeExpectancy ?? RETIREMENT_DEFAULTS.lifeExpectancy,
      partnerRetirementAge + 1,
      partnerInput.currentAge + 1,
    );
    lifeExpectancy = Math.max(yourEnd, partnerEndOwn + ageShift);
    resolvedPartner = {
      name: partnerName(partnerInput),
      currentAge: partnerInput.currentAge,
      birthYear: partnerInput.birthYear,
      retirementAge: partnerRetirementAge,
      retirementAgeInYours: partnerRetirementAgeInYours,
      lifeExpectancy: partnerEndOwn,
      annualContribution: plan.partnerAnnualContribution ?? 0,
      bridgeIncomeAnnual: partnerInput.annualIncome ? estimateAfterTaxIncome(partnerInput.annualIncome, filingStatus, state) : 0,
      socialSecurityAnnual: ssResolved.partnerAnnual,
      socialSecurityAge: ssResolved.partnerClaimAge!,
      socialSecurityAgeInYours: ssResolved.partnerClaimAge! + ageShift,
      pensionAnnual: plan.partnerPensionAnnual ?? 0,
    };
  }

  let detailed: DetailedRetirementConfig | null = null;
  if (plan.planningMode === 'detailed') {
    const { pretax, roth, taxableAccounts, taxable, otherCash, pretax457bBalance } = summarizeBuckets(
      summary.accounts,
      plan.otherSavings ?? 0,
    );
    const basisPct = plan.taxableBasisPercent ?? d.taxableBasisPercent ?? 50;
    // Other savings (cash) has 100% cost basis; investment taxable accounts use inferred or overridden basis %.
    const taxableBasis = taxableAccounts * (basisPct / 100) + otherCash;
    const buckets: BucketBalances = { pretax, roth, taxable };
    detailed = {
      birthYear,
      filingStatus,
      state: plan.retirementState ?? state,
      buckets,
      taxableBasis,
      pretax457bBalance,
      rothContributionBasis: Math.min(roth, plan.rothContributionBasis ?? 0),
      contributionSplit: normalizeContributionSplit(plan.contributionSplit ?? null, buckets),
      includeCatchUps: plan.includeCatchUps ?? false,
      withdrawalOrder: plan.withdrawalOrder ?? 'taxable_first',
      rothConversionBracket: plan.rothConversionBracket ?? null,
      penaltyFreeEarlyAccess: plan.penaltyFreeEarlyAccess ?? false,
    };
  }

  return {
    inputs: {
      currentAge,
      retirementAge,
      lifeExpectancy,
      yourLifeExpectancy: yourEnd,
      startingBalance: retirementBalance(summary, plan),
      annualContribution: plan.annualContribution ?? 0,
      bridgeIncomeAnnual: yourIncome ? estimateAfterTaxIncome(yourIncome, filingStatus, state) : 0,
      expectedReturn: plan.expectedReturn ?? RETIREMENT_DEFAULTS.expectedReturn,
      annualSpending,
      spendingChanges: inYourAges(plan.spendingChanges, d.children, birthYear, partnerInput),
      spendingDeclinePercent: plan.spendingDeclinePercent ?? RETIREMENT_DEFAULTS.spendingDeclinePercent,
      socialSecurityAnnual,
      socialSecurityAge,
      pensionAnnual: plan.pensionAnnual ?? 0,
      sales,
      partner: resolvedPartner,
      ...(detailed ? { detailed } : {}),
    },
    missing: [],
  };
}

/**
 * Changes that follow a child or partner, moved to your ages; those for a child or partner no
 * longer in the profile drop out.
 */
export function inYourAges(
  changes: SpendingChange[],
  children: Child[],
  birthYear: number,
  partner?: { birthYear: number | null } | null,
): SpendingChange[] {
  return changes.flatMap((c) => {
    if (c.childId === null) return [c];
    if (c.childId === PARTNER_AGE_ID) {
      if (!partner || partner.birthYear === null) return [];
      const shift = partner.birthYear - birthYear;
      return [{ ...c, childId: null, startAge: c.startAge + shift, endAge: c.endAge === null ? null : c.endAge + shift }];
    }
    const child = children.find((k) => k.id === c.childId);
    if (!child) return [];
    const shift = child.birthYear - birthYear;
    return [{ ...c, childId: null, startAge: c.startAge + shift, endAge: c.endAge === null ? null : c.endAge + shift }];
  });
}

export type RetirementProjection = {
  /** Balance at the start of each age (after any sale that year), from today's age to life expectancy. */
  points: { age: number; balance: number; buckets?: BucketBalances }[];
  /** Property sales within the plan, by age. */
  sales: { name: string; age: number; proceeds: number }[];
  /** Yearly spending in the first year of retirement. */
  spendingAtRetirement: number;
  /** Projected balance on reaching retirement age. */
  atRetirement: number;
  /** Balance needed at retirement age for the money to last to life expectancy, after later sales. */
  needed: number;
  /** needed − atRetirement; zero or less means on track. */
  gap: number;
  /** Extra monthly contribution that closes the gap; null when already retired (or no gap). */
  extraMonthly: number | null;
  /** First age the money can't cover that year's spending; null if it lasts. */
  depletionAge: number | null;
  /** Present in Detailed mode: total estimated taxes, penalties, RMDs, and Roth conversions over the plan. */
  taxSummary?: {
    lifetimeTax: number;
    lifetimeEarlyPenalty: number;
    lifetimeRmd: number;
    lifetimeRothConversions: number;
    effectiveTaxRate: number;
  };
};

/** Net rent in a year from properties not yet sold. */
function rentAt(i: RetirementInputs, age: number) {
  return i.sales.reduce((sum, s) => sum + (age < s.age ? s.netRentAnnual : 0), 0);
}

/** Proceeds from properties sold at an age. */
function salesAt(i: RetirementInputs, age: number) {
  return i.sales.reduce((sum, s) => sum + (s.age === age ? s.proceeds : 0), 0);
}

/** The yearly amounts of one kind of life event under way at an age. */
function eventsAt(i: Pick<RetirementInputs, 'spendingChanges'>, kind: Exclude<LifeEventKind, 'once'>, age: number) {
  return i.spendingChanges.reduce(
    (sum, c) =>
      sum + ((c.kind ?? 'spending') === kind && age >= c.startAge && (c.endAge === null || age < c.endAge) ? c.annualChange : 0),
    0,
  );
}

/** One-time sums at an age, in or out. */
function onceAt(i: RetirementInputs, age: number) {
  return i.spendingChanges.reduce((sum, c) => sum + (c.kind === 'once' && c.startAge === age ? c.annualChange : 0), 0);
}

/** Yearly spending at an age: today's, plus the changes under way, slowing after SPENDING_DECLINE_AGE. */
export function spendingAt(
  i: Pick<RetirementInputs, 'annualSpending' | 'spendingChanges' | 'spendingDeclinePercent'>,
  age: number,
): number {
  const changes = eventsAt(i, 'spending', age);
  const slowdown = (1 - i.spendingDeclinePercent / 100) ** Math.max(0, age - SPENDING_DECLINE_AGE);
  return Math.max(0, i.annualSpending + changes) * slowdown;
}

/** Social Security received at your `age` (yours plus partner's, each from their claiming age). */
function socialSecurityAt(i: RetirementInputs, age: number): number {
  return (
    (age >= i.socialSecurityAge ? i.socialSecurityAnnual : 0) +
    (i.partner && age >= i.partner.socialSecurityAgeInYours ? i.partner.socialSecurityAnnual : 0)
  );
}

/** Pension received at your `age` (each partner's pension starts when that partner retires). */
function pensionAt(i: RetirementInputs, age: number): number {
  return (
    (age >= i.retirementAge ? i.pensionAnnual : 0) +
    (i.partner && age >= i.partner.retirementAgeInYours ? i.partner.pensionAnnual : 0)
  );
}

/**
 * Spending the portfolio must cover once both partners are retired, after Social Security,
 * pensions, rent and income from life events. Income beyond spending goes back into savings.
 */
function withdrawalAt(i: RetirementInputs, age: number) {
  const income = pensionAt(i, age) + socialSecurityAt(i, age) + rentAt(i, age);
  return Math.max(0, spendingAt(i, age) - income) - eventsAt(i, 'income', age);
}

/** Added to savings in a working year (both working): contributions, saving changes, rent and event income. */
function savedAt(i: RetirementInputs, age: number) {
  return (
    i.annualContribution +
    (i.partner?.annualContribution ?? 0) +
    eventsAt(i, 'saving', age) +
    eventsAt(i, 'income', age) +
    rentAt(i, age)
  );
}

/**
 * Cash flow in a staggered-retirement bridge year (one partner retired, the other still working).
 * Working partner's estimated after-tax pay plus any active SS/pensions/rent covers household
 * spending; a shortfall draws from savings, while a surplus funds up to their planned contribution.
 */
function bridgeFlowAt(i: RetirementInputs, age: number): { workNet: number; saving: number; withdrawal: number } {
  const youWorking = age < i.retirementAge;
  const workNet = youWorking ? (i.bridgeIncomeAnnual ?? 0) : (i.partner?.bridgeIncomeAnnual ?? 0);
  const workContrib = youWorking ? i.annualContribution : (i.partner?.annualContribution ?? 0);
  const covered = workNet + socialSecurityAt(i, age) + pensionAt(i, age) + rentAt(i, age);
  const surplus = covered - spendingAt(i, age);
  const eventInc = eventsAt(i, 'income', age);
  const saveDelta = eventsAt(i, 'saving', age);
  if (surplus >= 0) {
    const net = Math.min(workContrib, surplus) + saveDelta + eventInc;
    return net >= 0 ? { workNet, saving: net, withdrawal: 0 } : { workNet, saving: 0, withdrawal: -net };
  }
  const need = -surplus - eventInc;
  return need <= 0 ? { workNet, saving: -need, withdrawal: 0 } : { workNet, saving: 0, withdrawal: need };
}

/** Property sales and one-time sums at the start of a year; `short` when a sum out is more than there is. */
function lumpsAt(i: RetirementInputs, age: number, balance: number): { balance: number; short: boolean } {
  const next = balance + salesAt(i, age) + onceAt(i, age);
  return { balance: Math.max(0, next), short: next < -0.005 };
}

/**
 * One year from `age` to the next, at return `r`. In working years (or surplus bridge years), the
 * balance grows, then savings go in; in drawdown years (retired, or shortfall bridge years), the
 * withdrawal comes out first and the rest grows. `short` when the balance can't cover the withdrawal.
 */
function stepYear(i: RetirementInputs, age: number, balance: number, r: number): { balance: number; short: boolean } {
  const phase = yearPhase(i, age);
  if (phase === 'working') return { balance: Math.max(0, balance * (1 + r) + savedAt(i, age)), short: false };
  if (phase === 'bridge') {
    const b = bridgeFlowAt(i, age);
    if (b.withdrawal > 0) return { balance: Math.max(0, balance - b.withdrawal) * (1 + r), short: b.withdrawal > balance + 0.005 };
    return { balance: Math.max(0, balance * (1 + r) + b.saving), short: false };
  }
  const need = withdrawalAt(i, age);
  return { balance: Math.max(0, balance - need) * (1 + r), short: need > balance + 0.005 };
}

/** Initial 3-bucket state, scaling proportionally if `startingBalance` was overridden. */
function initialDetailedState(i: RetirementInputs, cfg: DetailedRetirementConfig) {
  const baseTotal = totalBuckets(cfg.buckets);
  if (Math.abs(baseTotal - i.startingBalance) <= 0.5) return initBucketState(cfg);
  if (baseTotal > 0) return scaleBucketState(cfg, i.startingBalance / baseTotal);
  const split = cfg.contributionSplit;
  return {
    pretax: i.startingBalance * split.pretax,
    roth: i.startingBalance * split.roth,
    taxable: i.startingBalance * split.taxable,
    taxableBasis: i.startingBalance * split.taxable,
    pretax457b: 0,
    rothBasis: 0,
  };
}

/** Runs one year of the 3-bucket tax-aware engine for `i` at `age` and real return `r`. */
function stepDetailedYear(
  i: RetirementInputs,
  age: number,
  state: ReturnType<typeof initBucketState>,
  cfg: DetailedRetirementConfig,
  taxCtx: RetirementTaxContext,
  r: number,
) {
  const phase = yearPhase(i, age);
  const youWorking = age < i.retirementAge;
  const partnerAge = i.partner ? i.partner.currentAge + (age - i.currentAge) : null;
  const partnerWorking = !!(i.partner && age < i.partner.retirementAgeInYours);
  const workingNetIncome =
    phase === 'bridge' ? (youWorking ? (i.bridgeIncomeAnnual ?? 0) : (i.partner?.bridgeIncomeAnnual ?? 0)) : 0;
  const plannedSaving =
    phase === 'working'
      ? savedAt(i, age)
      : phase === 'bridge'
        ? (youWorking ? i.annualContribution : (i.partner?.annualContribution ?? 0)) + eventsAt(i, 'saving', age)
        : 0;
  return stepBucketYear(state, cfg, taxCtx, {
    age,
    phase,
    r,
    spending: phase === 'working' ? 0 : spendingAt(i, age),
    workingNetIncome,
    plannedSaving,
    socialSecurity: socialSecurityAt(i, age),
    pension: pensionAt(i, age),
    rent: rentAt(i, age),
    eventIncome: eventsAt(i, 'income', age),
    youWorking,
    partnerAge,
    partnerWorking,
  });
}

function runDetailedForwardPass(i: RetirementInputs, cfg: DetailedRetirementConfig) {
  const r = i.expectedReturn / 100;
  const firstRetire = firstRetireAge(i);
  const start = Math.max(firstRetire, i.currentAge);
  const taxCtx = buildRetirementTaxContext(cfg.filingStatus, cfg.state, cfg.rothConversionBracket);
  const state = initialDetailedState(i, cfg);

  const points: RetirementProjection['points'] = [];
  let atRetirement = totalBuckets(state);
  let atStartSnapshot = { ...state };
  let depletionAge: number | null = null;
  let lifetimeTax = 0;
  let lifetimeEarlyPenalty = 0;
  let lifetimeRmd = 0;
  let lifetimeRothConversions = 0;
  let lifetimeOutflow = 0;

  for (let age = i.currentAge; age <= i.lifeExpectancy; age++) {
    const lump = salesAt(i, age) + onceAt(i, age);
    if (applyBucketLump(state, lump) && depletionAge === null) depletionAge = age;
    const total = totalBuckets(state);
    points.push({
      age,
      balance: Math.round(total),
      buckets: { pretax: Math.round(state.pretax), roth: Math.round(state.roth), taxable: Math.round(state.taxable) },
    });
    if (age === start) {
      atRetirement = total;
      atStartSnapshot = { ...state };
    }
    if (age === i.lifeExpectancy) break;
    const step = stepDetailedYear(i, age, state, cfg, taxCtx, r);
    if (step.short && depletionAge === null) depletionAge = age;
    lifetimeTax += step.estimatedTax;
    lifetimeEarlyPenalty += step.earlyPenalty;
    lifetimeRmd += step.rmd;
    lifetimeRothConversions += step.rothConversion;
    if (yearPhase(i, age) !== 'working') {
      lifetimeOutflow += spendingAt(i, age) + step.estimatedTax;
    }
  }

  return {
    r,
    start,
    taxCtx,
    points,
    atRetirement,
    atStartSnapshot,
    depletionAge,
    lifetimeTax,
    lifetimeEarlyPenalty,
    lifetimeRmd,
    lifetimeRothConversions,
    lifetimeOutflow,
    endingBalance: points.at(-1)?.balance ?? 0,
  };
}

function findMinInt(lo: number, hi: number, pred: (n: number) => boolean): number {
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (pred(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function findMaxInt(lo: number, hi: number, pred: (n: number) => boolean): number {
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (pred(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function minMonthlyLever(initHi: number, pred: (m: number) => boolean): number | null {
  let hi = initHi;
  while (hi < MAX_LEVER_MONTHLY && !pred(hi)) hi = Math.min(MAX_LEVER_MONTHLY, hi * 2);
  return pred(hi) ? findMinInt(1, hi, pred) : null;
}

function projectedSales(i: RetirementInputs) {
  return i.sales
    .filter((s) => s.age < i.lifeExpectancy)
    .map(({ name, age, proceeds }) => ({ name, age, proceeds }))
    .sort((a, b) => a.age - b.age);
}

function summarizeTaxPass(pass: {
  lifetimeTax: number;
  lifetimeEarlyPenalty: number;
  lifetimeRmd: number;
  lifetimeRothConversions: number;
  lifetimeOutflow: number;
}) {
  return {
    lifetimeTax: Math.round(pass.lifetimeTax),
    lifetimeEarlyPenalty: Math.round(pass.lifetimeEarlyPenalty),
    lifetimeRmd: Math.round(pass.lifetimeRmd),
    lifetimeRothConversions: Math.round(pass.lifetimeRothConversions),
    effectiveTaxRate: pass.lifetimeOutflow > 0 ? Math.round((pass.lifetimeTax / pass.lifetimeOutflow) * 1000) / 1000 : 0,
  };
}

function retirementBucketShares(
  atStartSnapshot: ReturnType<typeof initBucketState>,
  cfg: DetailedRetirementConfig,
) {
  const snapTotal = totalBuckets(atStartSnapshot);
  return {
    sharePretax: snapTotal > 0 ? atStartSnapshot.pretax / snapTotal : cfg.contributionSplit.pretax,
    shareRoth: snapTotal > 0 ? atStartSnapshot.roth / snapTotal : cfg.contributionSplit.roth,
    shareTaxable: snapTotal > 0 ? atStartSnapshot.taxable / snapTotal : cfg.contributionSplit.taxable,
    taxableBasisRatio: atStartSnapshot.taxable > 0 ? atStartSnapshot.taxableBasis / atStartSnapshot.taxable : 0.5,
    share457b: atStartSnapshot.pretax > 0 ? atStartSnapshot.pretax457b / atStartSnapshot.pretax : 0,
    shareRothBasis: atStartSnapshot.roth > 0 ? atStartSnapshot.rothBasis / atStartSnapshot.roth : 0,
  };
}

function scaleRetirementStartState(
  totalAtStart: number,
  shares: ReturnType<typeof retirementBucketShares>,
): ReturnType<typeof initBucketState> {
  return {
    pretax: totalAtStart * shares.sharePretax,
    roth: totalAtStart * shares.shareRoth,
    taxable: totalAtStart * shares.shareTaxable,
    taxableBasis: totalAtStart * shares.shareTaxable * shares.taxableBasisRatio,
    pretax457b: totalAtStart * shares.sharePretax * shares.share457b,
    rothBasis: totalAtStart * shares.shareRoth * shares.shareRothBasis,
  };
}

function projectRetirementDetailedWithPass(i: RetirementInputs, cfg: DetailedRetirementConfig) {
  const pass = runDetailedForwardPass(i, cfg);
  const { r, start, taxCtx, points, atRetirement, atStartSnapshot, depletionAge } = pass;
  const firstRetire = firstRetireAge(i);

  // Solve minimum balance needed at `start` preserving the bucket composition at `start`.
  const shares = retirementBucketShares(atStartSnapshot, cfg);

  const survivesFromStart = (totalAtStart: number): boolean => {
    const s = scaleRetirementStartState(totalAtStart, shares);
    for (let age = start; age < i.lifeExpectancy; age++) {
      if (age > start) {
        const lump = salesAt(i, age) + onceAt(i, age);
        if (applyBucketLump(s, lump)) return false;
      }
      if (stepDetailedYear(i, age, s, cfg, taxCtx, r).short) return false;
    }
    return true;
  };

  let neededDollars = 0;
  if (!survivesFromStart(0)) {
    let lo = 0;
    let hi = Math.max(100_000, atRetirement * 2, i.annualSpending * 30);
    while (hi < 1e9 && !survivesFromStart(hi)) hi *= 2;
    for (let iter = 0; iter < 30 && hi - lo > 0.5; iter++) {
      const mid = (lo + hi) / 2;
      if (survivesFromStart(mid)) hi = mid;
      else lo = mid;
    }
    neededDollars = Math.ceil(hi);
  }

  const atRetirementDollars = Math.round(atRetirement);
  const gap = neededDollars - atRetirementDollars;
  const years = firstRetire - i.currentAge;
  let extraMonthly: number | null = null;
  if (gap > 0 && years > 0) {
    const survivesWithExtra = (m: number): boolean => {
      const cand: RetirementInputs = { ...i, annualContribution: i.annualContribution + m * 12 };
      const s = initialDetailedState(cand, cfg);
      for (let age = cand.currentAge; age < cand.lifeExpectancy; age++) {
        if (applyBucketLump(s, salesAt(cand, age) + onceAt(cand, age))) return false;
        if (stepDetailedYear(cand, age, s, cfg, taxCtx, r).short) return false;
      }
      return true;
    };
    extraMonthly = minMonthlyLever(Math.max(100, Math.ceil(gap / Math.max(1, years) / 12)), survivesWithExtra);
  }

  return {
    pass,
    projection: {
      points,
      sales: projectedSales(i),
      spendingAtRetirement: Math.round(spendingAt(i, start)),
      atRetirement: atRetirementDollars,
      needed: neededDollars,
      gap,
      extraMonthly,
      depletionAge,
      taxSummary: summarizeTaxPass(pass),
    } satisfies RetirementProjection,
  };
}

function projectRetirementDetailed(i: RetirementInputs, cfg: DetailedRetirementConfig): RetirementProjection {
  return projectRetirementDetailedWithPass(i, cfg).projection;
}

export const WITHDRAWAL_ORDERS: readonly WithdrawalOrder[] = ['taxable_first', 'bracket_fill', 'pretax_first', 'pro_rata'];
export const ROTH_CONVERSION_BRACKETS: readonly (RothConversionBracket | null)[] = [null, 12, 22, 24];

export type StrategyRankReason = 'lasts_longest' | 'avoids_penalty' | 'lowest_tax';

export type DetailedStrategyOutcome = {
  withdrawalOrder: WithdrawalOrder;
  rothConversionBracket: RothConversionBracket | null;
  depletionAge: number | null;
  lifetimeTax: number;
  lifetimeEarlyPenalty: number;
  lifetimeRmd: number;
  lifetimeRothConversions: number;
  endingBalance: number;
  effectiveTaxRate: number;
};

export type DetailedStrategyComparison = {
  current: DetailedStrategyOutcome;
  byOrder: DetailedStrategyOutcome[];
  bestOrder: { order: WithdrawalOrder; reason: StrategyRankReason } | null;
  byConversion: DetailedStrategyOutcome[];
  bestConversion: { bracket: RothConversionBracket | null; reason: StrategyRankReason } | null;
  bestOverall: { outcome: DetailedStrategyOutcome; reason: StrategyRankReason } | null;
};

const TAX_TIE_TOLERANCE = 1_000;
const ORDER_PREFERENCE: Record<WithdrawalOrder, number> = {
  bracket_fill: 0,
  taxable_first: 1,
  pretax_first: 2,
  pro_rata: 3,
};

function survivalScore(o: DetailedStrategyOutcome): number {
  return o.depletionAge === null ? Infinity : o.depletionAge;
}

function evaluateDetailedOutcome(
  inputs: RetirementInputs,
  cfg: DetailedRetirementConfig,
  withdrawalOrder: WithdrawalOrder,
  rothConversionBracket: RothConversionBracket | null,
): DetailedStrategyOutcome {
  const pass = runDetailedForwardPass(inputs, { ...cfg, withdrawalOrder, rothConversionBracket });
  return {
    withdrawalOrder,
    rothConversionBracket,
    depletionAge: pass.depletionAge,
    endingBalance: pass.endingBalance,
    ...summarizeTaxPass(pass),
  };
}

function pickBestStrategy(
  candidates: DetailedStrategyOutcome[],
  prefer?: DetailedStrategyOutcome,
): { best: DetailedStrategyOutcome; reason: StrategyRankReason } | null {
  if (candidates.length === 0) return null;

  const survivals = candidates.map(survivalScore);
  const maxSurvival = Math.max(...survivals);
  const minSurvival = Math.min(...survivals);
  const survivalDiffers = minSurvival < maxSurvival;

  const bestSurvivalTier = candidates.filter((c) => survivalScore(c) === maxSurvival);
  const penaltyFreeInTier = bestSurvivalTier.filter((c) => c.lifetimeEarlyPenalty === 0);
  const hasPenaltyFree = penaltyFreeInTier.length > 0;
  const penaltyDiffersInTier = hasPenaltyFree && penaltyFreeInTier.length < bestSurvivalTier.length;

  const tier = hasPenaltyFree ? penaltyFreeInTier : bestSurvivalTier;
  const taxesInTier = tier.map((c) => c.lifetimeTax);
  const minTax = Math.min(...taxesInTier);
  const maxTax = Math.max(...taxesInTier);

  // Skip badges when every option has identical survival, penalty status, and near-identical lifetime tax.
  if (!survivalDiffers && !penaltyDiffersInTier && maxTax - minTax <= TAX_TIE_TOLERANCE) {
    return null;
  }

  const nearMinTax = tier.filter((c) => c.lifetimeTax <= minTax + TAX_TIE_TOLERANCE);
  const maxEnd = Math.max(...nearMinTax.map((c) => c.endingBalance));
  const nearBestEnd = nearMinTax.filter((c) => c.endingBalance >= maxEnd - TAX_TIE_TOLERANCE);

  const preferred =
    prefer &&
    nearBestEnd.find(
      (c) =>
        c.withdrawalOrder === prefer.withdrawalOrder &&
        c.rothConversionBracket === prefer.rothConversionBracket,
    );

  const best =
    preferred ??
    [...nearBestEnd].sort((a, b) => {
      const bracketDiff = (a.rothConversionBracket ?? 0) - (b.rothConversionBracket ?? 0);
      if (bracketDiff !== 0) return bracketDiff;
      return ORDER_PREFERENCE[a.withdrawalOrder] - ORDER_PREFERENCE[b.withdrawalOrder];
    })[0]!;

  const reason: StrategyRankReason = survivalDiffers
    ? 'lasts_longest'
    : penaltyDiffersInTier &&
        bestSurvivalTier.some((c) => c.lifetimeEarlyPenalty > 0 && c.lifetimeTax <= best.lifetimeTax + TAX_TIE_TOLERANCE)
      ? 'avoids_penalty'
      : 'lowest_tax';

  return { best, reason };
}

/**
 * Evaluates all withdrawal orders and Roth conversion bracket caps in Detailed mode so the UI can
 * surface per-option tax estimates and recommend the best strategy for the user's plan.
 */
export function compareDetailedTaxStrategies(inputs: RetirementInputs): DetailedStrategyComparison | null {
  const cfg = inputs.detailed;
  if (!cfg) return null;

  const matrix = new Map<string, DetailedStrategyOutcome>();
  const keyOf = (o: WithdrawalOrder, b: RothConversionBracket | null) => `${o}:${b ?? 'off'}`;
  for (const order of WITHDRAWAL_ORDERS) {
    for (const bracket of ROTH_CONVERSION_BRACKETS) {
      matrix.set(keyOf(order, bracket), evaluateDetailedOutcome(inputs, cfg, order, bracket));
    }
  }

  const current = matrix.get(keyOf(cfg.withdrawalOrder, cfg.rothConversionBracket))!;
  const byOrder = WITHDRAWAL_ORDERS.map((o) => matrix.get(keyOf(o, cfg.rothConversionBracket))!);
  const byConversion = ROTH_CONVERSION_BRACKETS.map((b) => matrix.get(keyOf(cfg.withdrawalOrder, b))!);
  const all = [...matrix.values()];

  const bestOrderPick = pickBestStrategy(byOrder, current);
  const bestConvPick = pickBestStrategy(byConversion, current);
  const bestOverallPick = pickBestStrategy(all, current);

  return {
    current,
    byOrder,
    bestOrder: bestOrderPick ? { order: bestOrderPick.best.withdrawalOrder, reason: bestOrderPick.reason } : null,
    byConversion,
    bestConversion: bestConvPick ? { bracket: bestConvPick.best.rothConversionBracket, reason: bestConvPick.reason } : null,
    bestOverall: bestOverallPick ? { outcome: bestOverallPick.best, reason: bestOverallPick.reason } : null,
  };
}

/**
 * Year-by-year projection in today's dollars. A property sold at an age adds its proceeds at the start
 * of that year, as does a one-time sum. Before the first retirement age, a year's growth is followed
 * by contributions and rent; during bridge years, the working partner's after-tax pay covers spending
 * first; once both are retired, each year's withdrawal comes out first and the rest grows.
 */
export function projectRetirement(i: RetirementInputs): RetirementProjection {
  if (i.detailed) return projectRetirementDetailed(i, i.detailed);
  const r = i.expectedReturn / 100;
  const firstRetire = firstRetireAge(i);
  const start = Math.max(firstRetire, i.currentAge);
  const points: RetirementProjection['points'] = [];
  let balance = i.startingBalance;
  let atRetirement = i.startingBalance;
  let depletionAge: number | null = null;

  for (let age = i.currentAge; age <= i.lifeExpectancy; age++) {
    const lump = lumpsAt(i, age, balance);
    if (lump.short && depletionAge === null) depletionAge = age;
    balance = lump.balance;
    points.push({ age, balance: Math.round(balance) });
    if (age === start) atRetirement = balance;
    if (age === i.lifeExpectancy) break;
    const step = stepYear(i, age, balance, r);
    if (step.short && depletionAge === null) depletionAge = age;
    balance = step.balance;
  }

  // Present value at `start` of each post-start net draw (or end-of-year surplus saving), less later lumps.
  let needed = 0;
  for (let age = start; age < i.lifeExpectancy; age++) {
    const lumpPv = age > start ? (salesAt(i, age) + onceAt(i, age)) / (1 + r) ** (age - start) : 0;
    const phase = yearPhase(i, age);
    if (phase === 'bridge') {
      const b = bridgeFlowAt(i, age);
      const flowPv = b.withdrawal > 0 ? b.withdrawal / (1 + r) ** (age - start) : -b.saving / (1 + r) ** (age - start + 1);
      needed += flowPv - lumpPv;
    } else {
      needed += withdrawalAt(i, age) / (1 + r) ** (age - start) - lumpPv;
    }
  }

  // Whole dollars, with what's needed rounded up so saving exactly that much is enough.
  const neededDollars = Math.max(0, Math.ceil(needed - 0.005));
  const atRetirementDollars = Math.round(atRetirement);
  const gap = neededDollars - atRetirementDollars;
  const years = firstRetire - i.currentAge;
  let extraMonthly: number | null = null;
  if (gap > 0 && years > 0) {
    // Contributions at the end of each year grow to annual × ((1+r)^n − 1) / r.
    const growth = r === 0 ? years : ((1 + r) ** years - 1) / r;
    extraMonthly = Math.ceil(gap / growth / 12);
  }

  return {
    points,
    sales: projectedSales(i),
    spendingAtRetirement: Math.round(spendingAt(i, start)),
    atRetirement: atRetirementDollars,
    needed: neededDollars,
    gap,
    extraMonthly,
    depletionAge,
  };
}

export type RetirementCashFlowYear = {
  age: number;
  phase: RetirementPhase;
  partnerAge: number | null;
  retired: boolean;
  spending: number;
  workingIncome: number;
  socialSecurity: number;
  pension: number;
  rent: number;
  eventIncome: number;
  saving: number;
  withdrawal: number;
  lump: number;
  /** Present in Detailed mode: estimated federal + state taxes (including any early penalty). */
  estimatedTax?: number;
  /** Present in Detailed mode: 10% early-withdrawal penalty portion of `estimatedTax`. */
  earlyPenalty?: number;
  /** Present in Detailed mode: IRS Required Minimum Distribution from pre-tax accounts. */
  rmd?: number;
  /** Present in Detailed mode: Roth conversion moved from pre-tax to Roth. */
  rothConversion?: number;
  /** Present in Detailed mode: gross withdrawal broken down by tax bucket. */
  withdrawalsByBucket?: BucketWithdrawals;
  /** Present in Detailed mode: start-of-year balances by tax bucket. */
  buckets?: BucketBalances;
};

/** Year-by-year cash flow breakdown across working, bridge (staggered), and fully retired phases. */
export function retirementCashFlow(i: RetirementInputs): RetirementCashFlowYear[] {
  const cfg = i.detailed ?? null;
  const r = i.expectedReturn / 100;
  const taxCtx = cfg ? buildRetirementTaxContext(cfg.filingStatus, cfg.state, cfg.rothConversionBracket) : null;
  const state = cfg ? initialDetailedState(i, cfg) : null;
  const out: RetirementCashFlowYear[] = [];
  for (let age = i.currentAge; age <= i.lifeExpectancy; age++) {
    const lump = Math.round(salesAt(i, age) + onceAt(i, age));
    const phase = yearPhase(i, age);
    const retired = phase !== 'working';
    const base = {
      age,
      phase,
      partnerAge: i.partner ? i.partner.currentAge + (age - i.currentAge) : null,
      retired,
      spending: retired ? Math.round(spendingAt(i, age)) : 0,
      socialSecurity: socialSecurityAt(i, age),
      pension: retired ? pensionAt(i, age) : 0,
      rent: Math.round(rentAt(i, age)),
      eventIncome: Math.round(eventsAt(i, 'income', age)),
      lump,
    };
    if (cfg && taxCtx && state) {
      applyBucketLump(state, lump);
      const buckets: BucketBalances = {
        pretax: Math.round(state.pretax),
        roth: Math.round(state.roth),
        taxable: Math.round(state.taxable),
      };
      const step = stepDetailedYear(i, age, state, cfg, taxCtx, r);
      const workingIncome =
        phase === 'bridge'
          ? Math.round(age < i.retirementAge ? (i.bridgeIncomeAnnual ?? 0) : (i.partner?.bridgeIncomeAnnual ?? 0))
          : 0;
      out.push({
        ...base,
        workingIncome,
        saving: Math.round(step.saving),
        withdrawal: Math.round(step.withdrawal),
        estimatedTax: Math.round(step.estimatedTax),
        earlyPenalty: Math.round(step.earlyPenalty),
        rmd: Math.round(step.rmd),
        rothConversion: Math.round(step.rothConversion),
        withdrawalsByBucket: {
          pretax: Math.round(step.withdrawals.pretax),
          roth: Math.round(step.withdrawals.roth),
          taxable: Math.round(step.withdrawals.taxable),
        },
        buckets,
      });
    } else if (phase === 'working') {
      out.push({ ...base, workingIncome: 0, saving: Math.round(savedAt(i, age)), withdrawal: 0 });
    } else if (phase === 'bridge') {
      const b = bridgeFlowAt(i, age);
      out.push({
        ...base,
        workingIncome: Math.round(b.workNet),
        saving: Math.round(b.saving),
        withdrawal: Math.round(b.withdrawal),
      });
    } else {
      out.push({ ...base, workingIncome: 0, saving: 0, withdrawal: Math.round(withdrawalAt(i, age)) });
    }
  }
  return out;
}

// --- Monte Carlo -------------------------------------------------------------

export const SimulationSettings = z.object({
  trials: z.number().int().min(100).max(10_000),
  /** Standard deviation of yearly returns, in percent. */
  volatility: z.number().min(0).max(40),
  /** The same seed and inputs always give the same result. */
  seed: z.number().int().min(0).max(0xffffffff),
});
export type SimulationSettings = z.infer<typeof SimulationSettings>;

export const SIMULATION_DEFAULTS: SimulationSettings = {
  trials: 1000,
  /** Roughly a stock-heavy mix; about 6–8 for a balanced one. */
  volatility: 12,
  seed: 1,
};

export const Percentiles = z.object({
  p10: z.number(),
  p25: z.number(),
  p50: z.number(),
  p75: z.number(),
  p90: z.number(),
});
export type Percentiles = z.infer<typeof Percentiles>;

export const SimulationResult = z.object({
  /** Share of trials, 0–1, where the money covers every year's spending to life expectancy. */
  successRate: z.number(),
  /** Balance at the start of each age across trials, like RetirementProjection['points']. */
  bands: z.array(Percentiles.extend({ age: z.number() })),
  /** Balance on reaching retirement age. */
  atRetirement: Percentiles,
  /** Balance left at life expectancy. */
  endingBalance: Percentiles,
  /** Median first age the money runs short, among trials where it does; null if none do. */
  medianDepletionAge: z.number().nullable(),
});
export type SimulationResult = z.infer<typeof SimulationResult>;

/** A saved run: what it was given and what it found, as of the day it ran. */
export type SavedSimulation = {
  id: string;
  scenarioId: string;
  settings: SimulationSettings;
  inputs: RetirementInputs;
  result: SimulationResult;
  createdAt: string;
};

type TrialFailure = { age: number; during: 'lump' | 'step' };

function runMonteCarloTrial(
  i: RetirementInputs,
  endAge: number,
  cfg: DetailedRetirementConfig | null,
  taxCtx: RetirementTaxContext | null,
  returnForYear: (yearIdx: number) => number,
  opts: {
    failureMode: 'break' | 'skipStep' | 'continue';
    onBalance?: (yearIdx: number, balance: number) => void;
  },
): TrialFailure | null {
  let firstFail: TrialFailure | null = null;
  if (cfg && taxCtx) {
    const state = initialDetailedState(i, cfg);
    for (let age = i.currentAge; age <= endAge; age++) {
      const lumpShort = applyBucketLump(state, salesAt(i, age) + onceAt(i, age));
      if (lumpShort && firstFail === null) firstFail = { age, during: 'lump' };
      opts.onBalance?.(age - i.currentAge, totalBuckets(state));
      if (lumpShort && opts.failureMode === 'break') break;
      if (age === endAge) break;
      const r = returnForYear(age - i.currentAge);
      if (!(firstFail !== null && opts.failureMode === 'skipStep')) {
        if (stepDetailedYear(i, age, state, cfg, taxCtx, r).short && firstFail === null) {
          firstFail = { age, during: 'step' };
          if (opts.failureMode === 'break') break;
        }
      }
    }
  } else {
    let balance = i.startingBalance;
    for (let age = i.currentAge; age <= endAge; age++) {
      const lump = lumpsAt(i, age, balance);
      if (lump.short && firstFail === null) firstFail = { age, during: 'lump' };
      balance = lump.balance;
      opts.onBalance?.(age - i.currentAge, balance);
      if (lump.short && opts.failureMode === 'break') break;
      if (age === endAge) break;
      const r = returnForYear(age - i.currentAge);
      if (!(firstFail !== null && opts.failureMode === 'skipStep')) {
        const step = stepYear(i, age, balance, r);
        if (step.short && firstFail === null) {
          firstFail = { age, during: 'step' };
          if (opts.failureMode === 'break') break;
        }
        balance = step.balance;
      }
    }
  }
  return firstFail;
}

/** Seeded uniform numbers in [0, 1) (mulberry32). */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal numbers from uniform ones (Box–Muller). */
function normal(uniform: () => number) {
  return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

/** Linear-interpolated percentile of sorted values. */
function percentile(sorted: Float64Array, q: number) {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

function percentiles(values: Float64Array): Percentiles {
  const sorted = values.slice().sort();
  const p = (q: number) => Math.round(percentile(sorted, q));
  return { p10: p(0.1), p25: p(0.25), p50: p(0.5), p75: p(0.75), p90: p(0.9) };
}

function makeReturnDrawer(expectedReturn: number, settings: SimulationSettings): () => number {
  const m = expectedReturn / 100;
  // Lognormal with mean m and standard deviation s: ln(1+R) ~ N(μ, σ²).
  const s = settings.volatility / 100;
  const sigma = Math.sqrt(Math.log(1 + (s / (1 + m)) ** 2));
  const mu = Math.log(1 + m) - sigma ** 2 / 2;
  const z = normal(random(settings.seed));
  return sigma === 0 ? () => m : () => Math.exp(mu + sigma * z()) - 1;
}

/**
 * Runs the projection many times with a random return each year. Returns are lognormal with an average
 * of `expectedReturn` and a standard deviation of about `volatility`, so a run of bad years early in
 * retirement shows up the way it does in real markets. With no volatility it matches projectRetirement.
 */
export function simulateRetirement(i: RetirementInputs, settings: SimulationSettings): SimulationResult {
  const draw = makeReturnDrawer(i.expectedReturn, settings);

  const years = i.lifeExpectancy - i.currentAge + 1;
  const start = Math.max(firstRetireAge(i), i.currentAge);
  // balances[y][t]: balance at the start of year y in trial t.
  const balances = Array.from({ length: years }, () => new Float64Array(settings.trials));
  const depletions: number[] = [];

  const cfg = i.detailed ?? null;
  const taxCtx = cfg ? buildRetirementTaxContext(cfg.filingStatus, cfg.state, cfg.rothConversionBracket) : null;

  for (let t = 0; t < settings.trials; t++) {
    const fail = runMonteCarloTrial(i, i.lifeExpectancy, cfg, taxCtx, draw, {
      failureMode: 'continue',
      onBalance: (y, balance) => {
        balances[y]![t] = balance;
      },
    });
    if (fail) depletions.push(fail.age);
  }

  const bands = balances.map((b, y) => ({ age: i.currentAge + y, ...percentiles(b) }));
  depletions.sort((a, b) => a - b);
  return {
    successRate: 1 - depletions.length / settings.trials,
    bands,
    atRetirement: percentiles(balances[start - i.currentAge]!),
    endingBalance: percentiles(balances[years - 1]!),
    medianDepletionAge: depletions.length ? depletions[Math.floor((depletions.length - 1) / 2)]! : null,
  };
}

/**
 * The age a mortgage is paid off on its current payment, given today's age; null without terms, or
 * when the payment never pays it down.
 */
export function mortgagePayoffAge(
  mortgage: Pick<RetirementMortgage, 'balance' | 'interestRatePct' | 'monthlyPayment'>,
  currentAge: number,
): number | null {
  const { balance, interestRatePct, monthlyPayment } = mortgage;
  if (balance <= 0) return currentAge;
  if (interestRatePct === null || !monthlyPayment || monthlyPayment <= (balance * interestRatePct) / 1200) return null;
  // Whole years: the first birthday by which it's gone, capped at 50 years out.
  for (let years = 1; years <= 50; years++) {
    if (remainingLoanBalance(balance, interestRatePct, monthlyPayment, years * 12) < 1) return currentAge + years;
  }
  return null;
}

// --- Levers & cushion tips ---------------------------------------------------

export type RetirementTarget = { kind: 'base' } | { kind: 'confidence'; rate: number };

export type SocialSecurityAmounts = number | { yours: number; partner: number };

export type RetirementLeverContext = {
  /** Recomputes Social Security when retirement or claiming age changes; falls back to keeping current benefit when omitted. */
  socialSecurityFor?: (retirementAge: number, socialSecurityAge: number) => SocialSecurityAmounts;
  simulation?: SimulationSettings;
};

export type SavingLever = { annualDelta: number; monthlyDelta: number; targetAnnual: number };
export type RetirementAgeLever = { targetAge: number; yearsDelta: number };
export type SpendingLever = { annualDelta: number; monthlyDelta: number; targetAnnual: number };
export type SocialSecurityLever = { targetClaimAge: number; yearsDelta: number; annualBenefitDelta: number };
export type LongevityLever = { maxAge: number; yearsExtra: number; capped: boolean };

export type RetirementLevers = {
  target: RetirementTarget;
  targetAge: number;
  status: 'short' | 'on_target' | 'ahead';
  currentSuccessRate: number | null;
  currentGap: number;
  currentDepletionAge: number | null;
  saving: SavingLever | null;
  retirementAge: RetirementAgeLever | null;
  spending: SpendingLever | null;
  socialSecurity: SocialSecurityLever | null;
  longevity: LongevityLever | null;
};

const MAX_LEVER_MONTHLY = 1_000_000;
const MIN_AHEAD_MONTHLY = 25;

/** Resolves annual Social Security benefit for any retirement & claiming age given the plan and profile defaults. */
export function socialSecurityResolver(
  plan: Pick<RetirementPlan, 'socialSecurityAnnual'> &
    Partial<Pick<RetirementPlan, 'partnerSocialSecurityAnnual' | 'partnerRetirementAge' | 'partnerSocialSecurityAge'>>,
  defaults: Pick<RetirementSummary['defaults'], 'annualIncome' | 'married' | 'birthYear'> &
    Partial<Pick<RetirementSummary['defaults'], 'yourIncome' | 'partner'>>,
): (retirementAge: number, socialSecurityAge: number) => SocialSecurityAmounts {
  return (retirementAge, socialSecurityAge) => {
    if (defaults.birthYear === null) return 0;
    const ss = resolvePlanSocialSecurity(plan, { ...defaults, birthYear: defaults.birthYear }, retirementAge, socialSecurityAge);
    return ss.couple ? { yours: ss.yourAnnual, partner: ss.partnerAnnual } : ss.yourAnnual;
  };
}

function applySocialSecurity(c: RetirementInputs, ss: SocialSecurityAmounts): RetirementInputs {
  if (typeof ss === 'number') return { ...c, socialSecurityAnnual: ss };
  return {
    ...c,
    socialSecurityAnnual: ss.yours,
    ...(c.partner ? { partner: { ...c.partner, socialSecurityAnnual: ss.partner } } : {}),
  };
}

function totalSocialSecurity(ss: SocialSecurityAmounts): number {
  return typeof ss === 'number' ? ss : ss.yours + ss.partner;
}

function precomputeReturns(expectedReturn: number, settings: SimulationSettings, steps: number): Float64Array {
  const draw = makeReturnDrawer(expectedReturn, settings);
  const returns = new Float64Array(settings.trials * steps);
  for (let idx = 0; idx < returns.length; idx++) returns[idx] = draw();
  return returns;
}

function evaluateBaseConfidenceTrials(
  i: RetirementInputs,
  returns: Float64Array,
  trials: number,
  steps: number,
  taxCtx: RetirementTaxContext | null,
): { successRate: number; hardestOrder: Int32Array } {
  const cfg = i.detailed ?? null;
  const severity = new Float64Array(trials);
  const hardestOrder = new Int32Array(trials);
  let failed = 0;
  for (let t = 0; t < trials; t++) {
    hardestOrder[t] = t;
    const baseIdx = t * steps;
    let endBalance = 0;
    const fail = runMonteCarloTrial(i, i.currentAge + steps, cfg, taxCtx, (y) => returns[baseIdx + y]!, {
      failureMode: 'break',
      onBalance: (y, bal) => {
        if (y === steps) endBalance = bal;
      },
    });
    if (fail) {
      failed++;
      // Failed trials sort ahead of survivors, earliest depletion first.
      severity[t] = fail.age - 1e9;
    } else {
      severity[t] = endBalance;
    }
  }
  hardestOrder.sort((a, b) => severity[a]! - severity[b]!);
  return { successRate: 1 - failed / trials, hardestOrder };
}

function meetsConfidenceWithReturns(
  i: RetirementInputs,
  returns: Float64Array,
  trials: number,
  steps: number,
  requiredSurvivors: number,
  maxAllowedFailures: number,
  hardestOrder: Int32Array,
  taxCtx: RetirementTaxContext | null,
): boolean {
  const cfg = i.detailed ?? null;
  let failed = 0;
  let survived = 0;
  for (let k = 0; k < trials; k++) {
    const t = hardestOrder[k]!;
    const baseIdx = t * steps;
    if (runMonteCarloTrial(i, i.currentAge + steps, cfg, taxCtx, (y) => returns[baseIdx + y]!, { failureMode: 'break' })) {
      if (++failed > maxAllowedFailures) return false;
    } else if (++survived >= requiredSurvivors) {
      return true;
    }
  }
  return survived >= requiredSurvivors;
}

/** Early-exiting exact survival check matching `simulateRetirement(...).successRate >= targetRate`. */
function meetsConfidenceExact(
  i: RetirementInputs,
  settings: SimulationSettings,
  targetRate: number,
  taxCtx: RetirementTaxContext | null,
): boolean {
  const draw = makeReturnDrawer(i.expectedReturn, settings);
  const cfg = i.detailed ?? null;
  const requiredSurvivors = Math.ceil(targetRate * settings.trials - 1e-9);
  const maxAllowedFailures = settings.trials - requiredSurvivors;
  let failed = 0;
  let survived = 0;
  for (let t = 0; t < settings.trials; t++) {
    if (runMonteCarloTrial(i, i.lifeExpectancy, cfg, taxCtx, () => draw(), { failureMode: 'skipStep' })) {
      if (++failed > maxAllowedFailures) return false;
    } else if (++survived >= requiredSurvivors) {
      return true;
    }
  }
  return survived >= requiredSurvivors;
}

function solveShortfallSaving(
  baseInputs: RetirementInputs,
  baseProj: RetirementProjection,
  target: RetirementTarget,
  meets: (c: RetirementInputs) => boolean,
): SavingLever | null {
  const baseSaving = baseInputs.annualContribution;
  const candidate = (m: number): RetirementInputs => ({
    ...baseInputs,
    annualContribution: Math.round(baseSaving + m * 12),
  });
  let m: number | null = null;
  if (
    target.kind === 'base' &&
    baseProj.extraMonthly !== null &&
    baseProj.extraMonthly > 0 &&
    meets(candidate(baseProj.extraMonthly))
  ) {
    m = baseProj.extraMonthly;
  } else {
    m = minMonthlyLever(Math.max(100, Math.ceil((baseInputs.annualSpending || 60_000) / 12)), (x) => meets(candidate(x)));
    if (m === null) return null;
  }
  const targetAnnual = Math.round(baseSaving + m * 12);
  return { annualDelta: targetAnnual - Math.round(baseSaving), monthlyDelta: m, targetAnnual };
}

function solveShortfallSpending(baseInputs: RetirementInputs, meets: (c: RetirementInputs) => boolean): SpendingLever | null {
  const baseSpend = baseInputs.annualSpending;
  if (baseSpend <= 0 || !meets({ ...baseInputs, annualSpending: 0 })) return null;
  const candidate = (cutMonthly: number): RetirementInputs => ({
    ...baseInputs,
    annualSpending: Math.max(0, Math.round(baseSpend - cutMonthly * 12)),
  });
  const lo = findMinInt(1, Math.ceil(baseSpend / 12), (mid) => meets(candidate(mid)));
  const targetAnnual = Math.max(0, Math.round(baseSpend - lo * 12));
  return {
    annualDelta: targetAnnual - Math.round(baseSpend),
    monthlyDelta: targetAnnual === 0 ? -Math.ceil(baseSpend / 12) : -lo,
    targetAnnual,
  };
}

function solveAheadSpending(baseInputs: RetirementInputs, meets: (c: RetirementInputs) => boolean): SpendingLever | null {
  const baseSpend = baseInputs.annualSpending;
  const candidate = (m: number): RetirementInputs => ({
    ...baseInputs,
    annualSpending: m === 0 ? baseSpend : Math.round(baseSpend + m * 12),
  });
  let hi = Math.max(100, Math.ceil((baseSpend || 60_000) / 12));
  while (hi < MAX_LEVER_MONTHLY && meets(candidate(hi))) hi = Math.min(MAX_LEVER_MONTHLY, hi * 2);
  if (meets(candidate(hi))) return null;
  const lo = findMaxInt(0, hi, (mid) => meets(candidate(mid)));
  if (lo < MIN_AHEAD_MONTHLY) return null;
  const targetAnnual = Math.round(baseSpend + lo * 12);
  return { annualDelta: targetAnnual - Math.round(baseSpend), monthlyDelta: lo, targetAnnual };
}

function solveAheadSaving(baseInputs: RetirementInputs, meets: (c: RetirementInputs) => boolean): SavingLever | null {
  const baseSaving = baseInputs.annualContribution;
  if (baseSaving <= 0) return null;
  if (baseSaving >= MIN_AHEAD_MONTHLY * 12 && meets({ ...baseInputs, annualContribution: 0 })) {
    return {
      annualDelta: -Math.round(baseSaving),
      monthlyDelta: -Math.round(baseSaving / 12),
      targetAnnual: 0,
    };
  }
  const candidate = (cutMonthly: number): RetirementInputs => ({
    ...baseInputs,
    annualContribution: cutMonthly === 0 ? baseSaving : Math.max(0, Math.round(baseSaving - cutMonthly * 12)),
  });
  const lo = findMaxInt(0, Math.floor(baseSaving / 12), (mid) => meets(candidate(mid)));
  if (lo < MIN_AHEAD_MONTHLY) return null;
  const targetAnnual = Math.max(0, Math.round(baseSaving - lo * 12));
  return { annualDelta: targetAnnual - Math.round(baseSaving), monthlyDelta: -lo, targetAnnual };
}

function solveLongevity(
  baseInputs: RetirementInputs,
  targetAge: number,
  target: RetirementTarget,
  simSettings: SimulationSettings,
  taxCtx: RetirementTaxContext | null,
): LongevityLever | null {
  if (targetAge >= 120) return null;
  let maxAge = targetAge;
  if (target.kind === 'base') {
    const p120 = projectRetirement({ ...baseInputs, lifeExpectancy: 120 });
    if (p120.depletionAge === null && p120.gap <= 0) {
      maxAge = 120;
    } else {
      const candidate = p120.depletionAge ?? 120;
      const check = projectRetirement({ ...baseInputs, lifeExpectancy: candidate });
      maxAge = check.depletionAge === null && check.gap <= 0 ? candidate : candidate - 1;
    }
    maxAge = Math.max(targetAge, Math.min(120, maxAge));
  } else {
    const draw = makeReturnDrawer(baseInputs.expectedReturn, simSettings);
    const cfg = baseInputs.detailed ?? null;
    const failCounts = new Int32Array(122);
    for (let t = 0; t < simSettings.trials; t++) {
      const fail = runMonteCarloTrial(baseInputs, 120, cfg, taxCtx, () => draw(), { failureMode: 'skipStep' });
      const failAt = fail ? (fail.during === 'lump' ? fail.age : fail.age + 1) : 121;
      failCounts[failAt]!++;
    }
    let cumFailed = 0;
    for (let a = 0; a < targetAge; a++) cumFailed += failCounts[a]!;
    let bestAge = targetAge;
    for (let a = targetAge; a <= 120; a++) {
      cumFailed += failCounts[a]!;
      if (1 - cumFailed / simSettings.trials >= target.rate - 1e-9) bestAge = a;
      else break;
    }
    // Varying lifeExpectancy shifts trial RNG offsets; verify against the exact simulation (120 already matched).
    let verified = bestAge;
    let passed = verified <= targetAge || verified === 120;
    for (let checks = 0; checks < 3 && !passed && verified > targetAge; checks++) {
      if (meetsConfidenceExact({ ...baseInputs, lifeExpectancy: verified }, simSettings, target.rate, taxCtx)) {
        passed = true;
        break;
      }
      verified--;
    }
    if (!passed && verified > targetAge) {
      if (!meetsConfidenceExact({ ...baseInputs, lifeExpectancy: verified }, simSettings, target.rate, taxCtx)) {
        verified = targetAge;
      }
    }
    maxAge = verified;
  }
  return maxAge > targetAge ? { maxAge, yearsExtra: maxAge - targetAge, capped: maxAge === 120 } : null;
}

/**
 * Solves single-lever adjustments toward a base or Monte Carlo confidence target (if short) or
 * reveals how much spending, earlier retirement, saving reduction, and longevity the plan can support (if ahead).
 */
export function retirementLevers(
  inputs: RetirementInputs,
  options?: { target?: RetirementTarget; targetAge?: number; context?: RetirementLeverContext },
): RetirementLevers {
  const rawTarget = options?.target ?? { kind: 'confidence', rate: 0.8 };
  const target: RetirementTarget =
    rawTarget.kind === 'confidence'
      ? { kind: 'confidence', rate: Math.min(1, Math.max(0.01, rawTarget.rate)) }
      : { kind: 'base' };
  const targetAge = Math.min(
    120,
    Math.max(
      Math.round(options?.targetAge ?? inputs.lifeExpectancy),
      inputs.retirementAge + 1,
      inputs.partner ? inputs.partner.retirementAgeInYours + 1 : 0,
      inputs.currentAge + 1,
    ),
  );
  const baseInputs = targetAge === inputs.lifeExpectancy ? inputs : { ...inputs, lifeExpectancy: targetAge };
  const simSettings = options?.context?.simulation ?? SIMULATION_DEFAULTS;
  const ssFor = options?.context?.socialSecurityFor;

  const baseProj = projectRetirement(baseInputs);
  const baseMeets = (c: RetirementInputs) => {
    const p = projectRetirement(c);
    return p.depletionAge === null && p.gap <= 0;
  };
  const taxCtx = baseInputs.detailed
    ? buildRetirementTaxContext(
        baseInputs.detailed.filingStatus,
        baseInputs.detailed.state,
        baseInputs.detailed.rothConversionBracket,
      )
    : null;

  let currentSuccessRate: number | null = null;
  let meets = baseMeets;
  let baseAlreadyMeets = baseProj.depletionAge === null && baseProj.gap <= 0;
  if (target.kind === 'confidence') {
    const steps = Math.max(0, targetAge - baseInputs.currentAge);
    const returns = precomputeReturns(baseInputs.expectedReturn, simSettings, steps);
    const evaluated = evaluateBaseConfidenceTrials(baseInputs, returns, simSettings.trials, steps, taxCtx);
    currentSuccessRate = evaluated.successRate;
    const goalRate = target.rate;
    const requiredSurvivors = Math.ceil(goalRate * simSettings.trials - 1e-9);
    const maxAllowedFailures = simSettings.trials - requiredSurvivors;
    baseAlreadyMeets = currentSuccessRate >= goalRate - 1e-9;
    meets = (c) =>
      meetsConfidenceWithReturns(
        c,
        returns,
        simSettings.trials,
        steps,
        requiredSurvivors,
        maxAllowedFailures,
        evaluated.hardestOrder,
        taxCtx,
      );
  }

  const withRetireAge = (age: number): RetirementInputs => {
    const next: RetirementInputs = { ...baseInputs, retirementAge: age };
    return ssFor ? applySocialSecurity(next, ssFor(age, baseInputs.socialSecurityAge)) : next;
  };
  const withClaimAge = (claimAge: number): RetirementInputs => {
    const next: RetirementInputs = { ...baseInputs, socialSecurityAge: claimAge };
    return ssFor ? applySocialSecurity(next, ssFor(baseInputs.retirementAge, claimAge)) : next;
  };

  const retired = baseInputs.retirementAge <= baseInputs.currentAge;
  const retireMonotonic =
    baseInputs.pensionAnnual === 0 && !baseInputs.spendingChanges.some((c) => c.kind === 'saving' && c.annualChange < 0);

  if (!baseAlreadyMeets) {
    const saving = retired ? null : solveShortfallSaving(baseInputs, baseProj, target, meets);
    let retirementAge: RetirementAgeLever | null = null;
    if (!retired) {
      const maxRetire = Math.min(100, targetAge - 1);
      if (baseInputs.retirementAge < maxRetire) {
        if (retireMonotonic) {
          if (meets(withRetireAge(maxRetire))) {
            const age = findMinInt(baseInputs.retirementAge + 1, maxRetire, (a) => meets(withRetireAge(a)));
            retirementAge = { targetAge: age, yearsDelta: age - baseInputs.retirementAge };
          }
        } else {
          for (let age = baseInputs.retirementAge + 1; age <= maxRetire; age++) {
            if (meets(withRetireAge(age))) {
              retirementAge = { targetAge: age, yearsDelta: age - baseInputs.retirementAge };
              break;
            }
          }
        }
      }
    }
    const spending = solveShortfallSpending(baseInputs, meets);
    let socialSecurity: SocialSecurityLever | null = null;
    const currentTotalSs =
      baseInputs.socialSecurityAnnual + (baseInputs.partner ? baseInputs.partner.socialSecurityAnnual : 0);
    if (
      ssFor &&
      baseInputs.socialSecurityAge < 70 &&
      totalSocialSecurity(ssFor(baseInputs.retirementAge, 70)) > currentTotalSs
    ) {
      for (let claimAge = baseInputs.socialSecurityAge + 1; claimAge <= 70; claimAge++) {
        const nextTotal = totalSocialSecurity(ssFor(baseInputs.retirementAge, claimAge));
        if (nextTotal > currentTotalSs && meets(withClaimAge(claimAge))) {
          socialSecurity = {
            targetClaimAge: claimAge,
            yearsDelta: claimAge - baseInputs.socialSecurityAge,
            annualBenefitDelta: nextTotal - currentTotalSs,
          };
          break;
        }
      }
    }
    return {
      target,
      targetAge,
      status: 'short',
      currentSuccessRate,
      currentGap: baseProj.gap,
      currentDepletionAge: baseProj.depletionAge,
      saving,
      retirementAge,
      spending,
      socialSecurity,
      longevity: null,
    };
  }

  const spending = solveAheadSpending(baseInputs, meets);
  let retirementAge: RetirementAgeLever | null = null;
  if (!retired) {
    const minRetire = Math.max(18, baseInputs.currentAge);
    if (baseInputs.retirementAge > minRetire) {
      let best: number | null = null;
      if (retireMonotonic) {
        if (meets(withRetireAge(baseInputs.retirementAge - 1))) {
          best = findMinInt(minRetire, baseInputs.retirementAge - 1, (a) => meets(withRetireAge(a)));
        }
      } else {
        for (let age = baseInputs.retirementAge - 1; age >= minRetire; age--) {
          if (meets(withRetireAge(age))) best = age;
          else break;
        }
      }
      if (best !== null) retirementAge = { targetAge: best, yearsDelta: best - baseInputs.retirementAge };
    }
  }
  const saving = retired ? null : solveAheadSaving(baseInputs, meets);
  const longevity = solveLongevity(baseInputs, targetAge, target, simSettings, taxCtx);
  const status = spending || retirementAge || saving || longevity ? 'ahead' : 'on_target';

  return {
    target,
    targetAge,
    status,
    currentSuccessRate,
    currentGap: baseProj.gap,
    currentDepletionAge: baseProj.depletionAge,
    saving,
    retirementAge,
    spending,
    socialSecurity: null,
    longevity,
  };
}

// --- Model comparison (Rule of 4% vs. Simple vs. Detailed) ------------------

export const RULE_WITHDRAWAL_RATES = [3.5, 4, 4.5] as const;
export type RuleWithdrawalRate = (typeof RULE_WITHDRAWAL_RATES)[number];

export const MODEL_TARGET_BASES = ['steady', 80, 90, 95] as const;
export type ModelTargetBasis = (typeof MODEL_TARGET_BASES)[number];
export const COMPARE_MODEL_TRIALS = 250;

export type RuleOfThumbModel = {
  withdrawalRate: number;
  multiple: number;
  spendingAtRetirement: number;
  needed: number;
  atRetirement: number;
  gap: number;
  safeAnnualSpending: number;
  safeMonthlySpending: number;
  firstYearPortfolioDraw: number;
  impliedWithdrawalRate: number | null;
  horizonYears: number;
  steadyGuaranteedIncome: number;
  neededNetOfGuaranteedIncome: number;
  hasSocialSecurityLag: boolean;
};

export type ProjectedModelRow = {
  atRetirement: number;
  needed: number;
  steadyNeeded: number;
  gap: number;
  extraMonthly: number | null;
  depletionAge: number | null;
  endingBalance: number;
  successRate: number | null;
};

export type DetailedModelRow = ProjectedModelRow & {
  withdrawalOrder: WithdrawalOrder;
  rothConversionBracket: RothConversionBracket | null;
  lifetimeTax: number;
  lifetimeEarlyPenalty: number;
  lifetimeRmd: number;
  lifetimeRothConversions: number;
  effectiveTaxRate: number;
};

export type RetirementModelComparison = {
  activeMode: PlanningMode;
  targetBasis: ModelTargetBasis;
  volatility: number;
  firstRetireAge: number;
  lifeExpectancy: number;
  horizonYears: number;
  ruleOfThumb: RuleOfThumbModel;
  simple: ProjectedModelRow;
  detailed: DetailedModelRow;
  detailedOptimal: (DetailedModelRow & { reason: StrategyRankReason; taxSavedVsCurrent: number }) | null;
  detailedAlreadyOptimal: boolean;
  deltas: {
    simpleVsRule: number;
    detailedVsSimple: number;
    optimalVsDetailed: number | null;
  };
};

/** Closed-form backward recurrence for the retirement-day balance that survives `targetRate` of random return paths. */
function solveConfidenceNeededSimple(
  i: RetirementInputs,
  start: number,
  targetRate: number,
  returns: Float64Array,
  trials: number,
  steps: number,
): { needed: number; trialReqs: Float64Array; hardestOrder: Int32Array } {
  const trialReqs = new Float64Array(trials);
  const hardestOrder = new Int32Array(trials);
  for (let t = 0; t < trials; t++) hardestOrder[t] = t;
  if (steps <= 0) return { needed: 0, trialReqs, hardestOrder };

  for (let t = 0; t < trials; t++) {
    let req = 0;
    const baseIdx = t * steps;
    for (let y = steps - 1; y >= 0; y--) {
      const age = start + y;
      const factor = Math.max(1e-9, 1 + returns[baseIdx + y]!);
      const phase = yearPhase(i, age);
      let b1: number;
      if (phase === 'bridge') {
        const b = bridgeFlowAt(i, age);
        b1 = b.withdrawal > 0 ? b.withdrawal + req / factor : Math.max(0, (req - b.saving) / factor);
      } else {
        const need = withdrawalAt(i, age);
        b1 = Math.max(0, need + req / factor);
      }
      const lump = y > 0 ? salesAt(i, age) + onceAt(i, age) : 0;
      req = Math.max(0, b1 - lump);
    }
    trialReqs[t] = req;
  }
  hardestOrder.sort((a, b) => trialReqs[b]! - trialReqs[a]!);
  // Ascending index `ceil(rate * trials) - 1` corresponds to descending index `trials - ceil(rate * trials)`.
  const ascIdx = Math.min(trials - 1, Math.max(0, Math.ceil(targetRate * trials - 1e-9) - 1));
  const hardestIdx = trials - 1 - ascIdx;
  return {
    needed: Math.max(0, Math.ceil(trialReqs[hardestOrder[hardestIdx]!]! - 0.005)),
    trialReqs,
    hardestOrder,
  };
}

/** Early-exit binary search for the retirement-day balance that survives `targetRate` of random return paths in Detailed mode. */
function solveConfidenceNeededDetailed(
  i: RetirementInputs,
  cfg: DetailedRetirementConfig,
  pass: Pick<ReturnType<typeof runDetailedForwardPass>, 'start' | 'taxCtx' | 'atStartSnapshot'>,
  baseNeeded: number,
  simpleSolved: { simpleNeeded: number; simpleBaseNeeded: number; trialReqs: Float64Array; hardestOrder: Int32Array },
  targetRate: number,
  returns: Float64Array,
  trials: number,
  steps: number,
): number {
  if (steps <= 0) return 0;
  const shares = retirementBucketShares(pass.atStartSnapshot, cfg);
  const requiredSurvivors = Math.ceil(targetRate * trials - 1e-9);
  const maxAllowedFailures = trials - requiredSurvivors;
  const { simpleNeeded, simpleBaseNeeded, trialReqs, hardestOrder } = simpleSolved;

  const meetsConfidence = (totalAtStart: number): boolean => {
    let failed = 0;
    let survived = 0;
    for (let k = 0; k < trials; k++) {
      const t = hardestOrder[k]!;
      let trialFailed = false;
      if (!cfg.includeCatchUps && totalAtStart < trialReqs[t]! - 1) {
        trialFailed = true;
      } else {
        const s = scaleRetirementStartState(totalAtStart, shares);
        const baseIdx = t * steps;
        for (let y = 0; y < steps; y++) {
          const age = pass.start + y;
          if (y > 0 && applyBucketLump(s, salesAt(i, age) + onceAt(i, age))) {
            trialFailed = true;
            break;
          }
          if (stepDetailedYear(i, age, s, cfg, pass.taxCtx, returns[baseIdx + y]!).short) {
            trialFailed = true;
            break;
          }
        }
      }
      if (trialFailed) {
        if (++failed > maxAllowedFailures) return false;
      } else if (++survived >= requiredSurvivors) {
        return true;
      }
    }
    return survived >= requiredSurvivors;
  };

  if (meetsConfidence(0)) return 0;
  const taxRatio = simpleBaseNeeded > 0 ? Math.max(1, baseNeeded / simpleBaseNeeded) : 1;
  const guess = Math.max(baseNeeded, Math.round(simpleNeeded * taxRatio));
  let lo = Math.max(0, Math.floor(guess * 0.9));
  let hi = Math.max(lo + 10_000, Math.ceil(guess * 1.1));
  if (lo > 0 && meetsConfidence(lo)) {
    hi = lo;
    lo = 0;
  } else {
    while (hi < 1e9 && !meetsConfidence(hi)) {
      lo = hi;
      hi = Math.max(hi * 2, hi + 100_000);
    }
  }
  const tol = Math.max(50, Math.min(1_000, Math.round(hi * 0.0005)));
  for (let iter = 0; iter < 14 && hi - lo > tol; iter++) {
    const mid = (lo + hi) / 2;
    if (meetsConfidence(mid)) hi = mid;
    else lo = mid;
  }
  return Math.ceil(hi);
}

function toProjectedModelRow(
  proj: RetirementProjection,
  neededOverride: number | null,
  successRate: number | null,
): ProjectedModelRow {
  const needed = neededOverride ?? proj.needed;
  return {
    atRetirement: proj.atRetirement,
    needed,
    steadyNeeded: proj.needed,
    gap: needed - proj.atRetirement,
    extraMonthly: proj.extraMonthly,
    depletionAge: proj.depletionAge,
    endingBalance: proj.points.at(-1)?.balance ?? 0,
    successRate,
  };
}

function toDetailedModelRow(
  proj: RetirementProjection,
  cfg: DetailedRetirementConfig,
  neededOverride: number | null,
  successRate: number | null,
): DetailedModelRow {
  return {
    ...toProjectedModelRow(proj, neededOverride, successRate),
    withdrawalOrder: cfg.withdrawalOrder,
    rothConversionBracket: cfg.rothConversionBracket,
    lifetimeTax: proj.taxSummary?.lifetimeTax ?? 0,
    lifetimeEarlyPenalty: proj.taxSummary?.lifetimeEarlyPenalty ?? 0,
    lifetimeRmd: proj.taxSummary?.lifetimeRmd ?? 0,
    lifetimeRothConversions: proj.taxSummary?.lifetimeRothConversions ?? 0,
    effectiveTaxRate: proj.taxSummary?.effectiveTaxRate ?? 0,
  };
}

/**
 * Evaluates the same retirement plan across the 4% rule of thumb, Simple (no tax),
 * Detailed (current tax settings), and Detailed (optimal withdrawal/conversion strategy).
 */
export function compareRetirementModels(
  plan: RetirementPlan,
  summary: SummaryParts,
  options?: {
    withdrawalRate?: number;
    targetBasis?: ModelTargetBasis;
    includeMonteCarlo?: boolean;
    includeOptimal?: boolean;
    simulation?: SimulationSettings;
  },
): RetirementModelComparison | null {
  const scoped = withPlan(summary, plan);
  const simpleResolved = resolvePlan({ ...plan, planningMode: 'simple' }, scoped);
  const detailedResolved = resolvePlan({ ...plan, planningMode: 'detailed' }, scoped);
  if (!simpleResolved.inputs || !detailedResolved.inputs || !detailedResolved.inputs.detailed) return null;

  const simpleInputs = simpleResolved.inputs;
  const detailedInputs = detailedResolved.inputs;
  const detailedCfg = detailedInputs.detailed!;

  const withdrawalRate =
    options?.withdrawalRate && Number.isFinite(options.withdrawalRate) && options.withdrawalRate > 0
      ? options.withdrawalRate
      : 4;
  const targetBasis: ModelTargetBasis = options?.targetBasis ?? 90;
  const includeMonteCarlo = options?.includeMonteCarlo ?? false;
  const includeOptimal = options?.includeOptimal ?? true;
  const simSettings = options?.simulation ?? { ...SIMULATION_DEFAULTS, trials: COMPARE_MODEL_TRIALS };

  const startAge = Math.max(firstRetireAge(simpleInputs), simpleInputs.currentAge);
  const fullStartAge = Math.max(fullRetireAge(simpleInputs), simpleInputs.currentAge);
  const horizonYears = Math.max(1, simpleInputs.lifeExpectancy - startAge);
  const postSteps = Math.max(0, simpleInputs.lifeExpectancy - startAge);
  const postReturns =
    targetBasis !== 'steady' && simSettings.volatility > 0 && postSteps > 0
      ? precomputeReturns(simpleInputs.expectedReturn, simSettings, postSteps)
      : null;

  const simpleProj = projectRetirement(simpleInputs);
  const simpleSolved =
    postReturns && targetBasis !== 'steady'
      ? solveConfidenceNeededSimple(simpleInputs, startAge, targetBasis / 100, postReturns, simSettings.trials, postSteps)
      : null;
  const simpleNeeded = simpleSolved ? simpleSolved.needed : simpleProj.needed;

  const { pass: detailedPass, projection: detailedProj } = projectRetirementDetailedWithPass(detailedInputs, detailedCfg);
  const detailedNeeded =
    postReturns && simpleSolved && targetBasis !== 'steady'
      ? solveConfidenceNeededDetailed(
          detailedInputs,
          detailedCfg,
          detailedPass,
          detailedProj.needed,
          {
            simpleNeeded,
            simpleBaseNeeded: simpleProj.needed,
            trialReqs: simpleSolved.trialReqs,
            hardestOrder: simpleSolved.hardestOrder,
          },
          targetBasis / 100,
          postReturns,
          simSettings.trials,
          postSteps,
        )
      : detailedProj.needed;

  const simpleSim = includeMonteCarlo ? simulateRetirement(simpleInputs, simSettings) : null;
  const detailedSim = includeMonteCarlo ? simulateRetirement(detailedInputs, simSettings) : null;

  const multiple = Math.round((100 / withdrawalRate) * 100) / 100;
  const ruleSpending = simpleProj.spendingAtRetirement;
  const ruleNeeded = ruleSpending <= 0 ? 0 : Math.ceil(ruleSpending / (withdrawalRate / 100));
  const safeAnnualSpending = Math.round(simpleProj.atRetirement * (withdrawalRate / 100));
  const safeMonthlySpending = Math.round(safeAnnualSpending / 12);
  const firstYearPortfolioDraw = Math.max(0, Math.round(withdrawalAt(simpleInputs, fullStartAge)));
  const balanceAtFullStart =
    simpleProj.points.find((pt) => pt.age === fullStartAge)?.balance ?? simpleProj.atRetirement;
  const impliedWithdrawalRate =
    balanceAtFullStart > 0 ? Math.round((firstYearPortfolioDraw / balanceAtFullStart) * 1000) / 10 : null;
  const steadyGuaranteedIncome =
    simpleInputs.socialSecurityAnnual +
    simpleInputs.pensionAnnual +
    (simpleInputs.partner ? simpleInputs.partner.socialSecurityAnnual + simpleInputs.partner.pensionAnnual : 0);
  const neededNetOfGuaranteedIncome = Math.ceil(
    Math.max(0, ruleSpending - steadyGuaranteedIncome) / (withdrawalRate / 100),
  );
  const hasSocialSecurityLag =
    (simpleInputs.socialSecurityAnnual > 0 && simpleInputs.socialSecurityAge > startAge) ||
    (!!simpleInputs.partner &&
      simpleInputs.partner.socialSecurityAnnual > 0 &&
      simpleInputs.partner.socialSecurityAgeInYours > startAge);

  const strategyCmp = includeOptimal ? compareDetailedTaxStrategies(detailedInputs) : null;
  let detailedOptimal: RetirementModelComparison['detailedOptimal'] = null;
  if (strategyCmp?.bestOverall) {
    const best = strategyCmp.bestOverall.outcome;
    const cur = strategyCmp.current;
    const sameSurvival = best.depletionAge === cur.depletionAge;
    const samePenaltyStatus = (best.lifetimeEarlyPenalty === 0) === (cur.lifetimeEarlyPenalty === 0);
    const alreadyBest = sameSurvival && samePenaltyStatus && cur.lifetimeTax - best.lifetimeTax <= TAX_TIE_TOLERANCE;
    if (!alreadyBest) {
      const optCfg: DetailedRetirementConfig = {
        ...detailedCfg,
        withdrawalOrder: best.withdrawalOrder,
        rothConversionBracket: best.rothConversionBracket,
      };
      const optInputs: RetirementInputs = { ...detailedInputs, detailed: optCfg };
      const { pass: optPass, projection: optProj } = projectRetirementDetailedWithPass(optInputs, optCfg);
      const optNeeded =
        postReturns && simpleSolved && targetBasis !== 'steady'
          ? solveConfidenceNeededDetailed(
              optInputs,
              optCfg,
              optPass,
              optProj.needed,
              {
                simpleNeeded,
                simpleBaseNeeded: simpleProj.needed,
                trialReqs: simpleSolved.trialReqs,
                hardestOrder: simpleSolved.hardestOrder,
              },
              targetBasis / 100,
              postReturns,
              simSettings.trials,
              postSteps,
            )
          : optProj.needed;
      const optSim = includeMonteCarlo ? simulateRetirement(optInputs, simSettings) : null;
      const taxSavedVsCurrent = Math.max(
        0,
        (detailedProj.taxSummary?.lifetimeTax ?? 0) - (optProj.taxSummary?.lifetimeTax ?? 0),
      );
      detailedOptimal = {
        ...toDetailedModelRow(optProj, optCfg, optNeeded, optSim ? optSim.successRate : null),
        reason: strategyCmp.bestOverall.reason,
        taxSavedVsCurrent,
      };
    }
  }

  return {
    activeMode: plan.planningMode,
    targetBasis,
    volatility: simSettings.volatility,
    firstRetireAge: startAge,
    lifeExpectancy: simpleInputs.lifeExpectancy,
    horizonYears,
    ruleOfThumb: {
      withdrawalRate,
      multiple,
      spendingAtRetirement: ruleSpending,
      needed: ruleNeeded,
      atRetirement: simpleProj.atRetirement,
      gap: ruleNeeded - simpleProj.atRetirement,
      safeAnnualSpending,
      safeMonthlySpending,
      firstYearPortfolioDraw,
      impliedWithdrawalRate,
      horizonYears,
      steadyGuaranteedIncome,
      neededNetOfGuaranteedIncome,
      hasSocialSecurityLag,
    },
    simple: toProjectedModelRow(simpleProj, simpleNeeded, simpleSim ? simpleSim.successRate : null),
    detailed: toDetailedModelRow(detailedProj, detailedCfg, detailedNeeded, detailedSim ? detailedSim.successRate : null),
    detailedOptimal,
    detailedAlreadyOptimal: !!strategyCmp?.bestOverall && detailedOptimal === null,
    deltas: {
      simpleVsRule: simpleNeeded - ruleNeeded,
      detailedVsSimple: detailedNeeded - simpleNeeded,
      optimalVsDetailed: detailedOptimal ? detailedOptimal.needed - detailedNeeded : null,
    },
  };
}
