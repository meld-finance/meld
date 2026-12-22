import { z } from 'zod';
import { AccountSource } from './accounts';
import { addMonths } from './dates';

export const LiabilityKind = z.enum(['credit', 'mortgage', 'student', 'loan', 'line_of_credit']);
export type LiabilityKind = z.infer<typeof LiabilityKind>;

export const ManualLoanType = z.enum(['mortgage', 'auto', 'student', 'personal', 'heloc', 'other']);
export type ManualLoanType = z.infer<typeof ManualLoanType>;

export const MANUAL_LOAN_TYPE_LABELS: Record<ManualLoanType, string> = {
  mortgage: 'Mortgage',
  auto: 'Auto loan',
  student: 'Student loan',
  personal: 'Personal loan',
  heloc: 'HELOC',
  other: 'Other loan',
};

export const InterestRateType = z.enum(['fixed', 'variable']);
export type InterestRateType = z.infer<typeof InterestRateType>;

/** Maps a manual loan type onto Meld's account type, subtype, and liability kind. */
export function manualLoanMapping(loanType: ManualLoanType): {
  accountType: 'mortgage' | 'loan';
  subtype: string;
  liabilityKind: LiabilityKind;
} {
  switch (loanType) {
    case 'mortgage':
      return { accountType: 'mortgage', subtype: 'mortgage', liabilityKind: 'mortgage' };
    case 'auto':
      return { accountType: 'loan', subtype: 'auto', liabilityKind: 'loan' };
    case 'student':
      return { accountType: 'loan', subtype: 'student', liabilityKind: 'student' };
    case 'personal':
      return { accountType: 'loan', subtype: 'personal', liabilityKind: 'loan' };
    case 'heloc':
      return { accountType: 'loan', subtype: 'heloc', liabilityKind: 'line_of_credit' };
    case 'other':
    default:
      return { accountType: 'loan', subtype: 'other', liabilityKind: 'loan' };
  }
}

export const LiabilityDetails = z.object({
  kind: LiabilityKind,
  /** Manual loan category when tracked by hand (mortgage, auto, student, personal, heloc, other). */
  loanType: ManualLoanType.nullable().default(null),
  interestRatePct: z.number().nullable(),
  interestRateType: InterestRateType.nullable().default(null),
  /** Minimum or scheduled total monthly payment (P&I plus monthly escrow when set). */
  minimumPayment: z.number().nullable(),
  /** Monthly escrow portion (property tax/insurance) included in `minimumPayment`, when tracked separately. */
  monthlyEscrow: z.number().nullable().default(null),
  nextPaymentDueDate: z.string().nullable(),
  originationDate: z.string().nullable(),
  originationPrincipal: z.number().nullable(),
  /** Loan term in months (e.g. 360 for a 30-year mortgage). */
  termMonths: z.number().int().nullable().default(null),
  maturityDate: z.string().nullable(),
  escrowBalance: z.number().nullable(),
  /** Manual asset (e.g. home or vehicle) this loan is secured against. */
  linkedManualAssetId: z.string().uuid().nullable().default(null),
  /** YYYY-MM-DD when the principal balance was last confirmed by hand. */
  balanceAsOf: z.string().nullable().default(null),
  /** When true, Meld steps down the principal balance each month using rate and P&I payment. */
  autoAmortize: z.boolean().default(false),
  /** YYYY-MM-DD of the most recent balance confirmation or auto-amortization step. */
  lastAmortizedDate: z.string().nullable().default(null),
  /** Remind to confirm/update the balance after this many days (e.g. 30 for monthly); null disables reminders. */
  balanceUpdateReminderDays: z.number().int().nullable().default(null),
  notes: z.string().nullable().default(null),
});
export type LiabilityDetails = z.infer<typeof LiabilityDetails>;

/** A visible account's loan or card terms, as listed by `/liabilities`. */
export const LiabilitySummary = LiabilityDetails.extend({
  accountId: z.uuid(),
  source: AccountSource.default('plaid'),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  balance: z.number().nullable(),
  ownershipPercent: z.number().nullable().default(null),
  linkedManualAssetName: z.string().nullable().default(null),
});
export type LiabilitySummary = z.infer<typeof LiabilitySummary>;

/** Input for creating or editing a manually tracked loan or mortgage. */
export const ManualLiabilityInput = z.object({
  name: z.string().trim().min(1).max(120),
  lender: z.string().trim().min(1).max(120).nullable().optional(),
  loanType: ManualLoanType,
  /** Current principal balance owed (positive dollars). */
  currentBalance: z.number().nonnegative(),
  balanceAsOf: z.iso.date().nullable().optional(),
  interestRatePct: z.number().min(0).max(100).nullable().optional(),
  interestRateType: InterestRateType.nullable().optional(),
  /** Monthly principal + interest payment (excluding escrow). */
  principalAndInterest: z.number().positive().nullable().optional(),
  /** Optional monthly escrow (property taxes, insurance) added to total monthly payment. */
  monthlyEscrow: z.number().nonnegative().nullable().optional(),
  nextPaymentDueDate: z.iso.date().nullable().optional(),
  originationDate: z.iso.date().nullable().optional(),
  originationPrincipal: z.number().positive().nullable().optional(),
  /** Term in months (e.g. 360 for 30 years); used with originationDate to derive maturityDate when maturityDate is omitted. */
  termMonths: z.number().int().min(1).max(600).nullable().optional(),
  maturityDate: z.iso.date().nullable().optional(),
  escrowBalance: z.number().nonnegative().nullable().optional(),
  linkedManualAssetId: z.string().uuid().nullable().optional(),
  ownershipPercent: z.number().gt(0).max(100).nullable().optional(),
  mask: z.string().trim().min(1).max(10).nullable().optional(),
  autoAmortize: z.boolean().optional(),
  balanceUpdateReminderDays: z.number().int().min(1).max(365).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});
export type ManualLiabilityInput = z.infer<typeof ManualLiabilityInput>;

/** Quick manual balance confirmation / override for a manually tracked loan. */
export const ManualLiabilityBalanceUpdate = z.object({
  currentBalance: z.number().nonnegative(),
  balanceAsOf: z.iso.date().optional(),
});
export type ManualLiabilityBalanceUpdate = z.infer<typeof ManualLiabilityBalanceUpdate>;

/** Summary of a checking/bank outflow candidate that may be a payment on a manual loan. */
export const LoanPaymentCandidate = z.object({
  id: z.string().uuid(),
  accountId: z.string().uuid(),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  date: z.string(),
  amount: z.number(),
  currency: z.string(),
  name: z.string(),
  merchantName: z.string().nullable(),
  suggested: z.boolean(),
});
export type LoanPaymentCandidate = z.infer<typeof LoanPaymentCandidate>;

export type PayoffEstimate = { months: number; totalInterest: number };

const roundCents = (n: number) => Math.round(n * 100) / 100;

/**
 * The monthly principal-and-interest portion of a loan payment. When `monthlyEscrow` is
 * tracked separately, subtracts it from `minimumPayment`; otherwise falls back to `minimumPayment`.
 */
export function principalAndInterestPayment(
  liability: Pick<LiabilityDetails, 'minimumPayment' | 'monthlyEscrow'> | null | undefined,
): number | null {
  if (!liability || liability.minimumPayment === null) return null;
  if (liability.monthlyEscrow === null || liability.monthlyEscrow === undefined) return liability.minimumPayment;
  return roundCents(Math.max(0, liability.minimumPayment - liability.monthlyEscrow));
}

/** Standard fixed-rate monthly P&I payment for `principal`, annual rate %, and `termMonths`. */
export function calculateMonthlyPayment(
  principal: number,
  annualRatePct: number,
  termMonths: number,
): number | null {
  if (!Number.isFinite(principal) || principal <= 0 || !Number.isFinite(annualRatePct) || annualRatePct < 0 || termMonths <= 0) {
    return null;
  }
  const r = annualRatePct / 100 / 12;
  if (r === 0) return roundCents(principal / termMonths);
  const factor = (1 + r) ** termMonths;
  return roundCents((principal * r * factor) / (factor - 1));
}

/** Returns explicit maturityDate when present, else originationDate + termMonths. */
export function deriveMaturityDate(
  originationDate: string | null | undefined,
  termMonths: number | null | undefined,
  maturityDate: string | null | undefined,
): string | null {
  if (maturityDate) return maturityDate;
  if (originationDate && termMonths && termMonths > 0) return addMonths(originationDate, termMonths);
  return null;
}

/**
 * Applies one month of fixed-payment amortization. If the payment does not cover interest,
 * leaves the balance unchanged (no negative amortization) so balances never drift upward unexpectedly.
 */
export function amortizeOneMonth(
  balance: number,
  annualRatePct: number,
  piPayment: number,
): { newBalance: number; principalPaid: number; interestPaid: number } {
  if (balance <= 0 || piPayment <= 0 || annualRatePct < 0) {
    return { newBalance: Math.max(0, roundCents(balance)), principalPaid: 0, interestPaid: 0 };
  }
  const r = annualRatePct / 100 / 12;
  const interest = roundCents(balance * r);
  if (piPayment <= interest && r > 0) {
    return { newBalance: roundCents(balance), principalPaid: 0, interestPaid: interest };
  }
  const principal = Math.min(roundCents(balance), roundCents(piPayment - interest));
  const newBalance = roundCents(Math.max(0, balance - principal));
  return { newBalance, principalPaid: principal, interestPaid: interest };
}

/** Applies `months` of monthly amortization, returning the resulting balance and totals. */
export function amortizeMonths(
  balance: number,
  annualRatePct: number,
  piPayment: number,
  months: number,
): { newBalance: number; totalPrincipal: number; totalInterest: number; monthsApplied: number } {
  let current = roundCents(Math.max(0, balance));
  let totalPrincipal = 0;
  let totalInterest = 0;
  let monthsApplied = 0;
  for (let i = 0; i < months && current > 0; i++) {
    const step = amortizeOneMonth(current, annualRatePct, piPayment);
    current = step.newBalance;
    totalPrincipal = roundCents(totalPrincipal + step.principalPaid);
    totalInterest = roundCents(totalInterest + step.interestPaid);
    monthsApplied += 1;
    if (step.principalPaid === 0) break;
  }
  return { newBalance: current, totalPrincipal, totalInterest, monthsApplied };
}

/**
 * Estimates the principal, interest, and escrow breakdown for a single bank payment against a loan.
 * When `annualRatePct` is null, treats everything after escrow as principal.
 */
export function estimatePaymentBreakdown(
  paymentAmount: number,
  currentBalance: number,
  annualRatePct: number | null,
  monthlyEscrow: number | null,
): { principalPaid: number; interestPaid: number; escrowPaid: number; newBalance: number } {
  const total = Math.max(0, roundCents(paymentAmount));
  const escrowPaid = Math.min(total, Math.max(0, roundCents(monthlyEscrow ?? 0)));
  const towardLoan = roundCents(total - escrowPaid);
  const interestPaid = annualRatePct !== null && annualRatePct > 0 ? roundCents(Math.max(0, currentBalance) * (annualRatePct / 100 / 12)) : 0;
  const principalPaid = Math.min(Math.max(0, roundCents(currentBalance)), Math.max(0, roundCents(towardLoan - interestPaid)));
  const newBalance = roundCents(Math.max(0, currentBalance - principalPaid));
  return { principalPaid, interestPaid, escrowPaid, newBalance };
}

export type AssetEquitySummary = {
  assetValue: number;
  totalDebt: number;
  equity: number;
  equityPct: number | null;
  ltvPct: number | null;
};

/** Computes equity and LTV for a manual asset given all visible debts secured against it. */
export function computeAssetEquity(assetValue: number, linkedDebtBalances: number[]): AssetEquitySummary {
  const value = roundCents(Math.max(0, assetValue));
  const totalDebt = roundCents(linkedDebtBalances.reduce((s, b) => s + Math.max(0, b), 0));
  const equity = roundCents(value - totalDebt);
  const equityPct = value > 0 ? Math.round((equity / value) * 1000) / 10 : null;
  const ltvPct = value > 0 ? Math.round((totalDebt / value) * 1000) / 10 : null;
  return { assetValue: value, totalDebt, equity, equityPct, ltvPct };
}

/**
 * Months to pay off `balance` at a fixed `monthlyPayment` and APR, with monthly
 * compounding. Returns null when the payment doesn't cover the interest (never
 * pays off) or inputs are missing. An estimate: ignores escrow, fees, rate changes.
 */
export function estimatePayoff(
  balance: number | null,
  annualRatePct: number | null,
  monthlyPayment: number | null,
): PayoffEstimate | null {
  if (!balance || balance <= 0 || !monthlyPayment || monthlyPayment <= 0 || annualRatePct === null) return null;
  const r = annualRatePct / 100 / 12;
  if (r === 0) {
    const months = Math.ceil(balance / monthlyPayment);
    return { months, totalInterest: 0 };
  }
  if (monthlyPayment <= balance * r) return null;
  const months = Math.ceil(-Math.log(1 - (r * balance) / monthlyPayment) / Math.log(1 + r));
  // Simulate the final partial payment for an accurate interest total.
  let remaining = balance;
  let interest = 0;
  for (let i = 0; i < months && remaining > 0; i++) {
    const charge = remaining * r;
    interest += charge;
    remaining = remaining + charge - monthlyPayment;
  }
  return { months, totalInterest: Math.round(interest * 100) / 100 };
}

/**
 * What's left on a loan after `months` of fixed payments, with monthly compounding. Without a rate or
 * payment it assumes no paydown; a payment that doesn't cover interest leaves the balance as is.
 */
export function remainingLoanBalance(
  balance: number,
  annualRatePct: number | null,
  monthlyPayment: number | null,
  months: number,
): number {
  if (balance <= 0) return 0;
  if (annualRatePct === null || !monthlyPayment || monthlyPayment <= 0 || months <= 0) return balance;
  const r = annualRatePct / 100 / 12;
  if (monthlyPayment <= balance * r) return balance;
  if (r === 0) return Math.max(0, balance - monthlyPayment * months);
  const grown = (1 + r) ** months;
  return Math.max(0, balance * grown - (monthlyPayment * (grown - 1)) / r);
}
