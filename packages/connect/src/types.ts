import { z } from 'zod';

export const ConnectorKind = z.enum([
  'vault',
  'extension',
  'statement',
  'email_alert',
  'apple_pay',
  'financekit',
  'direct_ofx',
  'ibkr_flex',
  'schwab',
  'simplefin',
  'fdx',
  'plaid',
]);
export type ConnectorKind = z.infer<typeof ConnectorKind>;

export const CanonicalAccountType = z.enum([
  'depository',
  'credit',
  'investment',
  'loan',
  'mortgage',
  'other',
]);
export type CanonicalAccountType = z.infer<typeof CanonicalAccountType>;

export const CanonicalInstitution = z.object({
  externalId: z.string().optional(),
  name: z.string().min(1),
  domain: z.string().optional(),
});
export type CanonicalInstitution = z.infer<typeof CanonicalInstitution>;

export const CanonicalAccount = z.object({
  externalId: z.string().min(1),
  name: z.string().min(1),
  officialName: z.string().nullable().optional(),
  mask: z.string().nullable().optional(),
  type: CanonicalAccountType,
  subtype: z.string().nullable().optional(),
  currentBalance: z.number().nullable().optional(),
  availableBalance: z.number().nullable().optional(),
  creditLimit: z.number().nullable().optional(),
  currency: z.string().default('USD'),
  asOf: z.string().optional(),
});
export type CanonicalAccount = z.infer<typeof CanonicalAccount>;

/**
 * Sign convention (matches Plaid & Meld):
 *   positive = money out (purchase, fee, withdrawal, transfer out)
 *   negative = money in (deposit, paycheck, refund, payment received, dividend)
 */
export const CanonicalTransaction = z.object({
  externalId: z.string().min(1),
  accountExternalId: z.string().min(1),
  amount: z.number(),
  currency: z.string().default('USD'),
  /** Posted or effective date in YYYY-MM-DD format. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  authorizedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  name: z.string().min(1),
  merchantName: z.string().nullable().optional(),
  categoryPrimary: z.string().nullable().optional(),
  categoryDetailed: z.string().nullable().optional(),
  pending: z.boolean().default(false),
  /** Globally unique institution transaction ID (e.g. OFX <FITID>) when available. */
  fitid: z.string().nullable().optional(),
  checkNumber: z.string().nullable().optional(),
  /** 'alert' for instant push/email/Apple Pay taps; 'exact' for ledger/statement exports. */
  rawConfidence: z.enum(['exact', 'alert']).default('exact'),
});
export type CanonicalTransaction = z.infer<typeof CanonicalTransaction>;

export const CanonicalSecurity = z.object({
  externalId: z.string().min(1),
  tickerSymbol: z.string().nullable().optional(),
  cusip: z.string().nullable().optional(),
  isin: z.string().nullable().optional(),
  name: z.string().min(1),
  type: z.string().nullable().optional(),
  subtype: z.string().nullable().optional(),
  closePrice: z.number().nullable().optional(),
  closePriceAsOf: z.string().nullable().optional(),
});
export type CanonicalSecurity = z.infer<typeof CanonicalSecurity>;

export const CanonicalHolding = z.object({
  accountExternalId: z.string().min(1),
  securityExternalId: z.string().min(1),
  quantity: z.number(),
  institutionPrice: z.number().nullable().optional(),
  institutionValue: z.number().nullable().optional(),
  costBasis: z.number().nullable().optional(),
  vestedQuantity: z.number().nullable().optional(),
  vestedValue: z.number().nullable().optional(),
});
export type CanonicalHolding = z.infer<typeof CanonicalHolding>;

export const CanonicalInvestmentTransaction = z.object({
  externalId: z.string().min(1),
  accountExternalId: z.string().min(1),
  securityExternalId: z.string().nullable().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1),
  type: z.string().min(1),
  subtype: z.string().nullable().optional(),
  quantity: z.number().nullable().optional(),
  price: z.number().nullable().optional(),
  amount: z.number(),
  fees: z.number().nullable().optional(),
});
export type CanonicalInvestmentTransaction = z.infer<typeof CanonicalInvestmentTransaction>;

export const CanonicalLiability = z.object({
  accountExternalId: z.string().min(1),
  kind: z.enum(['credit', 'mortgage', 'student']),
  interestRatePct: z.number().nullable().optional(),
  minimumPayment: z.number().nullable().optional(),
  nextPaymentDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  originationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  originationPrincipal: z.number().nullable().optional(),
  maturityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  escrowBalance: z.number().nullable().optional(),
  lastStatementBalance: z.number().nullable().optional(),
});
export type CanonicalLiability = z.infer<typeof CanonicalLiability>;

export const StatementBalanceCheck = z.object({
  accountExternalId: z.string().min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  openingBalance: z.number().nullable().optional(),
  closingBalance: z.number(),
});
export type StatementBalanceCheck = z.infer<typeof StatementBalanceCheck>;

export const SyncEnvelope = z.object({
  provider: ConnectorKind,
  institution: CanonicalInstitution.optional(),
  accounts: z.array(CanonicalAccount).default([]),
  transactions: z.array(CanonicalTransaction).default([]),
  securities: z.array(CanonicalSecurity).default([]),
  holdings: z.array(CanonicalHolding).default([]),
  investmentTransactions: z.array(CanonicalInvestmentTransaction).default([]),
  liabilities: z.array(CanonicalLiability).default([]),
  statementChecks: z.array(StatementBalanceCheck).default([]),
  cursor: z.string().nullable().optional(),
});
export type SyncEnvelope = z.infer<typeof SyncEnvelope>;
export type SyncEnvelopeInput = z.input<typeof SyncEnvelope>;
