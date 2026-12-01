import {
  accountDisplayName,
  accountEstateCategory,
  accountTitle,
  CASH_PROFILE,
  estimatePayoff,
  formatInvestmentSubtype,
  fromAccountRef,
  InvestmentSubtypeOverride,
  isCashSecurity,
  isUnclearInvestmentSubtype,
  lookThrough,
  needsAccountSubtypeReview,
  needsInvestmentSubtypeReview,
  normalizeWeights,
  passiveTaxBucket,
  taxTreatment,
  type SecurityProfile,
} from '@meld/shared';
import { describe, expect, it } from 'vitest';

describe('accountDisplayName', () => {
  it('shows institution, official name, and mask without duplicating the institution', () => {
    expect(
      accountDisplayName({
        name: 'CREDIT CARD',
        officialName: 'Customized Cash Rewards',
        institutionName: 'Bank of America',
        mask: '4686',
      }),
    ).toBe('Bank of America · Customized Cash Rewards ••4686');

    expect(
      accountDisplayName({
        name: 'CREDIT CARD',
        officialName: 'Chase Sapphire Reserve',
        institutionName: 'Chase',
        mask: '2646',
      }),
    ).toBe('Chase Sapphire Reserve ••2646');

    expect(
      accountDisplayName({
        name: 'CREDIT CARD',
        officialName: null,
        institutionName: 'Chase',
        mask: '4686',
      }),
    ).toBe('Chase · CREDIT CARD ••4686');

    expect(
      accountDisplayName({
        name: 'Adv Plus Banking',
        officialName: 'Adv Plus Banking',
        institutionName: 'Bank of America',
        mask: '9012',
      }),
    ).toBe('Bank of America · Adv Plus Banking ••9012');

    expect(
      accountDisplayName({
        name: 'Sapphire',
        officialName: null,
        institutionName: null,
        mask: null,
      }),
    ).toBe('Sapphire');
  });

  it('replaces mask-only account names with officialName or formatted subtype, avoiding duplicate trailing masks', () => {
    expect(
      accountTitle({
        name: '****6144',
        officialName: 'Roth IRA',
        institutionName: 'Vanguard',
        mask: '6144',
      }),
    ).toBe('Roth IRA');

    expect(
      accountDisplayName({
        name: '****6144',
        officialName: 'Roth IRA',
        institutionName: 'Vanguard',
        mask: '6144',
      }),
    ).toBe('Vanguard · Roth IRA ••6144');

    expect(
      accountDisplayName({
        name: 'XXXX-6144',
        officialName: null,
        institutionName: 'Fidelity',
        subtype: 'roth',
        mask: '6144',
      }),
    ).toBe('Fidelity · Roth IRA ••6144');

    expect(
      accountDisplayName({
        name: '1234',
        officialName: null,
        institutionName: 'Chase',
        mask: '1234',
      }),
    ).toBe('Chase · ••1234');

    expect(
      accountDisplayName({
        name: '••1234',
        officialName: null,
        institutionName: null,
        mask: '1234',
      }),
    ).toBe('••1234');

    expect(
      accountDisplayName({
        name: 'Roth IRA - ****6144',
        institutionName: 'Vanguard',
        mask: '6144',
      }),
    ).toBe('Vanguard · Roth IRA - ****6144');

    expect(
      accountDisplayName({
        name: 'Individual - 1234',
        institutionName: 'Fidelity',
        mask: '1234',
      }),
    ).toBe('Fidelity · Individual - 1234');

    expect(
      accountDisplayName({
        name: 'fidelity cash management',
        institutionName: 'Fidelity',
        mask: '4321',
      }),
    ).toBe('fidelity cash management ••4321');
  });

  it('preserves meaningful numeric account titles and adapts API AccountRefs via fromAccountRef', () => {
    expect(accountTitle({ name: '529', subtype: '529', mask: '9001' })).toBe('529');
    expect(accountTitle({ name: '401(k)', subtype: '401k', mask: '9001' })).toBe('401(k)');
    expect(
      accountDisplayName({
        name: 'Target 2050',
        institutionName: 'Fidelity',
        mask: '2050',
      }),
    ).toBe('Fidelity · Target 2050 ••2050');

    expect(
      accountDisplayName(
        fromAccountRef({
          accountName: '#8821',
          accountOfficialName: null,
          institutionName: 'Ally Bank',
          accountSubtype: 'savings',
          accountMask: '8821',
        }),
      ),
    ).toBe('Ally Bank · Savings ••8821');
  });
});

describe('estimatePayoff', () => {
  it('matches a standard amortization (30y, 6%, $200k → $1,199.11/mo)', () => {
    // Exact payment is $1,199.101…; lenders round up. Rounding down leaves cents for a 361st payment.
    const result = estimatePayoff(200_000, 6, 1199.11);
    expect(result?.months).toBe(360);
    expect(estimatePayoff(200_000, 6, 1199.1)?.months).toBe(361);
    // Textbook total interest ≈ $231,676.
    expect(result!.totalInterest).toBeGreaterThan(231_600);
    expect(result!.totalInterest).toBeLessThan(231_700);
  });

  it('handles zero-interest loans', () => {
    expect(estimatePayoff(1000, 0, 300)).toEqual({ months: 4, totalInterest: 0 });
  });

  it('returns null when the payment never covers interest', () => {
    expect(estimatePayoff(10_000, 24, 200)).toBeNull(); // interest is $200/mo
  });

  it('returns null when inputs are missing', () => {
    expect(estimatePayoff(null, 5, 100)).toBeNull();
    expect(estimatePayoff(1000, null, 100)).toBeNull();
    expect(estimatePayoff(1000, 5, null)).toBeNull();
  });
});

describe('taxTreatment', () => {
  it.each([
    ['401k', 'tax_deferred'],
    ['IRA', 'tax_deferred'],
    ['roth', 'tax_free'],
    ['hsa', 'tax_free'],
    ['brokerage', 'taxable'],
    [null, 'unknown'],
    ['something new', 'unknown'],
  ] as const)('%s → %s', (subtype, expected) => {
    expect(taxTreatment(subtype)).toBe(expected);
  });
});

describe('investment subtype review and formatting', () => {
  it('detects unclear subtypes when missing, unknown, or generic retirement', () => {
    expect(isUnclearInvestmentSubtype(null)).toBe(true);
    expect(isUnclearInvestmentSubtype('')).toBe(true);
    expect(isUnclearInvestmentSubtype('other')).toBe(true);
    expect(isUnclearInvestmentSubtype('retirement')).toBe(true);
    expect(isUnclearInvestmentSubtype('Retirement')).toBe(true);
    expect(isUnclearInvestmentSubtype('custom thing')).toBe(true);

    expect(isUnclearInvestmentSubtype('401k')).toBe(false);
    expect(isUnclearInvestmentSubtype('403b')).toBe(false);
    expect(isUnclearInvestmentSubtype('457b')).toBe(false);
    expect(isUnclearInvestmentSubtype('roth 401k')).toBe(false);
    expect(isUnclearInvestmentSubtype('brokerage')).toBe(false);
    expect(isUnclearInvestmentSubtype('529')).toBe(false);
  });

  it('clears subtype review once an override is chosen, including explicit other', () => {
    expect(needsInvestmentSubtypeReview(null, null)).toBe(true);
    expect(needsInvestmentSubtypeReview('other', null)).toBe(true);
    expect(needsInvestmentSubtypeReview('retirement', null)).toBe(true);
    expect(needsInvestmentSubtypeReview('other', 'other')).toBe(false);
    expect(needsInvestmentSubtypeReview('457b', '457b')).toBe(false);
    expect(needsInvestmentSubtypeReview('401k', null)).toBe(false);

    expect(needsAccountSubtypeReview({ type: 'investment', subtype: 'other', subtypeOverride: null })).toBe(true);
    expect(needsAccountSubtypeReview({ type: 'investment', subtype: '457b', subtypeOverride: '457b' })).toBe(false);
    expect(needsAccountSubtypeReview({ type: 'depository', subtype: null, subtypeOverride: null })).toBe(false);
  });

  it('validates subtype overrides and formats subtype labels', () => {
    expect(InvestmentSubtypeOverride.parse('401k')).toBe('401k');
    expect(InvestmentSubtypeOverride.parse('457b')).toBe('457b');
    expect(InvestmentSubtypeOverride.parse('roth 403b')).toBe('roth 403b');
    expect(InvestmentSubtypeOverride.parse('other')).toBe('other');
    expect(InvestmentSubtypeOverride.safeParse('invalid').success).toBe(false);

    expect(formatInvestmentSubtype('457b')).toBe('457(b)');
    expect(formatInvestmentSubtype('roth 403b')).toBe('Roth 403(b)');
    expect(formatInvestmentSubtype('retirement')).toBe('Retirement (unspecified)');
    expect(formatInvestmentSubtype('other')).toBe('Other');
  });

  it('categorizes expanded Roth and self-employed retirement subtypes for estate planning', () => {
    for (const s of ['roth 403b', 'roth 457b', 'solo 401k', 'roth solo 401k', 'roth tsp', 'cash balance plan']) {
      expect(accountEstateCategory('investment', s)).toBe('retirement');
    }
  });
});

describe('normalizeWeights', () => {
  it('scales weights to sum to 1 and drops unusable ones', () => {
    expect(normalizeWeights({ a: 30, b: 10, c: -5, d: Number.NaN })).toEqual({ a: 0.75, b: 0.25 });
    expect(normalizeWeights({ a: 0 })).toEqual({});
  });
});

describe('lookThrough', () => {
  const balanced: SecurityProfile = {
    category: 'Balanced',
    assetClasses: { us_stocks: 0.4, intl_stocks: 0.2, bonds: 0.4 },
    sectors: { technology: 0.5, financials: 0.5 },
    regions: { united_states: 2, europe: 1 },
    bondTypes: {},
  };

  it('splits each holding into what it holds', () => {
    const e = lookThrough([
      { value: 1000, profile: balanced },
      { value: 500, profile: CASH_PROFILE },
      { value: 250, profile: null },
    ]);
    expect(e.total).toBe(1750);
    expect(e.unclassified).toBe(250);
    expect(e.assetClasses).toEqual({ us_stocks: 400, intl_stocks: 200, bonds: 400, cash: 500 });
    expect(e.stocks).toBeCloseTo(600);
    expect(e.sectors.technology).toBeCloseTo(300);
    expect(e.sectors.financials).toBeCloseTo(300);
    expect(e.regions.united_states).toBeCloseTo(400);
    expect(e.regions.europe).toBeCloseTo(200);
    expect(e.regionsKnown).toBeCloseTo(600);
    // The fund's bond split is unknown.
    expect(e.bonds).toBe(400);
    expect(e.bondTypesKnown).toBe(0);
  });
});

describe('isCashSecurity', () => {
  it('identifies sweeps, money market funds, cash ETFs, and profiled cash funds without catching stock funds', () => {
    expect(isCashSecurity({ ticker: 'CUR:USD', securityType: 'cash', name: 'Cash' })).toBe(true);
    expect(isCashSecurity({ ticker: 'FCASH', securityType: 'equity', name: 'Fidelity Cash' })).toBe(true);
    expect(isCashSecurity({ ticker: 'SPAXX', securityType: 'mutual fund', name: 'Fidelity Government Money Market' })).toBe(true);
    expect(isCashSecurity({ ticker: 'VMFXX', securityType: 'cash', name: 'Vanguard Federal Money Market' })).toBe(true);
    expect(isCashSecurity({ ticker: 'SGOV', securityType: 'etf', name: 'iShares 0-3 Month Treasury Bond ETF' })).toBe(true);
    expect(isCashSecurity({ ticker: null, securityType: 'cash', name: 'Brokerage Cash Sweep' })).toBe(true);
    expect(isCashSecurity({ ticker: 'FOO', securityType: 'cash', name: 'Target Retirement 2050' })).toBe(false);
    expect(isCashSecurity({ ticker: 'VTI', securityType: 'etf', name: 'Vanguard Total Stock Market ETF' })).toBe(false);
  });
});

describe('passiveTaxBucket', () => {
  it('routes taxable accounts to taxable and retirement/HSA accounts to retirement', () => {
    expect(passiveTaxBucket('depository', 'checking')).toBe('taxable');
    expect(passiveTaxBucket('depository', 'savings')).toBe('taxable');
    expect(passiveTaxBucket('depository', 'hsa')).toBe('retirement');
    expect(passiveTaxBucket('investment', 'brokerage')).toBe('taxable');
    expect(passiveTaxBucket('investment', '401k')).toBe('retirement');
    expect(passiveTaxBucket('investment', 'ira')).toBe('retirement');
    expect(passiveTaxBucket('investment', 'roth')).toBe('retirement');
    expect(passiveTaxBucket('investment', 'hsa')).toBe('retirement');
    expect(passiveTaxBucket('investment', '529')).toBe('retirement');
    expect(passiveTaxBucket('investment', null)).toBe('taxable');
  });
});
