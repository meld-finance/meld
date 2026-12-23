import type { HarvestCandidate, RealizedSaleItem, TaxPlan } from '@meld/shared';
import {
  buildTaxSimulationBullets,
  computeLtPresets,
  computeStPresets,
  EMPTY_TAX_SETTINGS,
  formatRealizedAccountsSummary,
  getDetectedWagesInputState,
  NO_INCOME_TAX_STATES,
  summarizeRealizedSalesByAccount,
  US_STATES,
  UserProfile,
} from '@meld/shared';
import { describe, expect, it } from 'vitest';
import {
  annualizeYtd,
  buildChecklist,
  buildSuggestions,
  businessDay,
  estimateGrossFromTakeHome,
  groupVerifiedLots,
  matchVerifiedSalesToPlaid,
  paychecksLeft,
  estimateTax,
  marginalRate,
  projectYear,
  qualifiedShare,
  replayPositions,
  type LotTransaction,
  type SuggestionContext,
  type TaxInputs,
} from '../lib/tax';

function inputs(over: Partial<TaxInputs>): TaxInputs {
  return {
    year: 2026,
    filingStatus: 'single',
    state: null,
    childrenUnder17: 0,
    dependents: 0,
    wagesGross: 0,
    selfEmployment: 0,
    otherIncome: 0,
    pretax401k: 0,
    hsa: 0,
    iraDeduction: 0,
    selfEmployedRetirement: 0,
    interest: 0,
    ordinaryDividends: 0,
    qualifiedDividends: 0,
    shortTermGains: 0,
    longTermGains: 0,
    propertyTax: 0,
    otherItemized: 0,
    stateFlatRate: null,
    ...over,
  };
}

describe('estimateTax', () => {
  it('runs wages through the 2026 joint brackets', () => {
    const e = estimateTax(inputs({ filingStatus: 'married_joint', wagesGross: 200_000 }));
    // 10% of 24,800 + 12% of 76,000 + 22% of 67,000 on 167,800 taxable.
    expect(e.federal).toMatchObject({ agi: 200_000, deduction: 32_200, taxableIncome: 167_800, ordinaryTax: 26_340, total: 26_340 });
    expect(e.federal.bracketRate).toBe(0.22);
    expect(e.federal.bracketRoom).toBe(43_600);
    expect(e.state).toBeNull();
  });

  it('takes pre-tax 401(k), Section 125 pre-tax benefits, and HSA money off wages and Medicare wages', () => {
    const e = estimateTax(inputs({ filingStatus: 'married_joint', wagesGross: 200_000, pretax401k: 20_000, pretaxBenefits: 6_000, hsa: 5_000 }));
    expect(e.income.wages).toBe(174_000);
    expect(e.income.pretaxBenefits).toBe(6_000);
    expect(e.federal.agi).toBe(169_000);

    // Additional Medicare Tax (0.9% over $200k single): 401(k) stays subject to Medicare tax, Section 125 benefits do not.
    const with401kOnly = estimateTax(inputs({ filingStatus: 'single', wagesGross: 220_000, pretax401k: 20_000 }));
    expect(with401kOnly.federal.additionalMedicareTax).toBe(180);
    const withBenefits = estimateTax(inputs({ filingStatus: 'single', wagesGross: 220_000, pretax401k: 10_000, pretaxBenefits: 10_000 }));
    expect(withBenefits.federal.additionalMedicareTax).toBe(90);
  });

  it('recovers gross W-2 pay from take-home when Section 125 pre-tax benefits are included', () => {
    const wagesGross = 180_000;
    const pretax401k = 20_000;
    const pretaxBenefits = 5_000;
    const est = estimateTax(inputs({ year: 2026, filingStatus: 'single', state: 'CA', wagesGross, pretax401k, pretaxBenefits }));
    const ficaWages = wagesGross - pretaxBenefits;
    const fica = 0.062 * Math.min(ficaWages, 184_500) + 0.0145 * ficaWages + est.federal.additionalMedicareTax;
    const takeHome = wagesGross - pretax401k - pretaxBenefits - est.total - fica;
    const recovered = estimateGrossFromTakeHome({
      annualTakeHome: takeHome,
      year: 2026,
      filingStatus: 'single',
      state: 'CA',
      stateFlatRate: null,
      dependents: 0,
      pretax401k,
      pretaxBenefits,
      hsa: 0,
    });
    expect(Math.abs(recovered - wagesGross)).toBeLessThanOrEqual(200);
  });

  it('stacks long-term gains on ordinary income at 0% then 15%', () => {
    const e = estimateTax(inputs({ wagesGross: 60_000, longTermGains: 30_000 }));
    // 73,900 taxable: 43,900 ordinary; 5,550 of gains at 0% and 24,450 at 15%.
    expect(e.federal).toMatchObject({ taxableIncome: 73_900, ordinaryIncome: 43_900, ordinaryTax: 5_020, capitalGainsTax: 3_667.5 });
    expect(e.federal.zeroRateGainRoom).toBe(0);
  });

  it('shows the room left for 0% gains', () => {
    const e = estimateTax(inputs({ filingStatus: 'married_joint', wagesGross: 80_000 }));
    expect(e.federal.zeroRateGainRoom).toBe(98_900 - 47_800);
  });

  it('adds net investment income tax and additional Medicare tax over the thresholds', () => {
    const e = estimateTax(inputs({ wagesGross: 250_000, qualifiedDividends: 20_000 }));
    expect(e.federal.niitTaxed).toBe(20_000);
    expect(e.federal.netInvestmentIncomeTax).toBe(760);
    expect(e.federal.additionalMedicareTax).toBe(450);

    // MAGI-over-threshold cap: large gains push MAGI past $250K MFJ, so only the excess over $250K is taxed.
    const magiCapped = estimateTax(
      inputs({
        filingStatus: 'married_joint',
        wagesGross: 82_895,
        qualifiedDividends: 10_000,
        shortTermGains: 31_000,
        longTermGains: 510_182,
      }),
    );
    expect(magiCapped.federal.agi).toBe(634_077);
    expect(magiCapped.federal.niitTaxed).toBe(384_077);
    expect(magiCapped.federal.netInvestmentIncomeTax).toBe(Math.round(384_077 * 0.038 * 100) / 100);

    // Investment-income cap: high W-2 wages well past $250K with smaller investment income caps NIIT at investment income.
    const invCapped = estimateTax(
      inputs({
        filingStatus: 'married_joint',
        wagesGross: 400_000,
        interest: 3_500,
        ordinaryDividends: 1_500,
      }),
    );
    expect(invCapped.federal.agi).toBe(405_000);
    expect(invCapped.federal.niitTaxed).toBe(5_000);
    expect(invCapped.federal.netInvestmentIncomeTax).toBe(190);
  });

  it('nets losses against gains and caps the rest at $3,000 ($1,500 MFS), tracking ST-first carryforwards', () => {
    const e = estimateTax(inputs({ wagesGross: 60_000, shortTermGains: -10_000, longTermGains: 2_000 }));
    expect(e.income).toMatchObject({
      shortTermGains: -8_000,
      longTermGains: 0,
      capitalLossDeduction: 3_000,
      capitalLossCarryforward: 5_000,
      shortTermLossCarryforwardOut: 5_000,
      longTermLossCarryforwardOut: 0,
    });
    expect(e.federal.agi).toBe(57_000);

    // Mixed ST + LT losses consume short-term before long-term toward the $3,000 deduction.
    const mixed = estimateTax(inputs({ wagesGross: 60_000, shortTermGains: -2_000, longTermGains: -5_000 }));
    expect(mixed.income).toMatchObject({
      shortTermGains: -2_000,
      longTermGains: -5_000,
      capitalLossDeduction: 3_000,
      capitalLossCarryforward: 4_000,
      shortTermLossCarryforwardOut: 0,
      longTermLossCarryforwardOut: 4_000,
    });

    // Married Filing Separately is capped at $1,500.
    const mfs = estimateTax(inputs({ filingStatus: 'married_separate', wagesGross: 60_000, shortTermGains: -2_000 }));
    expect(mfs.income).toMatchObject({
      capitalLossDeduction: 1_500,
      capitalLossCarryforward: 500,
      shortTermLossCarryforwardOut: 500,
      longTermLossCarryforwardOut: 0,
    });
    expect(mfs.federal.agi).toBe(58_500);
  });

  it('applies prior-year ST and LT capital loss carryforwards before netting', () => {
    const absorbed = estimateTax(
      inputs({
        wagesGross: 100_000,
        shortTermGains: 4_000,
        longTermGains: 10_000,
        shortTermLossCarryforward: 6_000,
        longTermLossCarryforward: 15_000,
      }),
    );
    // Net ST: +4,000 - 6,000 = -2,000; net LT: +10,000 - 15,000 = -5,000 -> -3,000 deduction (2k ST + 1k LT), 4k LT out.
    expect(absorbed.income).toMatchObject({
      shortTermGains: -2_000,
      longTermGains: -5_000,
      capitalLossDeduction: 3_000,
      capitalLossCarryforward: 4_000,
      shortTermLossCarryforwardOut: 0,
      longTermLossCarryforwardOut: 4_000,
    });
    expect(absorbed.federal.agi).toBe(97_000);

    // Partial offset leaving taxable long-term gains.
    const partial = estimateTax(
      inputs({
        wagesGross: 100_000,
        longTermGains: 20_000,
        shortTermLossCarryforward: 5_000,
      }),
    );
    expect(partial.income).toMatchObject({
      shortTermGains: 0,
      longTermGains: 15_000,
      capitalLossDeduction: 0,
      capitalLossCarryforward: 0,
    });
    expect(partial.federal.agi).toBe(115_000);
  });

  it('adds back disallowed ordinary-income capital loss deductions and carryforwards in PA and NJ', () => {
    // Current-year net loss: PA and NJ disallow the $3,000 ordinary-income offset, while CA and NY allow it.
    const paLoss = estimateTax(inputs({ state: 'PA', wagesGross: 100_000, shortTermGains: -8_000 }));
    expect(paLoss.federal.agi).toBe(97_000);
    expect(paLoss.state).toMatchObject({ state: 'PA', capitalLossAddedBack: 3_000, taxableIncome: 100_000, total: 3_070 });

    const njLoss = estimateTax(inputs({ state: 'NJ', wagesGross: 100_000, shortTermGains: -8_000 }));
    expect(njLoss.state!.capitalLossAddedBack).toBe(3_000);
    expect(njLoss.state!.taxableIncome).toBe(estimateTax(inputs({ state: 'NJ', wagesGross: 100_000 })).state!.taxableIncome);

    expect(estimateTax(inputs({ state: 'CA', wagesGross: 100_000, shortTermGains: -8_000 })).state!.capitalLossAddedBack).toBe(0);
    expect(estimateTax(inputs({ state: 'NY', wagesGross: 100_000, shortTermGains: -8_000 })).state!.capitalLossAddedBack).toBe(0);

    // Prior-year carryforward: federal AGI drops to $97,000, while PA taxes the full $10,000 current-year gain ($110,000).
    const paCarry = estimateTax(
      inputs({ state: 'PA', wagesGross: 100_000, longTermGains: 10_000, longTermLossCarryforward: 15_000 }),
    );
    expect(paCarry.federal.agi).toBe(97_000);
    expect(paCarry.income.capitalLossCarryforward).toBe(2_000);
    expect(paCarry.state).toMatchObject({ state: 'PA', capitalLossAddedBack: 13_000, taxableIncome: 110_000, total: 3_377 });

    // Same-year netting is allowed in PA: +$10,000 LT + -$4,000 ST = +$6,000 taxed ($106,000), $0 add-back.
    const paSameYear = estimateTax(inputs({ state: 'PA', wagesGross: 100_000, longTermGains: 10_000, shortTermGains: -4_000 }));
    expect(paSameYear.state).toMatchObject({ state: 'PA', capitalLossAddedBack: 0, taxableIncome: 106_000 });
  });

  it('charges self-employment tax, deducts half of it, and adds SE on top of W-2 wages', () => {
    const e = estimateTax(inputs({ wagesGross: 0, selfEmployment: 100_000 }));
    const se = 100_000 * 0.9235 * 0.153;
    expect(e.federal.selfEmploymentTax).toBeCloseTo(se, 1);
    expect(e.federal.agi).toBeCloseTo(100_000 - se / 2, 1);

    const combined = estimateTax(inputs({ wagesGross: 100_000, selfEmployment: 50_000 }));
    expect(combined.income.wages).toBe(100_000);
    expect(combined.income.selfEmployment).toBe(50_000);
    expect(combined.federal.agi).toBeCloseTo(150_000 - combined.federal.selfEmploymentTax / 2, 1);
  });

  it('phases out the child tax credit', () => {
    expect(estimateTax(inputs({ filingStatus: 'married_joint', wagesGross: 300_000, childrenUnder17: 2 })).federal.childTaxCredit).toBe(4_400);
    // $10,000 over: $500 less.
    expect(estimateTax(inputs({ filingStatus: 'married_joint', wagesGross: 410_000, childrenUnder17: 2 })).federal.childTaxCredit).toBe(3_900);
  });

  it('uses California 2025 and 2026 tables, with HSA added back and exemption credits', () => {
    // FTB's 2025 worked example: $125,000 taxable on Schedule Y is $4,768.10, less the $307 joint credit.
    const e25 = estimateTax(inputs({ year: 2025, filingStatus: 'married_joint', state: 'CA', wagesGross: 136_412, hsa: 5_000 }));
    expect(e25.state).toMatchObject({ state: 'CA', method: 'tables', tablesYear: null, taxableIncome: 125_000, total: 4_461.1, bracketRate: 0.08 });
    expect(e25.total).toBeCloseTo(e25.federal.total + 4_461.1, 2);

    // 2026 indexed MFJ standard deduction ($11,800) and personal credit ($316).
    const e26 = estimateTax(inputs({ year: 2026, filingStatus: 'married_joint', state: 'CA', wagesGross: 136_800, hsa: 5_000 }));
    expect(e26.state).toMatchObject({ state: 'CA', method: 'tables', tablesYear: null, taxableIncome: 125_000, total: 4_274.24, bracketRate: 0.08 });
  });

  it('adds California’s 1% surcharge over $1M', () => {
    const lower = estimateTax(inputs({ year: 2025, state: 'CA', wagesGross: 1_005_706 }));
    expect(lower.state!.taxableIncome).toBe(1_000_000);
    const higher = estimateTax(inputs({ year: 2025, state: 'CA', wagesGross: 1_105_706 }));
    expect(higher.state!.total - lower.state!.total).toBeCloseTo(100_000 * (0.123 + 0.01), 2);
    expect(higher.state!.bracketRate).toBeCloseTo(0.133);
  });

  it('caps state and local taxes when itemizing', () => {
    const e = estimateTax(inputs({ filingStatus: 'married_joint', state: 'CA', wagesGross: 400_000, propertyTax: 20_000, otherItemized: 10_000 }));
    expect(e.federal.itemized).toBe(true);
    expect(e.federal.deduction).toBe(40_400 + 10_000);
  });

  it('covers all 50 US states and DC for 2025 and 2026', () => {
    expect(US_STATES).toHaveLength(51);
    for (const year of [2025, 2026]) {
      for (const { code } of US_STATES) {
        const res = estimateTax(inputs({ year, state: code, filingStatus: 'married_joint', wagesGross: 150_000, dependents: 1 }));
        expect(res.state).not.toBeNull();
        expect(res.state!.state).toBe(code);
        expect(res.state!.tablesYear).toBeNull();
        if (NO_INCOME_TAX_STATES.has(code)) {
          expect(res.state!.method).toBe('none');
          expect(res.state!.total).toBe(0);
        } else {
          expect(res.state!.method).toBe('tables');
          expect(res.state!.total).toBeGreaterThan(0);
          expect(res.state!.bracketRate).toBeGreaterThan(0);
        }
      }
    }
  });

  it('models progressive, flat, HSA-nonconforming, and surcharge states accurately', () => {
    // NY 2025 -> 2026 middle-class rate reduction.
    const ny25 = estimateTax(inputs({ year: 2025, state: 'NY', wagesGross: 100_000 })).state!;
    const ny26 = estimateTax(inputs({ year: 2026, state: 'NY', wagesGross: 100_000 })).state!;
    expect(ny25.method).toBe('tables');
    expect(ny26.total).toBeLessThan(ny25.total);

    // NJ adds HSA back to state AGI and uses personal exemptions.
    const njNoHsa = estimateTax(inputs({ state: 'NJ', wagesGross: 100_000, hsa: 0 })).state!;
    const njWithHsa = estimateTax(inputs({ state: 'NJ', wagesGross: 100_000, hsa: 4_000 })).state!;
    expect(njWithHsa.taxableIncome).toBe(njNoHsa.taxableIncome);
    expect(njWithHsa.total).toBe(njNoHsa.total);

    // MA 5% base + 4% surtax above $1,107,750 in 2026.
    const maHigh = estimateTax(inputs({ year: 2026, state: 'MA', wagesGross: 1_212_150 })).state!;
    expect(maHigh.taxableIncome).toBe(1_207_750);
    expect(maHigh.bracketRate).toBeCloseTo(0.09);
    expect(maHigh.total).toBeCloseTo(1_207_750 * 0.05 + 100_000 * 0.04, 2);

    // Flat states: IL, PA, CO, UT, NC (2025 -> 2026 cut), OH (2025 -> 2026 2.75% flat above $26,050).
    expect(estimateTax(inputs({ state: 'PA', wagesGross: 100_000 })).state).toMatchObject({ method: 'tables', taxableIncome: 100_000, total: 3_070 });
    expect(estimateTax(inputs({ state: 'IL', wagesGross: 100_000 })).state).toMatchObject({ method: 'tables', taxableIncome: 97_075 });
    expect(estimateTax(inputs({ state: 'CO', wagesGross: 100_000 })).state).toMatchObject({ method: 'tables', taxableIncome: 83_900 });
    expect(estimateTax(inputs({ state: 'UT', wagesGross: 50_000 })).state!.total).toBeLessThan(2_250);
    expect(estimateTax(inputs({ state: 'UT', wagesGross: 100_000 })).state!.total).toBe(4_500);
    expect(estimateTax(inputs({ year: 2026, state: 'NC', wagesGross: 100_000 })).state!.total).toBeLessThan(
      estimateTax(inputs({ year: 2025, state: 'NC', wagesGross: 100_000 })).state!.total,
    );
    expect(estimateTax(inputs({ year: 2026, state: 'OH', wagesGross: 200_000 })).state!.bracketRate).toBeCloseTo(0.0275);
    expect(estimateTax(inputs({ year: 2025, state: 'OH', wagesGross: 200_000 })).state!.bracketRate).toBeCloseTo(0.03125);

    // Representative progressive states: OR, MN, VA, DC.
    for (const st of ['OR', 'MN', 'VA', 'DC']) {
      expect(estimateTax(inputs({ state: st, wagesGross: 120_000 })).state).toMatchObject({ state: st, method: 'tables' });
    }

    // No-income-tax states and custom rate overrides (e.g. NYC local rate).
    expect(estimateTax(inputs({ state: 'TX', wagesGross: 100_000 })).state).toMatchObject({ method: 'none', total: 0 });
    expect(estimateTax(inputs({ state: 'WA', wagesGross: 100_000 })).state).toMatchObject({ method: 'none', total: 0 });
    expect(estimateTax(inputs({ state: 'FL', wagesGross: 100_000 })).state).toMatchObject({ method: 'none', total: 0 });
    expect(estimateTax(inputs({ state: 'NY', stateFlatRate: 9.5, wagesGross: 100_000 })).state).toMatchObject({ method: 'flat', total: 9_500 });
    expect(estimateTax(inputs({ state: 'CA', stateFlatRate: 8, wagesGross: 100_000 })).state).toMatchObject({ method: 'flat', total: 8_000 });
    expect(estimateTax(inputs({ state: null, wagesGross: 100_000 })).state).toBeNull();
  });

  it('validates US state codes on UserProfile', () => {
    const baseProfile = {
      displayName: null,
      birthYear: null,
      filingStatus: null,
      dependents: null,
      children: [],
      annualGrossIncome: null,
      annualSelfEmploymentIncome: null,
      partner: null,
      occupation: null,
      employerBenefits: null,
      goals: null,
    };
    expect(UserProfile.parse({ ...baseProfile, state: 'dc' }).state).toBe('DC');
    expect(UserProfile.safeParse({ ...baseProfile, state: 'ZZ' }).success).toBe(false);
    expect(UserProfile.safeParse({ ...baseProfile, state: 'California' }).success).toBe(false);
  });

  it('finds the combined marginal rate', () => {
    const i = inputs({ filingStatus: 'married_joint', wagesGross: 200_000, state: 'NY', stateFlatRate: 5 });
    expect(marginalRate(i)).toBeCloseTo(0.27, 3);
  });

  it('adds RSU vesting on top of W-2 cash pay', () => {
    const added = estimateTax(inputs({ wagesGross: 150_000, rsuVesting: 50_000 }));
    expect(added.income.wages).toBe(150_000);
    expect(added.income.rsuVesting).toBe(50_000);
    expect(added.federal.agi).toBe(200_000);
  });

  it('annualizes YTD deposits while clamping early-year elapsed shares', () => {
    expect(annualizeYtd(0, 0.5)).toBe(0);
    expect(annualizeYtd(-200, 0.5)).toBe(0);
    expect(annualizeYtd(50_000, 1)).toBe(50_000);
    expect(annualizeYtd(25_000, 0.5)).toBe(50_000);
    expect(annualizeYtd(5_000, 0.01)).toBe(60_000);
  });

  it('estimates gross W-2 wages from take-home paychecks across filing statuses and states', () => {
    const cases = [
      { wagesGross: 150_000, filingStatus: 'single' as const, state: 'CA', pretax401k: 20_000, hsa: 4_000, afterTaxPayroll: 0 },
      { wagesGross: 240_000, filingStatus: 'married_joint' as const, state: 'TX', pretax401k: 24_500, hsa: 8_000, afterTaxPayroll: 5_000 },
      { wagesGross: 110_000, filingStatus: 'single' as const, state: 'NY', pretax401k: 0, hsa: 0, afterTaxPayroll: 0 },
    ];
    for (const c of cases) {
      const est = estimateTax(inputs({ year: 2026, filingStatus: c.filingStatus, state: c.state, wagesGross: c.wagesGross, pretax401k: c.pretax401k, hsa: c.hsa }));
      const fica = 0.062 * Math.min(c.wagesGross, 184_500) + 0.0145 * c.wagesGross + est.federal.additionalMedicareTax;
      const takeHome = c.wagesGross - c.pretax401k - c.hsa - c.afterTaxPayroll - est.total - fica;
      const recovered = estimateGrossFromTakeHome({
        annualTakeHome: takeHome,
        year: 2026,
        filingStatus: c.filingStatus,
        state: c.state,
        stateFlatRate: null,
        dependents: 0,
        pretax401k: c.pretax401k,
        hsa: c.hsa,
        afterTaxPayroll: c.afterTaxPayroll,
      });
      expect(Math.abs(recovered - c.wagesGross)).toBeLessThanOrEqual(200);
    }
    expect(
      estimateGrossFromTakeHome({
        annualTakeHome: 0,
        year: 2026,
        filingStatus: 'single',
        state: null,
        stateFlatRate: null,
        dependents: 0,
        pretax401k: 0,
        hsa: 0,
      }),
    ).toBe(0);
  });

  it('exposes preferential income, capital gains brackets, NIIT headroom, and state bracket rooms', () => {
    const e = estimateTax(
      inputs({
        year: 2026,
        filingStatus: 'married_joint',
        state: 'CA',
        wagesGross: 120_000,
        qualifiedDividends: 10_000,
        longTermGains: 20_000,
        hsa: 8_750,
      }),
    );
    expect(e.federal.preferentialIncome).toBe(30_000);
    expect(e.federal.capitalGainsBracketRate).toBe(0.15);
    expect(e.federal.zeroRateGainRoom).toBe(0);
    expect(e.federal.fifteenRateGainRoom).toBe(613_700 - e.federal.taxableIncome);
    expect(e.federal.niitThreshold).toBe(250_000);
    expect(e.federal.niitTaxed).toBe(0);
    expect(e.federal.niitRoom).toBe(250_000 - e.federal.agi);
    expect(e.federal.capitalGainsBrackets.map((b) => [b.rate, b.taxed])).toEqual([
      [0, 98_900 - e.federal.ordinaryIncome],
      [0.15, 30_000 - (98_900 - e.federal.ordinaryIncome)],
      [0.2, 0],
    ]);

    // CA adds back HSA ($8,750), deducts $11,800 standard deduction, and lands in 8% bracket.
    expect(e.state).toMatchObject({
      state: 'CA',
      method: 'tables',
      hsaAddedBack: 8_750,
      deduction: 11_800,
      bracketRate: 0.08,
    });
    expect(e.state!.bracketRoom).toBeCloseTo(150_394 - e.state!.taxableIncome, 2);
    expect(e.state!.brackets.reduce((sum, b) => sum + b.taxed, 0)).toBeCloseTo(e.state!.taxableIncome, 2);

    // Flat state (CO), surcharge state (MA), no-tax state (TX), and custom flat rate.
    expect(estimateTax(inputs({ state: 'CO', wagesGross: 100_000 })).state).toMatchObject({
      method: 'tables',
      bracketRoom: null,
      hsaAddedBack: 0,
      surcharge: null,
    });
    expect(estimateTax(inputs({ state: 'MA', wagesGross: 200_000 })).state).toMatchObject({
      method: 'tables',
      bracketRoom: 1_107_750 - (200_000 - 4_400),
      surcharge: { rate: 0.04, from: 1_107_750 },
    });
    expect(estimateTax(inputs({ state: 'TX', wagesGross: 100_000 })).state).toMatchObject({
      method: 'none',
      bracketRoom: null,
      brackets: [],
    });
    expect(estimateTax(inputs({ state: 'NY', stateFlatRate: 9.5, wagesGross: 100_000 })).state).toMatchObject({
      method: 'flat',
      bracketRoom: null,
      brackets: [{ rate: 0.095, from: 0, upTo: null, taxed: 100_000 }],
    });
  });

  it('models capturing additional long-term vs. short-term gains accurately', () => {
    const baseInputs = inputs({
      year: 2026,
      filingStatus: 'married_joint',
      state: 'CA',
      childrenUnder17: 2,
      dependents: 2,
      wagesGross: 92_900,
      pretax401k: 30_187,
      selfEmployment: 125,
      interest: 3_298,
      qualifiedDividends: 10_915,
      ordinaryDividends: 8_127,
      longTermGains: 27_741,
      hsa: 8_750,
    });
    const base = estimateTax(baseInputs);
    expect(base.federal.taxableIncome).toBe(71_969);
    expect(base.federal.ordinaryIncome).toBe(33_313);
    expect(base.federal.preferentialIncome).toBe(38_656);
    expect(base.federal.zeroRateGainRoom).toBe(26_931);
    expect(base.federal.total).toBe(0);
    expect(base.state!.taxableIncome).toBe(101_119);
    expect(base.state!.bracketRoom).toBe(17_877);

    // Capturing the full $26,931 0% LTCG room keeps federal tax at $0 while crossing CA 6% -> 8%.
    const fillZero = estimateTax({ ...baseInputs, longTermGains: baseInputs.longTermGains + 26_931 });
    expect(fillZero.federal.total).toBe(0);
    expect(fillZero.federal.zeroRateGainRoom).toBe(0);
    expect(fillZero.state!.taxableIncome).toBe(128_050);
    expect(fillZero.state!.bracketRate).toBe(0.08);
    expect(fillZero.state!.total - base.state!.total).toBeGreaterThan(1_700);

    // Going past 0% room (+$50,000 LTCG) triggers 15% federal LTCG on spillover and absorbs unused CTC.
    const overZero = estimateTax({ ...baseInputs, longTermGains: baseInputs.longTermGains + 50_000 });
    expect(overZero.federal.capitalGainsTax).toBeCloseTo((50_000 - 26_931) * 0.15, 2);
    expect(overZero.federal.childTaxCredit).toBe(4_400);
    expect(overZero.federal.total).toBeLessThan(overZero.federal.capitalGainsTax);

    // Adding $40,000 short-term gains is taxed at 12% ordinary AND bumps existing LTCG into 15%.
    const shortTerm = estimateTax({ ...baseInputs, shortTermGains: 40_000 });
    expect(shortTerm.federal.ordinaryIncome).toBe(73_313);
    expect(shortTerm.federal.capitalGainsBrackets[1]!.taxed).toBe(13_069);
    expect(shortTerm.federal.capitalGainsTax).toBeCloseTo(13_069 * 0.15, 2);
  });
});

const A = 'acct';
const lot = (t: Partial<LotTransaction> & Pick<LotTransaction, 'date' | 'quantity' | 'amount'>): LotTransaction => ({
  accountId: A,
  securityId: 'fund',
  type: t.quantity > 0 ? 'buy' : 'sell',
  price: Math.abs(t.amount / t.quantity),
  ...t,
});

describe('replayPositions', () => {
  it('solves for the cost of shares held before the history starts', () => {
    const [r] = replayPositions(
      [lot({ date: '2026-02-01', quantity: 10, amount: 1_000 }), lot({ date: '2026-06-01', quantity: -10, amount: -1_500 })],
      [{ accountId: A, securityId: 'fund', quantity: 10, costBasis: 1_000, price: 150 }],
    );
    expect(r!.sales).toHaveLength(1);
    expect(r!.sales[0]).toMatchObject({ proceeds: 1_500, cost: 1_000, shortTerm: 0, longTerm: 500 });
    expect(r!.lots).toEqual([{ date: '2026-02-01', qty: 10 }]);
    expect(r!.rough).toBe(false);
  });

  it('averages cost across buys and calls recent shares short-term', () => {
    const [r] = replayPositions(
      [
        lot({ date: '2026-01-10', quantity: 10, amount: 1_000 }),
        lot({ date: '2026-03-01', quantity: 10, amount: 1_200 }),
        lot({ date: '2026-06-01', quantity: -15, amount: -1_800 }),
      ],
      [{ accountId: A, securityId: 'fund', quantity: 5, costBasis: 550, price: 120 }],
    );
    expect(r!.sales[0]!.cost).toBeCloseTo(1_650);
    expect(r!.sales[0]!.shortTerm).toBeCloseTo(150);
    expect(r!.sales[0]!.longTerm).toBeCloseTo(0);
  });

  it('splits a sale across long- and short-term shares in the order bought', () => {
    const [r] = replayPositions(
      [
        lot({ date: '2025-01-02', quantity: 10, amount: 1_000 }),
        lot({ date: '2026-03-01', quantity: 10, amount: 2_000 }),
        lot({ date: '2026-06-01', quantity: -15, amount: -3_000 }),
      ],
      [{ accountId: A, securityId: 'fund', quantity: 5, costBasis: 750, price: 200 }],
    );
    // Average cost $150: 15 shares cost $2,250 and sold for $3,000. 10 of the 15 were held over a year.
    expect(r!.sales[0]!.longTerm).toBeCloseTo(500);
    expect(r!.sales[0]!.shortTerm).toBeCloseTo(250);
  });

  it('prices shares that arrive without a cost at a nearby trade', () => {
    const [r] = replayPositions(
      [
        { accountId: A, securityId: 'fund', date: '2026-02-01', type: 'transfer', quantity: 10, price: 0, amount: 0 },
        lot({ date: '2026-02-03', quantity: -10, amount: -1_050 }),
      ],
      [],
    );
    expect(r!.sales[0]!.cost).toBeCloseTo(1_050);
  });

  it('flags a position whose transactions don’t add up', () => {
    const [r] = replayPositions([lot({ date: '2026-05-01', quantity: -10, amount: -500 })], []);
    // Ten shares from before the history, all sold, with no cost basis left to solve from.
    expect(r!.rough).toBe(true);
    expect(r!.sales[0]).toMatchObject({ proceeds: 500, cost: 500 });
  });

  it('uses verified Specific-ID basis so subsequent unverified sales stay accurate, and detects basisMismatch', () => {
    // Bought 100 @ $100 ($10,000) and 100 @ $200 ($20,000); sold 100 @ $180 from the $200 lot.
    const baseTxns = [
      lot({ date: '2026-01-10', quantity: 100, amount: 10_000 }),
      lot({ date: '2026-02-10', quantity: 100, amount: 20_000 }),
      lot({ date: '2026-06-15', quantity: -100, amount: -18_000 }),
    ];
    const remainingHolding = [{ accountId: A, securityId: 'fund', quantity: 100, costBasis: 10_000, price: 180 }];

    // Without CSV verification: average cost removes $15,000 (leaving $15,000 != $10,000) -> basisMismatch!
    const [unverified] = replayPositions(baseTxns, remainingHolding);
    expect(unverified!.basisMismatch).toBe(true);
    expect(unverified!.rough).toBe(true);
    expect(unverified!.sales[0]).toMatchObject({ cost: 15_000, shortTerm: 3_000, verified: false });

    // With CSV verification on the Specific-ID $20,000 lot: exact -$2,000 loss and remaining basis = $10,000!
    const verifiedFirstSell = baseTxns.map((t, i) =>
      i === 2
        ? {
            ...t,
            verified: { proceeds: 18_000, costBasis: 20_000, shortTerm: -2_000, longTerm: 0, broker: 'fidelity' as const, lotCount: 2 },
          }
        : t,
    );
    const [verified] = replayPositions(verifiedFirstSell, remainingHolding);
    expect(verified!.basisMismatch).toBe(false);
    expect(verified!.rough).toBe(false);
    expect(verified!.sales[0]).toMatchObject({ cost: 20_000, shortTerm: -2_000, verified: true, lotCount: 2 });

    // Subsequent unverified sale of 50 shares after CSV upload uses the remaining $100/sh basis ($5,000)!
    const withFollowUp = [
      ...verifiedFirstSell,
      lot({ date: '2026-11-20', quantity: -50, amount: -9_500 }),
    ];
    const [hybrid] = replayPositions(withFollowUp, [{ accountId: A, securityId: 'fund', quantity: 50, costBasis: 5_000, price: 190 }]);
    expect(hybrid!.basisMismatch).toBe(false);
    expect(hybrid!.sales[1]).toMatchObject({ proceeds: 9_500, cost: 5_000, shortTerm: 4_500, verified: false });
  });

  it('solves startCost cleanly when startQty > 0 includes a verified sale', () => {
    const [r] = replayPositions(
      [
        lot({ date: '2026-02-01', quantity: 10, amount: 2_000 }),
        {
          ...lot({ date: '2026-06-01', quantity: -10, amount: -1_800 }),
          verified: { proceeds: 1_800, costBasis: 2_000, shortTerm: -200, longTerm: 0, broker: 'schwab', lotCount: 1 },
        },
      ],
      [{ accountId: A, securityId: 'fund', quantity: 10, costBasis: 1_000, price: 180 }],
    );
    expect(r!.basisMismatch).toBe(false);
    expect(r!.rough).toBe(false);
    expect(r!.sales[0]).toMatchObject({ proceeds: 1_800, cost: 2_000, shortTerm: -200, verified: true });
  });
});

describe('matchVerifiedSalesToPlaid', () => {
  it('groups multi-lot rows, matches across T+1..T+3 settlement, normalizes ticker punctuation, and preserves unmatched sales', () => {
    const secMap = new Map([
      ['s-brk', { id: 's-brk', ticker: 'BRK/B', name: 'Berkshire', type: 'equity' }],
      ['s-vti', { id: 's-vti', ticker: 'VTI', name: 'Total Stock', type: 'etf' }],
    ]);
    const plaidTxns: LotTransaction[] = [
      // Partial fills on Plaid settlement date (Dec 29 trade -> Jan 2 settlement across New Year weekend!).
      { accountId: A, securityId: 's-brk', date: '2027-01-02', type: 'sell', quantity: -6, price: 400, amount: -2_400 },
      { accountId: A, securityId: 's-brk', date: '2027-01-02', type: 'sell', quantity: -4, price: 400, amount: -1_600 },
      // Split settlement across 2 Plaid days for VTI (10 shares sold Nov 12 -> 4 on Nov 13, 6 on Nov 14).
      { accountId: A, securityId: 's-vti', date: '2026-11-13', type: 'sell', quantity: -4, price: 250, amount: -1_000 },
      { accountId: A, securityId: 's-vti', date: '2026-11-14', type: 'sell', quantity: -6, price: 250, amount: -1_500 },
    ];
    const groups = groupVerifiedLots([
      // Two lots on Dec 29 using dot notation BRK.B
      {
        accountId: A,
        accountMask: '1234',
        symbol: 'BRK.B',
        securityName: 'Berkshire Hathaway',
        quantity: 6,
        dateSold: '2026-12-29',
        proceeds: 2_400,
        costBasis: 1_800,
        shortTermGain: 0,
        longTermGain: 600,
        broker: 'fidelity',
      },
      {
        accountId: A,
        accountMask: '1234',
        symbol: 'BRK.B',
        securityName: 'Berkshire Hathaway',
        quantity: 4,
        dateSold: '2026-12-29',
        proceeds: 1_600,
        costBasis: 1_400,
        shortTermGain: 200,
        longTermGain: 0,
        broker: 'fidelity',
      },
      // VTI split-settled sale
      {
        accountId: A,
        accountMask: '1234',
        symbol: 'VTI',
        securityName: 'VTI',
        quantity: 10,
        dateSold: '2026-11-12',
        proceeds: 2_500,
        costBasis: 2_200,
        shortTermGain: 300,
        longTermGain: 0,
        broker: 'fidelity',
      },
      // Unlinked broker account sale
      {
        accountId: null,
        accountMask: '9999',
        symbol: 'VXUS',
        securityName: 'VXUS',
        quantity: 20,
        dateSold: '2026-08-01',
        proceeds: 1_400,
        costBasis: 1_600,
        shortTermGain: -200,
        longTermGain: 0,
        broker: 'schwab',
      },
    ]);

    const { annotatedTxns, matchedGroupKeys, unmatchedVerifiedGroups } = matchVerifiedSalesToPlaid(plaidTxns, secMap, groups);
    expect(matchedGroupKeys.size).toBe(2);
    expect(unmatchedVerifiedGroups).toHaveLength(1);
    expect(unmatchedVerifiedGroups[0]!.symbol).toBe('VXUS');

    // Replay preserves Dec 29 trade date on BRK/B despite Jan 2 settlement!
    const replays = replayPositions(annotatedTxns, []);
    const brkReplay = replays.find((r) => r.securityId === 's-brk')!;
    expect(brkReplay.sales.every((s) => s.date === '2026-12-29' && s.verified)).toBe(true);
    expect(brkReplay.sales.reduce((s, x) => s + x.cost, 0)).toBeCloseTo(3_200);
    expect(brkReplay.sales.reduce((s, x) => s + x.longTerm, 0)).toBeCloseTo(600);
    expect(brkReplay.sales.reduce((s, x) => s + x.shortTerm, 0)).toBeCloseTo(200);

    const vtiReplay = replays.find((r) => r.securityId === 's-vti')!;
    expect(vtiReplay.sales.reduce((s, x) => s + x.cost, 0)).toBeCloseTo(2_200);
    expect(vtiReplay.sales.reduce((s, x) => s + x.shortTerm, 0)).toBeCloseTo(300);
  });

  it('merges standalone wash-sale lots and matches CUSIP or missing-ticker securities in Pass 3', () => {
    const A = 'acc-vg';
    const secMap = new Map([
      ['s-vti', { id: 's-vti', ticker: 'VTI', name: 'VTI', type: 'etf' }],
      ['s-missing', { id: 's-missing', ticker: null, name: 'Unnamed Fund', type: 'mutual fund' }],
      ['s-other', { id: 's-other', ticker: null, name: 'Other Unnamed Fund', type: 'mutual fund' }],
      ['s-aapl', { id: 's-aapl', ticker: 'AAPL', name: 'Apple', type: 'equity' }],
    ]);
    const plaidTxns: LotTransaction[] = [
      { accountId: A, securityId: 's-vti', date: '2026-10-16', type: 'sell', quantity: -10, price: 150, amount: -1_500 },
      { accountId: A, securityId: 's-missing', date: '2026-11-05', type: 'sell', quantity: -25, price: 40, amount: -1_000 },
      { accountId: A, securityId: 's-other', date: '2026-11-05', type: 'sell', quantity: -50, price: 40, amount: -2_000 },
      { accountId: A, securityId: 's-aapl', date: '2026-11-10', type: 'sell', quantity: -10, price: 200, amount: -2_000 },
    ];
    const groups = groupVerifiedLots([
      // Closed sale + standalone wash-sale adjustment row on same date/symbol (Pass 1)
      {
        accountId: A,
        accountMask: '3344',
        symbol: 'VTI',
        securityName: 'VTI',
        quantity: 10,
        dateSold: '2026-10-15',
        proceeds: 1_500,
        costBasis: 2_000,
        shortTermGain: 0,
        longTermGain: -500,
        broker: 'vanguard',
      },
      {
        accountId: A,
        accountMask: '3344',
        symbol: 'VTI',
        securityName: 'VTI',
        quantity: 0,
        dateSold: '2026-10-15',
        proceeds: 0,
        costBasis: 0,
        shortTermGain: 0,
        longTermGain: 125.5,
        broker: 'vanguard',
      },
      // CUSIP in CSV matching Plaid security with null ticker on tight qty AND proceeds (Pass 3)
      {
        accountId: A,
        accountMask: '3344',
        symbol: '922908769',
        securityName: 'Unnamed Fund',
        quantity: 25,
        dateSold: '2026-11-04',
        proceeds: 1_000,
        costBasis: 800,
        shortTermGain: 0,
        longTermGain: 200,
        broker: 'vanguard',
      },
      // Same qty as s-other (50) but wrong proceeds -> must NOT match s-other in Pass 3
      {
        accountId: A,
        accountMask: '3344',
        symbol: '111222333',
        securityName: 'Mismatched Proceeds Fund',
        quantity: 50,
        dateSold: '2026-11-04',
        proceeds: 1_500,
        costBasis: 1_400,
        shortTermGain: 100,
        longTermGain: 0,
        broker: 'vanguard',
      },
      // Two distinct standard tickers (CSV MSFT vs Plaid AAPL) with same date, qty, and proceeds -> must NOT match
      {
        accountId: A,
        accountMask: '3344',
        symbol: 'MSFT',
        securityName: 'Microsoft',
        quantity: 10,
        dateSold: '2026-11-10',
        proceeds: 2_000,
        costBasis: 1_500,
        shortTermGain: 0,
        longTermGain: 500,
        broker: 'vanguard',
      },
    ]);

    const { annotatedTxns, matchedGroupKeys, unmatchedVerifiedGroups } = matchVerifiedSalesToPlaid(plaidTxns, secMap, groups);
    expect(matchedGroupKeys.size).toBe(2);
    expect(unmatchedVerifiedGroups).toHaveLength(2);
    expect(unmatchedVerifiedGroups.map((u) => u.symbol)).toEqual(['111222333', 'MSFT']);

    const replays = replayPositions(annotatedTxns, []);
    const vtiReplay = replays.find((r) => r.securityId === 's-vti')!;
    expect(vtiReplay.sales[0]).toMatchObject({ verified: true, quantity: 10, proceeds: 1_500, cost: 2_000 });
    expect(vtiReplay.sales[0]!.longTerm).toBeCloseTo(-374.5);

    const missingReplay = replays.find((r) => r.securityId === 's-missing')!;
    expect(missingReplay.sales[0]).toMatchObject({ verified: true, cost: 800, longTerm: 200 });

    const otherReplay = replays.find((r) => r.securityId === 's-other')!;
    expect(otherReplay.sales[0]!.verified).toBe(false);

    const aaplReplay = replays.find((r) => r.securityId === 's-aapl')!;
    expect(aaplReplay.sales[0]!.verified).toBe(false);
  });
});

describe('investment income helpers', () => {
  it('counts the stock part of a fund as qualified, apart from REITs', () => {
    const profile = { category: 'Balanced', assetClasses: { us_stocks: 0.6, bonds: 0.4 }, sectors: { real_estate: 0.1 }, regions: {}, bondTypes: {} };
    expect(qualifiedShare('etf', profile)).toBeCloseTo(0.54);
    expect(qualifiedShare('fixed income', null)).toBe(0);
    expect(qualifiedShare('equity', null)).toBe(1);
  });

  it('projects the year from last year’s pattern, or straight-line without one', () => {
    expect(projectYear(1_000, 900, 3_000, 0.5, true)).toBe(3_100);
    expect(projectYear(1_000, 0, 0, 0.5, false)).toBe(2_000);
    expect(projectYear(1_000, 900, 3_000, 1, true)).toBe(1_000);
  });
});

const DETECTED: TaxPlan['detected'] = {
  paychecks: 0,
  projectedPaychecks: 0,
  estimatedGrossWages: 0,
  contractorDeposits: 0,
  projectedContractorDeposits: 0,
  interest: 0,
  ordinaryDividends: 0,
  qualifiedDividends: 0,
  capitalGainDistributions: 0,
  realizedShortTerm: 0,
  realizedLongTerm: 0,
  realizedRough: false,
  sales: 0,
  verifiedSales: 0,
  estimatedSales: 0,
  basisMismatch: false,
  k401Contributions: 0,
  k401Accounts: 0,
  roth401kContributions: 0,
  k457bContributions: 0,
  k457bAccounts: 0,
  hsaContributions: 0,
  hsaAccount: false,
  iraContributions: 0,
  rothContributions: 0,
  traditionalIraBalance: 0,
  pretaxRetirementBalance: 0,
  has529: false,
  rsuVestedYtd: 0,
  rsuScheduledRemaining: 0,
  rsuWithheldYtd: 0,
  rsuProjectedWithholdingRemaining: 0,
  rsuWithholdingGap: 0,
  rsuZeroBasisTickers: [],
};

function suggest(i: TaxInputs, over: Partial<SuggestionContext> = {}) {
  const base = estimateTax(i);
  return buildSuggestions({
    inputs: i,
    base,
    marginal: marginalRate(i, base),
    settings: EMPTY_TAX_SETTINGS,
    detected: DETECTED,
    harvest: [],
    age: 40,
    balanceDue: null,
    ...over,
  });
}

const candidate = (over: Partial<HarvestCandidate>): HarvestCandidate => ({
  accountName: 'Brokerage',
  accountOfficialName: null,
  institutionName: null,
  accountMask: null,
  ticker: 'VXUS',
  name: null,
  value: 5_000,
  costBasis: 10_000,
  gain: -5_000,
  shortTermShare: 0,
  recentPurchase: null,
  recentVest: null,
  upcomingVest: null,
  ...over,
});

describe('buildSuggestions', () => {
  it('prices a loss harvest against this year’s gains', () => {
    const s = suggest(inputs({ wagesGross: 100_000, longTermGains: 10_000 }), { harvest: [candidate({})] });
    const harvest = s.find((x) => x.id === 'harvest-losses');
    expect(harvest?.impact).toBe(750);
  });

  it('warns about wash sales for recent purchases', () => {
    const s = suggest(inputs({ wagesGross: 100_000 }), { harvest: [candidate({ recentPurchase: '2026-10-20' })] });
    expect(s.find((x) => x.id === 'harvest-losses')?.detail).toMatch(/wash sale/);
  });

  it('uses the $1,500 MFS cap and notes when already at the ordinary-income loss cap', () => {
    const mfs = suggest(inputs({ filingStatus: 'married_separate', wagesGross: 100_000 }), { harvest: [candidate({})] });
    expect(mfs.find((x) => x.id === 'harvest-losses')?.detail).toContain('$1,500');

    const capped = suggest(inputs({ wagesGross: 100_000, shortTermGains: -5_000 }), { harvest: [candidate({})] });
    const harvest = capped.find((x) => x.id === 'harvest-losses');
    expect(harvest?.impact).toBe(0);
    expect(harvest?.detail).toContain('already reached the $3,000 annual deduction');
    expect(harvest?.detail).toContain('carry forward');
  });

  it('points high earners to a backdoor Roth and warns about pro-rata', () => {
    const i = inputs({ filingStatus: 'married_joint', wagesGross: 400_000 });
    expect(suggest(i).find((x) => x.id === 'backdoor-roth')?.kind).toBe('save');
    const warned = suggest(i, { detected: { ...DETECTED, traditionalIraBalance: 50_000 } }).find((x) => x.id === 'backdoor-roth');
    expect(warned?.kind).toBe('warning');
    expect(warned?.detail).toMatch(/\$50,000/);
  });

  it('suggests a direct Roth IRA under the income limit', () => {
    const s = suggest(inputs({ wagesGross: 80_000 }));
    expect(s.find((x) => x.id === 'roth-ira')?.title).toMatch(/\$7,500/);
    expect(s.some((x) => x.id === 'backdoor-roth')).toBe(false);
  });

  it('prices the 401(k) room left and counts Roth 401(k) deferrals against the shared cap', () => {
    const i = inputs({ wagesGross: 150_000, pretax401k: 10_000 });
    const k = suggest(i, { detected: { ...DETECTED, k401Accounts: 1 } }).find((x) => x.id === '401k');
    expect(k?.title).toMatch(/\$14,500/);
    expect(k?.impact).toBe(Math.round(estimateTax(i).total - estimateTax({ ...i, pretax401k: 24_500 }).total));
    expect(suggest(i).some((x) => x.id === '401k')).toBe(false);

    // Pre-tax $10k + Roth 401(k) $14.5k = $24.5k (full 2026 cap -> no room left).
    const maxed = suggest(i, { detected: { ...DETECTED, k401Accounts: 1, roth401kContributions: 14_500 } });
    expect(maxed.some((x) => x.id === '401k')).toBe(false);
  });

  it('tracks governmental 457(b) headroom separately from 401(k)/403(b)', () => {
    const i = inputs({ wagesGross: 200_000, pretax401k: 24_500 });
    const s = suggest(i, { detected: { ...DETECTED, k401Accounts: 1, k457bAccounts: 1, k457bContributions: 5_000 } });
    expect(s.some((x) => x.id === '401k')).toBe(false);
    const k457 = s.find((x) => x.id === '457b');
    expect(k457?.title).toMatch(/\$19,500/);
    expect(k457?.detail).toContain('stacks on top');
    expect(k457?.impact).toBeGreaterThan(0);
  });

  it('puts an underpayment warning first and finds room for 0% gains', () => {
    const s = suggest(inputs({ filingStatus: 'married_joint', wagesGross: 80_000 }), { balanceDue: 5_000 });
    expect(s[0]?.id).toBe('underpayment');
    expect(s.some((x) => x.id === 'harvest-gains')).toBe(true);
  });

  it('offers a SEP IRA or solo 401(k) for self-employment income', () => {
    const s = suggest(inputs({ wagesGross: 200_000, selfEmployment: 100_000 }));
    expect(s.find((x) => x.id === 'self-employed-retirement')?.impact).toBeGreaterThan(0);
  });

  it('warns on RSU withholding shortfall, zero cost basis, and ±30d RSU wash sales', () => {
    const s = suggest(inputs({ wagesGross: 200_000, rsuVesting: 100_000 }), {
      detected: {
        ...DETECTED,
        rsuVestedYtd: 50_000,
        rsuScheduledRemaining: 50_000,
        rsuWithheldYtd: 11_000,
        rsuProjectedWithholdingRemaining: 11_000,
        rsuWithholdingGap: 12_000,
        rsuZeroBasisTickers: ['ACME'],
      },
      harvest: [candidate({ ticker: 'ACME', recentVest: '2026-10-15' }), candidate({ ticker: 'MSFT', upcomingVest: '2026-11-20' })],
    });
    expect(s.find((x) => x.id === 'rsu-withholding-gap')?.kind).toBe('warning');
    expect(s.find((x) => x.id === 'rsu-cost-basis')?.detail).toContain('ACME');
    expect(s.find((x) => x.id === 'harvest-losses')?.detail).toContain('including an RSU vest');
  });

  it('notes HSA state taxation only for nonconforming states (CA and NJ)', () => {
    const withHsa = { settings: { ...EMPTY_TAX_SETTINGS, hsaCoverage: 'self' as const } };
    const caHsa = suggest(inputs({ state: 'CA', wagesGross: 120_000 }), withHsa).find((x) => x.id === 'hsa');
    const njHsa = suggest(inputs({ state: 'NJ', wagesGross: 120_000 }), withHsa).find((x) => x.id === 'hsa');
    const nyHsa = suggest(inputs({ state: 'NY', wagesGross: 120_000 }), withHsa).find((x) => x.id === 'hsa');
    expect(caHsa?.detail).toContain('California taxes them');
    expect(njHsa?.detail).toContain('New Jersey taxes them');
    expect(nyHsa?.detail).not.toContain('taxes them');
  });
});

function checklist(i: TaxInputs, over: Partial<Parameters<typeof buildChecklist>[0]> = {}) {
  const base = estimateTax(i);
  const ctx = {
    inputs: i,
    base,
    marginal: marginalRate(i, base),
    settings: EMPTY_TAX_SETTINGS,
    detected: DETECTED,
    harvest: [],
    age: 40,
    balanceDue: null,
    today: '2026-11-02',
    done: new Set<string>(),
    employerBenefits: null,
    ...over,
  };
  return buildChecklist({ ...ctx, suggestions: over.suggestions ?? buildSuggestions(ctx) });
}

describe('buildChecklist', () => {
  it('moves weekend deadlines to a business day', () => {
    expect(businessDay('2027-01-15', 'forward')).toBe('2027-01-15');
    expect(businessDay('2028-04-15', 'forward')).toBe('2028-04-17');
    expect(businessDay('2027-12-31', 'back')).toBe('2027-12-31');
    expect(businessDay('2028-12-31', 'back')).toBe('2028-12-29');
  });

  it('counts semi-monthly paychecks payroll can still change', () => {
    // From Nov 2, a change lands from Nov 16: Nov 30, Dec 15, Dec 31.
    expect(paychecksLeft(2026, '2026-11-02')).toBe(3);
    expect(paychecksLeft(2026, '2026-12-20')).toBe(0);
  });

  it('dates the suggestions and sorts soonest first', () => {
    const i = inputs({ wagesGross: 150_000, pretax401k: 10_000, longTermGains: 10_000 });
    const c = checklist(i, { detected: { ...DETECTED, k401Accounts: 1 }, harvest: [candidate({})] });
    const harvest = c.find((x) => x.id === 'harvest-losses');
    expect(harvest?.due).toBe('2026-12-31');
    expect(harvest?.impact).toBe(750);
    const k = c.find((x) => x.id === '401k');
    expect(k?.detail).toMatch(/3 semi-monthly paychecks/);
    expect(k?.detail).toMatch(/\$4,833 each/);
    expect(c.find((x) => x.id === 'roth-ira')?.due).toBe('2027-04-15');
    expect(c.map((x) => x.due)).toEqual([...c.map((x) => x.due)].sort());
    expect(c.some((x) => x.id === 'fsa' && x.general)).toBe(true);
  });

  it('puts a Q4 estimate on Jan 15 when tax is owed', () => {
    const c = checklist(inputs({ wagesGross: 150_000 }), { balanceDue: 4_000 });
    const q4 = c.find((x) => x.id === 'q4-estimate');
    expect(q4?.due).toBe('2027-01-15');
    expect(q4?.title).toMatch(/\$4,000/);
    expect(c.some((x) => x.id === 'withholding-check')).toBe(false);
    expect(checklist(inputs({ wagesGross: 150_000 })).some((x) => x.id === 'withholding-check')).toBe(true);
  });

  it('suggests bunching gifts when itemized deductions fall a little short', () => {
    const i = inputs({ filingStatus: 'married_joint', wagesGross: 250_000, propertyTax: 12_000, otherItemized: 8_000 });
    const charity = checklist(i).find((x) => x.id === 'charity');
    expect(charity?.title).toMatch(/Bunch gifts/);
    const itemizing = checklist({ ...i, otherItemized: 30_000 }).find((x) => x.id === 'charity');
    expect(itemizing?.title).toMatch(/each \$1,000 saves/);
  });

  it('keeps ticks and drops what has passed', () => {
    const i = inputs({ wagesGross: 150_000 });
    expect(checklist(i, { done: new Set(['fsa']) }).find((x) => x.id === 'fsa')?.done).toBe(true);
    const january = checklist(i, { today: '2027-01-10', balanceDue: 4_000 });
    expect(january.some((x) => x.due < '2027-01-10')).toBe(false);
    expect(january.some((x) => x.id === 'q4-estimate')).toBe(true);
  });

  it('reminds people at their SECURE 2.0 RMD age (73 vs 75) and includes workplace pre-tax balances', () => {
    const c = checklist(inputs({ wagesGross: 80_000 }), {
      age: 75,
      birthYear: 1951,
      detected: { ...DETECTED, traditionalIraBalance: 300_000, pretaxRetirementBalance: 300_000 },
    });
    const rmd = c.find((x) => x.id === 'rmd');
    expect(rmd?.due).toBe('2026-12-31');
    expect(rmd?.title).toMatch(/\$12,195/); // 300k / 24.6
    expect(c.find((x) => x.id === 'charity')?.detail).toMatch(/qualified charitable distribution/);

    // Born 1960 -> RMD starts at 75, not 73.
    const born1960At73 = checklist(inputs({ year: 2033, wagesGross: 80_000 }), {
      today: '2033-06-01',
      age: 73,
      birthYear: 1960,
      detected: { ...DETECTED, pretaxRetirementBalance: 500_000 },
    });
    expect(born1960At73.some((x) => x.id === 'rmd')).toBe(false);

    // Workplace 401(k) balance triggers RMD even when traditionalIraBalance is 0.
    const workplaceOnly = checklist(inputs({ wagesGross: 80_000 }), {
      age: 73,
      birthYear: 1953,
      detected: { ...DETECTED, pretaxRetirementBalance: 530_000 },
    });
    expect(workplaceOnly.find((x) => x.id === 'rmd')?.title).toMatch(/\$20,000/); // 530k / 26.5
  });
});

describe('tax gain simulator explanations and presets', () => {
  const userScenarioInputs = inputs({
    year: 2026,
    filingStatus: 'married_joint',
    state: 'CA',
    wagesGross: 300_000,
    shortTermGains: -4_000,
    longTermGains: -6_000,
    shortTermLossCarryforward: 5_000,
    longTermLossCarryforward: 7_000,
  });

  it('includes ordinary-rate, LTCG, NIIT, CA, and loss absorption bullets matching federal delta when both sliders exceed carryforward', () => {
    const baseEst = estimateTax(userScenarioInputs);
    const extraLT = 19_000;
    const extraST = 19_000;
    const simEst = estimateTax({
      ...userScenarioInputs,
      longTermGains: userScenarioInputs.longTermGains + extraLT,
      shortTermGains: userScenarioInputs.shortTermGains + extraST,
    });

    expect(baseEst.income).toMatchObject({
      shortTermGains: -9_000,
      longTermGains: -13_000,
      capitalLossDeduction: 3_000,
      capitalLossCarryforward: 19_000,
      shortTermLossCarryforwardOut: 6_000,
      longTermLossCarryforwardOut: 13_000,
    });
    expect(simEst.federal.total - baseEst.federal.total).toBe(4_628);
    expect((simEst.state?.total ?? 0) - (baseEst.state?.total ?? 0)).toBe(1_767);

    const bullets = buildTaxSimulationBullets({
      extraLT,
      extraST,
      baseEst,
      simEst,
      calcInputs: userScenarioInputs,
    });

    expect(bullets).toEqual([
      'Offset by $22,000 of capital losses & carryforwards ($9,000 ST · $13,000 LT), leaving $10,000 net ST gain and $6,000 net LT gain.',
      'Also removes your $3,000 ordinary-income capital loss deduction (because you no longer have a net capital loss).',
      'Ordinary income rates ($10,000 net ST gain + $3,000 lost loss deduction): $13,000 in 24% (+$3,120).',
      'Long-term gains (LTCG tiers): $6,000 at 15% (+$900).',
      '3.8% Net Investment Income Tax (NIIT): adds $608 (3.8% on $16,000 above $250,000 MAGI).',
      'CA brackets (all gains taxed as ordinary): $19,000 in 9.3% (+$1,767).',
    ]);
  });

  it('explains single-slider carryforward absorption with $3,000 ordinary deduction kept intact', () => {
    const baseEst = estimateTax(userScenarioInputs);
    const extraLT = 19_000;
    const extraST = 0;
    const simEst = estimateTax({
      ...userScenarioInputs,
      longTermGains: userScenarioInputs.longTermGains + extraLT,
    });

    expect(simEst.federal.total - baseEst.federal.total).toBe(0);
    const bullets = buildTaxSimulationBullets({
      extraLT,
      extraST,
      baseEst,
      simEst,
      calcInputs: userScenarioInputs,
    });

    expect(bullets).toEqual([
      'Offset by $19,000 of capital losses & carryforwards ($6,000 ST · $13,000 LT), leaving $0 net taxable capital gains (your $3,000 ordinary-income deduction stays intact).',
    ]);
  });

  it('reports remaining ST and LT carryforward after partial absorption', () => {
    const baseEst = estimateTax(userScenarioInputs);
    const extraLT = 10_000;
    const extraST = 0;
    const simEst = estimateTax({
      ...userScenarioInputs,
      longTermGains: userScenarioInputs.longTermGains + extraLT,
    });

    const bullets = buildTaxSimulationBullets({
      extraLT,
      extraST,
      baseEst,
      simEst,
      calcInputs: userScenarioInputs,
    });

    expect(bullets).toEqual([
      'Offset by $10,000 of capital losses & carryforwards ($10,000 LT), leaving $0 net taxable capital gains (your $3,000 ordinary-income deduction stays intact).',
      '$9,000 of capital loss still carries forward to 2027 ($6,000 ST · $3,000 LT).',
    ]);
  });

  it('shows lost ordinary-income deduction bullet when LT gains wipe out a $3,000 loss with $0 carryforward', () => {
    const baseInputs = inputs({
      year: 2026,
      filingStatus: 'married_joint',
      wagesGross: 300_000,
      longTermGains: -3_000,
    });
    const baseEst = estimateTax(baseInputs);
    const extraLT = 10_000;
    const simEst = estimateTax({
      ...baseInputs,
      longTermGains: baseInputs.longTermGains + extraLT,
    });

    // $3,000 ordinary at 24% (+$720) + $7,000 LTCG at 15% (+$1,050) + $7,000 NIIT at 3.8% (+$266) = $2,036
    expect(simEst.federal.total - baseEst.federal.total).toBe(2_036);

    const bullets = buildTaxSimulationBullets({
      extraLT,
      extraST: 0,
      baseEst,
      simEst,
      calcInputs: baseInputs,
    });

    expect(bullets).toEqual([
      'Offset by $3,000 of existing capital losses ($3,000 LT), leaving $7,000 net LT gain.',
      'Also removes your $3,000 ordinary-income capital loss deduction (because you no longer have a net capital loss).',
      'Lost capital-loss deduction (ordinary rates): $3,000 in 24% (+$720).',
      'Long-term gains (LTCG tiers): $7,000 at 15% (+$1,050).',
      '3.8% Net Investment Income Tax (NIIT): adds $266 (3.8% on $7,000 above $250,000 MAGI).',
    ]);
  });

  it('explains cross-netting bucket-swaps accurately when adding ST gains frees LT gains or adding LT gains exposes ST gains', () => {
    // Case A: -$2,000 ST + +$5,000 LT, add $2,000 ST -> frees $2,000 LT into LTCG rates.
    const stLossBase = inputs({
      year: 2026,
      filingStatus: 'married_joint',
      wagesGross: 250_000,
      shortTermGains: -2_000,
      longTermGains: 5_000,
    });
    const stBaseEst = estimateTax(stLossBase);
    const stSimEst = estimateTax({ ...stLossBase, shortTermGains: stLossBase.shortTermGains + 2_000 });
    expect(stSimEst.federal.total - stBaseEst.federal.total).toBe(376); // $2,000 * (15% + 3.8%)
    expect(
      buildTaxSimulationBullets({
        extraLT: 0,
        extraST: 2_000,
        baseEst: stBaseEst,
        simEst: stSimEst,
        calcInputs: stLossBase,
      }),
    ).toEqual([
      'Existing short-term losses absorb $2,000 of your added short-term gains first, freeing $2,000 of your long-term gains to be taxed at lower LTCG rates instead of ordinary rates.',
      'Long-term gains (LTCG tiers): $2,000 at 15% (+$300).',
      '3.8% Net Investment Income Tax (NIIT): adds $76 (3.8% on $2,000 above $250,000 MAGI).',
    ]);

    // Case B: +$5,000 ST + -$2,000 LT, add $2,000 LT -> exposes $2,000 ST to ordinary rates.
    const ltLossBase = inputs({
      year: 2026,
      filingStatus: 'married_joint',
      wagesGross: 250_000,
      shortTermGains: 5_000,
      longTermGains: -2_000,
    });
    const ltBaseEst = estimateTax(ltLossBase);
    const ltSimEst = estimateTax({ ...ltLossBase, longTermGains: ltLossBase.longTermGains + 2_000 });
    expect(ltSimEst.federal.total - ltBaseEst.federal.total).toBe(556); // $2,000 * (24% + 3.8%)
    expect(
      buildTaxSimulationBullets({
        extraLT: 2_000,
        extraST: 0,
        baseEst: ltBaseEst,
        simEst: ltSimEst,
        calcInputs: ltLossBase,
      }),
    ).toEqual([
      'Existing long-term losses absorb $2,000 of your added long-term gains first, stopping them from offsetting $2,000 of your short-term gains (which are now taxed at ordinary rates).',
      'Short-term gains (ordinary rates): $2,000 in 24% (+$480).',
      '3.8% Net Investment Income Tax (NIIT): adds $76 (3.8% on $2,000 above $250,000 MAGI).',
    ]);
  });

  it('shares the carryforward preset buffer across both LT and ST preset builders', () => {
    const common = {
      lossCarryforward: 19_000,
      zeroRoom: 0,
      niitRoom: 0,
      ordRoom: 150_000,
      ordRate: 0.24,
      prefIncome: 0,
      stateCode: 'CA',
      stateRate: 0.093,
      stateRoom: 300_000,
    };

    const ltAtZero = computeLtPresets({ ...common, otherExtraST: 0 });
    const stAtZero = computeStPresets({ ...common, otherExtraLT: 0 });
    expect(ltAtZero.some((p) => p.label === 'Absorb carryforward · $19K' && p.amount === 19_000)).toBe(true);
    expect(stAtZero.some((p) => p.label === 'Absorb carryforward · $19K' && p.amount === 19_000)).toBe(true);

    // Selecting $19K on LT leaves $0 buffer for ST, while LT retains its own preset.
    const ltAfter19k = computeLtPresets({ ...common, otherExtraST: 0 });
    const stAfter19kLt = computeStPresets({ ...common, otherExtraLT: 19_000 });
    expect(ltAfter19k.some((p) => p.label.startsWith('Absorb'))).toBe(true);
    expect(stAfter19kLt.some((p) => p.label.startsWith('Absorb'))).toBe(false);

    // Selecting $10K on LT offers remaining $9K on ST.
    const stAfter10kLt = computeStPresets({ ...common, otherExtraLT: 10_000 });
    expect(stAfter10kLt.some((p) => p.label === 'Absorb remaining · $9K' && p.amount === 9_000)).toBe(true);
  });
});

describe('summarizeRealizedSalesByAccount & formatRealizedAccountsSummary', () => {
  const makeSale = (over: Partial<RealizedSaleItem>): RealizedSaleItem => ({
    accountId: '00000000-0000-0000-0000-000000000001',
    accountName: 'Brokerage',
    accountOfficialName: null,
    institutionName: 'Vanguard',
    accountMask: '1234',
    ticker: 'VTI',
    name: 'Vanguard Total Stock',
    date: '2026-06-01',
    quantity: 10,
    proceeds: 2_500,
    costBasis: 2_000,
    shortTerm: 0,
    longTerm: 500,
    gain: 500,
    source: 'estimated',
    matchedPlaid: true,
    broker: null,
    lotCount: 0,
    rough: false,
    ...over,
  });

  it('summarizes and formats 0, 1, 2, 3, and 4+ accounts cleanly', () => {
    expect(summarizeRealizedSalesByAccount([])).toEqual([]);
    expect(formatRealizedAccountsSummary([])).toBe('');

    const one = summarizeRealizedSalesByAccount([makeSale({})]);
    expect(one).toHaveLength(1);
    expect(one[0]!.label).toBe('Vanguard · Brokerage ••1234');
    expect(formatRealizedAccountsSummary(one)).toBe('Vanguard · Brokerage ••1234 (1 sale)');

    const twoSalesOneAcct = summarizeRealizedSalesByAccount([
      makeSale({ gain: 500, longTerm: 500 }),
      makeSale({ gain: -200, longTerm: 0, shortTerm: -200, rough: true }),
    ]);
    expect(twoSalesOneAcct[0]).toMatchObject({
      saleCount: 2,
      gain: 300,
      shortTerm: -200,
      longTerm: 500,
      hasRough: true,
    });
    expect(formatRealizedAccountsSummary(twoSalesOneAcct)).toBe('Vanguard · Brokerage ••1234 (2 sales)');

    const two = summarizeRealizedSalesByAccount([
      makeSale({
        accountId: '00000000-0000-0000-0000-000000000001',
        institutionName: 'Vanguard',
        accountName: 'Brokerage',
        accountMask: '1111',
      }),
      makeSale({
        accountId: '00000000-0000-0000-0000-000000000002',
        institutionName: 'Fidelity',
        accountName: 'Trust',
        accountMask: '2222',
      }),
      makeSale({
        accountId: '00000000-0000-0000-0000-000000000001',
        institutionName: 'Vanguard',
        accountName: 'Brokerage',
        accountMask: '1111',
      }),
    ]);
    expect(two[0]!.saleCount).toBe(2);
    expect(formatRealizedAccountsSummary(two)).toBe(
      'Vanguard · Brokerage ••1111 (2) and Fidelity · Trust ••2222 (1)',
    );

    const three = summarizeRealizedSalesByAccount([
      makeSale({ accountId: '00000000-0000-0000-0000-000000000001', institutionName: 'Vanguard', accountMask: '1111' }),
      makeSale({ accountId: '00000000-0000-0000-0000-000000000002', institutionName: 'Fidelity', accountMask: '2222' }),
      makeSale({ accountId: null, institutionName: null, broker: 'schwab', accountName: 'Unlinked', accountMask: '3333' }),
      makeSale({ accountId: null, institutionName: null, broker: 'schwab', accountName: 'Unlinked', accountMask: '3333' }),
    ]);
    expect(three[0]!.saleCount).toBe(2);
    expect(formatRealizedAccountsSummary(three)).toBe(
      'Unlinked ••3333 (2), Fidelity · Brokerage ••2222 (1), and Vanguard · Brokerage ••1111 (1)',
    );

    const four = [
      ...three,
      ...summarizeRealizedSalesByAccount([
        makeSale({
          accountId: '00000000-0000-0000-0000-000000000004',
          institutionName: 'E*TRADE',
          accountMask: '4444',
        }),
      ]),
    ];
    expect(formatRealizedAccountsSummary(four, 2)).toBe(
      'Unlinked ••3333 (2), Fidelity · Brokerage ••2222 (1), and 2 more accounts',
    );
    expect(formatRealizedAccountsSummary(four, 3)).toBe(
      'Unlinked ••3333 (2), Fidelity · Brokerage ••2222 (1), Vanguard · Brokerage ••1111 (1), and 1 more account',
    );
  });
});

describe('getDetectedWagesInputState', () => {
  const base = {
    estimatedGrossWages: 200_000,
    paychecks: 120_000,
    projectedPaychecks: 120_000,
    profileWages: null,
    savedWagesOverride: null,
    draftWagesOverride: null,
    draftInvalid: false,
  };

  it('returns inactive state when no paychecks produce a gross estimate', () => {
    expect(
      getDetectedWagesInputState({
        ...base,
        estimatedGrossWages: 0,
        paychecks: 0,
        projectedPaychecks: 0,
        savedWagesOverride: 0,
        draftWagesOverride: 0,
      }),
    ).toEqual({
      estimatedGross: 0,
      overrideValue: null,
      usingDetected: false,
      usingMode: null,
      belowDetectedPaychecks: false,
    });
  });

  it('reports auto mode when no Profile baseline exists and override is blank', () => {
    expect(getDetectedWagesInputState(base)).toEqual({
      estimatedGross: 200_000,
      overrideValue: null,
      usingDetected: true,
      usingMode: 'auto',
      belowDetectedPaychecks: false,
    });
  });

  it('flags $0 override without Profile baseline and clears override to restore auto-estimation', () => {
    expect(
      getDetectedWagesInputState({
        ...base,
        savedWagesOverride: 0,
        draftWagesOverride: 0,
      }),
    ).toEqual({
      estimatedGross: 200_000,
      overrideValue: null,
      usingDetected: false,
      usingMode: null,
      belowDetectedPaychecks: true,
    });
  });

  it('offers detected gross override when Profile baseline differs and field is blank', () => {
    expect(
      getDetectedWagesInputState({
        ...base,
        profileWages: 280_000,
      }),
    ).toEqual({
      estimatedGross: 200_000,
      overrideValue: 200_000,
      usingDetected: false,
      usingMode: null,
      belowDetectedPaychecks: false,
    });
  });

  it('flags $0 override with Profile baseline and offers detected gross value', () => {
    expect(
      getDetectedWagesInputState({
        ...base,
        profileWages: 280_000,
        savedWagesOverride: 0,
        draftWagesOverride: 0,
      }),
    ).toEqual({
      estimatedGross: 200_000,
      overrideValue: 200_000,
      usingDetected: false,
      usingMode: null,
      belowDetectedPaychecks: true,
    });
  });

  it('reports pinned mode when saved and draft overrides match detected gross', () => {
    expect(
      getDetectedWagesInputState({
        ...base,
        profileWages: 280_000,
        savedWagesOverride: 200_000.4,
        draftWagesOverride: 200_000,
      }),
    ).toEqual({
      estimatedGross: 200_000,
      overrideValue: 200_000,
      usingDetected: true,
      usingMode: 'pinned',
      belowDetectedPaychecks: false,
    });
  });

  it('keeps button available when saved value is 0 even if unsaved draft matches detected gross', () => {
    expect(
      getDetectedWagesInputState({
        ...base,
        profileWages: 280_000,
        savedWagesOverride: 0,
        draftWagesOverride: 200_000,
      }),
    ).toEqual({
      estimatedGross: 200_000,
      overrideValue: 200_000,
      usingDetected: false,
      usingMode: null,
      belowDetectedPaychecks: false,
    });
  });

  it('reports profile mode when Profile baseline matches detected gross and override is blank', () => {
    expect(
      getDetectedWagesInputState({
        ...base,
        profileWages: 200_000,
      }),
    ).toEqual({
      estimatedGross: 200_000,
      overrideValue: 200_000,
      usingDetected: true,
      usingMode: 'profile',
      belowDetectedPaychecks: false,
    });
  });

  it('suppresses below-paychecks warning when draft input is invalid', () => {
    expect(
      getDetectedWagesInputState({
        ...base,
        draftWagesOverride: -1,
        draftInvalid: true,
      }),
    ).toEqual({
      estimatedGross: 200_000,
      overrideValue: null,
      usingDetected: false,
      usingMode: null,
      belowDetectedPaychecks: false,
    });
  });
});
