import {
  amortizeMonths,
  amortizeOneMonth,
  calculateMonthlyPayment,
  computeAssetEquity,
  deriveMaturityDate,
  estimatePaymentBreakdown,
  manualLoanMapping,
  principalAndInterestPayment,
} from '@meld/shared';
import { describe, expect, it } from 'vitest';

describe('manual liabilities shared math', () => {
  it('maps manual loan types to account type, subtype, and liability kind', () => {
    expect(manualLoanMapping('mortgage')).toEqual({ accountType: 'mortgage', subtype: 'mortgage', liabilityKind: 'mortgage' });
    expect(manualLoanMapping('auto')).toEqual({ accountType: 'loan', subtype: 'auto', liabilityKind: 'loan' });
    expect(manualLoanMapping('student')).toEqual({ accountType: 'loan', subtype: 'student', liabilityKind: 'student' });
    expect(manualLoanMapping('personal')).toEqual({ accountType: 'loan', subtype: 'personal', liabilityKind: 'loan' });
    expect(manualLoanMapping('heloc')).toEqual({ accountType: 'loan', subtype: 'heloc', liabilityKind: 'line_of_credit' });
    expect(manualLoanMapping('other')).toEqual({ accountType: 'loan', subtype: 'other', liabilityKind: 'loan' });
  });

  it('extracts principal & interest payment when escrow is tracked separately', () => {
    expect(principalAndInterestPayment({ minimumPayment: 3000, monthlyEscrow: 600 })).toBe(2400);
    expect(principalAndInterestPayment({ minimumPayment: 2400, monthlyEscrow: null })).toBe(2400);
    expect(principalAndInterestPayment({ minimumPayment: 500, monthlyEscrow: 600 })).toBe(0);
    expect(principalAndInterestPayment({ minimumPayment: null, monthlyEscrow: 600 })).toBeNull();
    expect(principalAndInterestPayment(null)).toBeNull();
  });

  it('calculates standard fixed-rate monthly P&I payments', () => {
    // $400,000 at 6% for 30 years = $2,398.20
    expect(calculateMonthlyPayment(400_000, 6, 360)).toBe(2398.2);
    // 0% APR divides evenly
    expect(calculateMonthlyPayment(12_000, 0, 24)).toBe(500);
    expect(calculateMonthlyPayment(0, 6, 360)).toBeNull();
    expect(calculateMonthlyPayment(100_000, -1, 60)).toBeNull();
  });

  it('derives maturity date from origination date and term when maturity is omitted', () => {
    expect(deriveMaturityDate('2024-03-01', 360, null)).toBe('2054-03-01');
    expect(deriveMaturityDate('2024-01-31', 1, null)).toBe('2024-02-29');
    expect(deriveMaturityDate('2024-03-01', 360, '2050-06-01')).toBe('2050-06-01');
    expect(deriveMaturityDate(null, 360, null)).toBeNull();
  });

  it('amortizes one or multiple months accurately without negative amortization', () => {
    // $400,000 at 6% (0.5%/mo => $2,000 interest), P&I $2,398.20 => $398.20 principal
    const m1 = amortizeOneMonth(400_000, 6, 2398.2);
    expect(m1).toEqual({ newBalance: 399_601.8, principalPaid: 398.2, interestPaid: 2000 });

    // Multi-month amortization (matches closed-form remainingLoanBalance within rounding)
    const y1 = amortizeMonths(400_000, 6, 2398.2, 12);
    expect(y1.monthsApplied).toBe(12);
    expect(y1.newBalance).toBeCloseTo(395_087.99, 2);
    expect(y1.totalPrincipal + y1.newBalance).toBeCloseTo(400_000, 2);

    // Payment that does not cover interest leaves balance unchanged
    const stalled = amortizeOneMonth(400_000, 6, 1500);
    expect(stalled).toEqual({ newBalance: 400_000, principalPaid: 0, interestPaid: 2000 });

    // Final payoff caps at remaining balance
    const final = amortizeOneMonth(500, 6, 2398.2);
    expect(final).toEqual({ newBalance: 0, principalPaid: 500, interestPaid: 2.5 });
  });

  it('breaks down a bank payment into escrow, interest, and principal', () => {
    // $3,000 total payment, $600 escrow, $400,000 balance at 6% ($2,000 interest) => $400 principal
    expect(estimatePaymentBreakdown(3000, 400_000, 6, 600)).toEqual({
      escrowPaid: 600,
      interestPaid: 2000,
      principalPaid: 400,
      newBalance: 399_600,
    });
    // Without rate, everything after escrow reduces principal
    expect(estimatePaymentBreakdown(500, 10_000, null, 0)).toEqual({
      escrowPaid: 0,
      interestPaid: 0,
      principalPaid: 500,
      newBalance: 9_500,
    });
  });

  it('computes asset equity and LTV across one or multiple linked loans', () => {
    expect(computeAssetEquity(800_000, [400_000, 80_000])).toEqual({
      assetValue: 800_000,
      totalDebt: 480_000,
      equity: 320_000,
      equityPct: 40,
      ltvPct: 60,
    });
    expect(computeAssetEquity(0, [50_000])).toEqual({
      assetValue: 0,
      totalDebt: 50_000,
      equity: -50_000,
      equityPct: null,
      ltvPct: null,
    });
  });
});
