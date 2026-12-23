import type { FilingStatus } from './profile';
import type { BracketSlice, FederalTax, StateTax, TaxIncome } from './tax';
import {
  bracketAt,
  bracketTax,
  calculateStateTax,
  federalTables,
  NO_INCOME_TAX_STATES,
  stateTables,
  tableStatus,
} from './tax-tables';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Everything the pure tax estimator runs on, for the full year. */
export type TaxInputs = {
  year: number;
  filingStatus: FilingStatus;
  /** Two-letter code, or null when unknown. */
  state: string | null;
  childrenUnder17: number;
  dependents: number;
  /** Gross W-2 cash wages (salary & bonus, before 401(k)/HSA/Sec 125 benefits, excluding RSUs and self-employment). */
  wagesGross: number;
  /** Ordinary W-2 income from RSU vests (vested YTD + remaining scheduled + manual untracked RSUs). */
  rsuVesting?: number;
  selfEmployment: number;
  otherIncome: number;
  pretax401k: number;
  /** Annual Section 125 pre-tax payroll deductions (medical/dental/vision premiums, FSA, commuter). */
  pretaxBenefits?: number;
  hsa: number;
  /** Deductible traditional IRA contributions. */
  iraDeduction: number;
  /** Self-employed retirement contributions (SEP IRA, solo 401(k) employer part). */
  selfEmployedRetirement: number;
  interest: number;
  ordinaryDividends: number;
  qualifiedDividends: number;
  /** Realized gains plus capital gain distributions, before netting. */
  shortTermGains: number;
  longTermGains: number;
  /** Prior-year capital loss carryforward (positive dollar amounts), applied before current-year netting. */
  shortTermLossCarryforward?: number;
  longTermLossCarryforward?: number;
  propertyTax: number;
  otherItemized: number;
  /** Percent, for states without tables or custom local rate. */
  stateFlatRate: number | null;
};

export type TaxEstimate = {
  income: TaxIncome;
  federal: FederalTax;
  state: StateTax | null;
  total: number;
  effectiveRate: number;
  /** Federal itemized deductions as Meld sees them (SALT after the cap), against the standard deduction. */
  deductions: { itemized: number; standard: number };
};

/** Nets short- against long-term, caps net loss at the annual ordinary deduction (ST first), and tracks carryforward out. */
function netCapital(st: number, lt: number, lossLimit: number) {
  if (st < 0 && lt > 0) {
    const m = Math.min(-st, lt);
    st += m;
    lt -= m;
  } else if (lt < 0 && st > 0) {
    const m = Math.min(-lt, st);
    lt += m;
    st -= m;
  }
  const stLoss = Math.max(0, -st);
  const ltLoss = Math.max(0, -lt);
  const stUsed = Math.min(stLoss, lossLimit);
  const ltUsed = Math.min(ltLoss, lossLimit - stUsed);
  const deduction = stUsed + ltUsed;
  const stCarryOut = stLoss - stUsed;
  const ltCarryOut = ltLoss - ltUsed;
  return {
    st,
    lt,
    preferential: Math.max(0, lt),
    ordinary: Math.max(0, st) - deduction,
    deduction,
    carryforward: stCarryOut + ltCarryOut,
    stCarryOut,
    ltCarryOut,
  };
}

/** Computes state tax liability and bracket slices from resolved federal AGI. */
export function computeStateTax({
  year,
  filingStatus,
  state,
  stateFlatRate,
  federalAgi,
  hsa,
  capitalLossAddBack = 0,
  itemizedNonSalt,
  dependents,
}: {
  year: number;
  filingStatus: FilingStatus;
  state: string | null;
  stateFlatRate: number | null;
  federalAgi: number;
  hsa: number;
  capitalLossAddBack?: number;
  itemizedNonSalt: number;
  dependents: number;
}): StateTax | null {
  if (!state) return null;
  const code = state.trim().toUpperCase();
  const status = tableStatus(filingStatus);
  if (stateFlatRate !== null) {
    const rate = stateFlatRate / 100;
    const taxable = Math.max(0, federalAgi);
    return {
      state: code,
      method: 'flat',
      tablesYear: null,
      taxableIncome: round2(taxable),
      total: round2(taxable * rate),
      bracketRate: rate,
      bracketRoom: null,
      brackets: [{ rate, from: 0, upTo: null, taxed: round2(taxable) }],
      hsaAddedBack: 0,
      capitalLossAddedBack: 0,
      deduction: 0,
      credits: 0,
      surcharge: null,
    };
  }
  if (NO_INCOME_TAX_STATES.has(code)) {
    return {
      state: code,
      method: 'none',
      tablesYear: null,
      taxableIncome: 0,
      total: 0,
      bracketRate: 0,
      bracketRoom: null,
      brackets: [],
      hsaAddedBack: 0,
      capitalLossAddedBack: 0,
      deduction: 0,
      credits: 0,
      surcharge: null,
    };
  }
  const t = stateTables(code, year);
  if (!t) return null;
  const res = calculateStateTax({
    table: t,
    year,
    status,
    federalAgi,
    hsa,
    capitalLossAddBack,
    itemizedNonSalt,
    dependents,
  });
  return {
    state: code,
    method: 'tables',
    tablesYear: t.year === year ? null : t.year,
    taxableIncome: round2(res.taxableIncome),
    total: round2(res.total),
    bracketRate: res.bracketRate,
    bracketRoom: res.bracketRoom,
    brackets: res.brackets,
    hsaAddedBack: round2(res.hsaAddedBack),
    capitalLossAddedBack: round2(res.capitalLossAddedBack),
    deduction: round2(res.deduction),
    credits: round2(res.credits),
    surcharge: res.surcharge,
  };
}

/** Federal and state income tax for a full year. */
export function estimateTax(inputs: TaxInputs): TaxEstimate {
  const t = federalTables(inputs.year);
  const status = tableStatus(inputs.filingStatus);
  const rsuVesting = inputs.rsuVesting ?? 0;
  const pretaxBenefits = inputs.pretaxBenefits ?? 0;
  const totalW2Gross = inputs.wagesGross + rsuVesting;
  const wages = Math.max(0, inputs.wagesGross - inputs.pretax401k - pretaxBenefits);

  // Self-employment tax on 92.35% of profit; half of it comes off income.
  const seEarnings = inputs.selfEmployment * 0.9235;
  const selfEmploymentTax = seEarnings >= 400 ? 0.124 * Math.min(seEarnings, t.socialSecurityWageBase) + 0.029 * seEarnings : 0;

  const stCarryIn = Math.max(0, inputs.shortTermLossCarryforward ?? 0);
  const ltCarryIn = Math.max(0, inputs.longTermLossCarryforward ?? 0);
  const lossLimit = status === 'married_separate' ? 1_500 : 3_000;
  const capital = netCapital(inputs.shortTermGains - stCarryIn, inputs.longTermGains - ltCarryIn, lossLimit);
  const agi =
    wages +
    rsuVesting +
    inputs.selfEmployment -
    selfEmploymentTax / 2 -
    inputs.selfEmployedRetirement +
    inputs.interest +
    inputs.ordinaryDividends +
    inputs.qualifiedDividends +
    capital.ordinary +
    capital.preferential +
    inputs.otherIncome -
    inputs.hsa -
    inputs.iraDeduction;

  const currentYearNetCapital = inputs.shortTermGains + inputs.longTermGains;
  const federalCapitalInAgi = capital.ordinary + capital.preferential;
  const capitalLossAddBack = Math.max(0, Math.max(0, currentYearNetCapital) - federalCapitalInAgi);

  const state = computeStateTax({
    year: inputs.year,
    filingStatus: inputs.filingStatus,
    state: inputs.state,
    stateFlatRate: inputs.stateFlatRate,
    federalAgi: agi,
    hsa: inputs.hsa,
    capitalLossAddBack,
    itemizedNonSalt: inputs.propertyTax + inputs.otherItemized,
    dependents: inputs.dependents,
  });
  const salt = t.salt[status];
  const saltCap = Math.max(salt.floor, salt.cap - 0.3 * Math.max(0, agi - salt.phaseDownFrom));
  const itemized = Math.min(saltCap, (state?.total ?? 0) + inputs.propertyTax) + inputs.otherItemized;
  const standard = t.standardDeduction[status];
  const deduction = Math.max(standard, itemized);
  const taxableIncome = Math.max(0, agi - deduction);

  // Long-term gains and qualified dividends stack on top of ordinary income at 0/15/20%.
  const preferential = Math.min(taxableIncome, capital.preferential + inputs.qualifiedDividends);
  const ordinaryIncome = taxableIncome - preferential;
  const ordinaryTax = bracketTax(t.brackets[status], ordinaryIncome);
  const cg = t.capitalGains[status];
  const atZero = Math.min(preferential, Math.max(0, cg.zeroUpTo - ordinaryIncome));
  const atFifteen = Math.min(preferential - atZero, Math.max(0, cg.fifteenUpTo - Math.max(ordinaryIncome, cg.zeroUpTo)));
  const atTwenty = Math.max(0, preferential - atZero - atFifteen);
  const capitalGainsTax = 0.15 * atFifteen + 0.2 * atTwenty;

  const investmentIncome =
    inputs.interest + inputs.ordinaryDividends + inputs.qualifiedDividends + Math.max(0, capital.st + capital.lt);
  const niitThreshold = t.niitThreshold[status];
  const niitTaxed = Math.min(investmentIncome, Math.max(0, agi - niitThreshold));
  const netInvestmentIncomeTax = 0.038 * niitTaxed;
  const medicareWages = Math.max(0, totalW2Gross - pretaxBenefits);
  const additionalMedicareTax = 0.009 * Math.max(0, medicareWages + seEarnings - t.additionalMedicareThreshold[status]);

  const ctc = t.childTaxCredit;
  const ctcPhaseOut = Math.ceil(Math.max(0, agi - ctc.phaseOutFrom[status]) / 1_000) * 50;
  const childTaxCredit = Math.min(ordinaryTax + capitalGainsTax, Math.max(0, inputs.childrenUnder17 * ctc.perChild - ctcPhaseOut));

  const total = ordinaryTax + capitalGainsTax - childTaxCredit + netInvestmentIncomeTax + additionalMedicareTax + selfEmploymentTax;
  const bracket = bracketAt(t.brackets[status], ordinaryIncome);
  let from = 0;
  const brackets: BracketSlice[] = t.brackets[status].map(({ rate, upTo }) => {
    const slice = { rate, from, upTo, taxed: round2(Math.max(0, Math.min(ordinaryIncome, upTo ?? Infinity) - from)) };
    from = upTo ?? Infinity;
    return slice;
  });

  const capitalGainsBrackets: BracketSlice[] = [
    { rate: 0, from: 0, upTo: cg.zeroUpTo, taxed: round2(atZero) },
    { rate: 0.15, from: cg.zeroUpTo, upTo: cg.fifteenUpTo, taxed: round2(atFifteen) },
    { rate: 0.2, from: cg.fifteenUpTo, upTo: null, taxed: round2(atTwenty) },
  ];
  const capitalGainsBracketRate = taxableIncome < cg.zeroUpTo ? 0 : taxableIncome < cg.fifteenUpTo ? 0.15 : 0.2;

  const federal: FederalTax = {
    agi: round2(agi),
    deduction: round2(deduction),
    itemized: itemized > standard,
    taxableIncome: round2(taxableIncome),
    ordinaryIncome: round2(ordinaryIncome),
    preferentialIncome: round2(preferential),
    ordinaryTax: round2(ordinaryTax),
    capitalGainsTax: round2(capitalGainsTax),
    netInvestmentIncomeTax: round2(netInvestmentIncomeTax),
    niitTaxed: round2(niitTaxed),
    additionalMedicareTax: round2(additionalMedicareTax),
    selfEmploymentTax: round2(selfEmploymentTax),
    childTaxCredit: round2(childTaxCredit),
    total: round2(total),
    bracketRate: bracket.rate,
    bracketRoom: bracket.upTo === null ? null : round2(bracket.upTo - ordinaryIncome),
    brackets,
    capitalGainsBrackets,
    capitalGainsBracketRate,
    zeroRateGainRoom: round2(Math.max(0, cg.zeroUpTo - taxableIncome)),
    fifteenRateGainRoom: round2(Math.max(0, cg.fifteenUpTo - taxableIncome)),
    niitThreshold,
    niitRoom: round2(Math.max(0, niitThreshold - agi)),
  };
  const stCarryOut = round2(capital.stCarryOut);
  const ltCarryOut = round2(capital.ltCarryOut);
  const income: TaxIncome = {
    wages: round2(wages),
    rsuVesting: round2(rsuVesting),
    selfEmployment: round2(inputs.selfEmployment),
    interest: round2(inputs.interest),
    ordinaryDividends: round2(inputs.ordinaryDividends),
    qualifiedDividends: round2(inputs.qualifiedDividends),
    shortTermGains: round2(capital.st),
    longTermGains: round2(capital.lt),
    capitalLossDeduction: round2(capital.deduction),
    capitalLossCarryforward: round2(stCarryOut + ltCarryOut),
    shortTermLossCarryforwardOut: stCarryOut,
    longTermLossCarryforwardOut: ltCarryOut,
    other: round2(inputs.otherIncome),
    pretax401k: round2(inputs.pretax401k),
    pretaxBenefits: round2(pretaxBenefits),
    hsa: round2(inputs.hsa),
  };
  const grandTotal = total + (state?.total ?? 0);
  const gross =
    totalW2Gross +
    inputs.selfEmployment +
    inputs.interest +
    inputs.ordinaryDividends +
    inputs.qualifiedDividends +
    Math.max(0, capital.st + capital.lt) +
    inputs.otherIncome;
  return {
    income,
    federal,
    state,
    total: round2(grandTotal),
    effectiveRate: gross > 0 ? grandTotal / gross : 0,
    deductions: { itemized: round2(itemized), standard },
  };
}

/** Federal and state tax on the next $1,000 of ordinary income. */
export function marginalRate(inputs: TaxInputs, base = estimateTax(inputs)): number {
  return (estimateTax({ ...inputs, otherIncome: inputs.otherIncome + 1_000 }).total - base.total) / 1_000;
}
