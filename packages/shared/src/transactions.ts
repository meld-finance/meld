import { z } from 'zod';

export const LinkedCardPayment = z.object({
  accountId: z.string().uuid(),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  cardPaymentTransactionId: z.string().uuid().nullable(),
  cardPaymentDate: z.string().nullable(),
});
export type LinkedCardPayment = z.infer<typeof LinkedCardPayment>;

export const LinkedLoanPayment = z.object({
  accountId: z.string().uuid(),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
});
export type LinkedLoanPayment = z.infer<typeof LinkedLoanPayment>;

export const Transaction = z.object({
  id: z.string().uuid(),
  accountId: z.string().uuid(),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  /** Plaid convention: positive = money out, negative = money in. */
  amount: z.number(),
  currency: z.string(),
  date: z.string(),
  name: z.string(),
  merchantName: z.string().nullable(),
  /** User override when set, otherwise Plaid's primary category. */
  category: z.string().nullable(),
  categoryOverridden: z.boolean(),
  /** User override when set, otherwise Plaid's detailed category while the category is Plaid's. */
  subcategory: z.string().nullable(),
  /** Set when a categorization rule chose the category. */
  categoryRuleId: z.string().uuid().nullable(),
  /** The user has confirmed the category, by setting it by hand or accepting it as is. */
  categoryVerified: z.boolean(),
  pending: z.boolean(),
  notes: z.string().nullable(),
  /** Linked credit card when this bank outflow looks like a card payment. */
  linkedCardPayment: LinkedCardPayment.nullable().optional().default(null),
  /** Manual loan account this bank payment has been marked as paying. */
  linkedLoanPayment: LinkedLoanPayment.nullable().optional().default(null),
});
export type Transaction = z.infer<typeof Transaction>;

export const CardPaymentCycleConfidence = z.enum(['exact', 'statement', 'estimated', 'custom']);
export type CardPaymentCycleConfidence = z.infer<typeof CardPaymentCycleConfidence>;

export const CardPaymentBreakdownCategory = z.object({
  category: z.string(),
  amount: z.number(),
  count: z.number().int(),
});
export type CardPaymentBreakdownCategory = z.infer<typeof CardPaymentBreakdownCategory>;

export const CardPaymentBreakdownQuery = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
export type CardPaymentBreakdownQuery = z.input<typeof CardPaymentBreakdownQuery>;

export const CardPaymentBreakdown = z.object({
  payment: z.object({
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
  }),
  card: LinkedCardPayment,
  cycle: z.object({
    from: z.string(),
    to: z.string(),
    confidence: CardPaymentCycleConfidence,
    difference: z.number(),
    historyIncomplete: z.boolean(),
  }),
  netTotal: z.number(),
  chargesTotal: z.number(),
  creditsTotal: z.number(),
  categories: z.array(CardPaymentBreakdownCategory),
  transactions: z.array(Transaction),
});
export type CardPaymentBreakdown = z.infer<typeof CardPaymentBreakdown>;

export const TransactionFlow = z.enum(['outflow', 'inflow']);
export type TransactionFlow = z.infer<typeof TransactionFlow>;

export const TransactionSort = z.enum(['date_desc', 'date_asc', 'amount_desc', 'amount_asc']);
export type TransactionSort = z.infer<typeof TransactionSort>;

export const TransactionQuery = z
  .object({
    accountId: z.string().uuid().optional(),
    /** Only transactions marked as payments on this manual loan account. */
    linkedLoanAccountId: z.string().uuid().optional(),
    search: z.string().trim().min(1).optional(),
    category: z.string().optional(),
    subcategory: z.string().optional(),
    /** Only transactions that count toward cash flow (cash and card accounts, no transfers or card payments). */
    cashflow: z.stringbool().optional(),
    /** Only transactions whose category the user has (true) or hasn't (false) confirmed. */
    verified: z.stringbool().optional(),
    flow: TransactionFlow.optional(),
    minAmount: z.coerce.number().min(0).optional(),
    maxAmount: z.coerce.number().min(0).optional(),
    sort: TransactionSort.default('date_desc'),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .refine(
    (q) => q.minAmount === undefined || q.maxAmount === undefined || q.minAmount <= q.maxAmount,
    'minAmount must not exceed maxAmount',
  )
  .refine((q) => !q.from || !q.to || q.from <= q.to, 'from must not be after to');
export type TransactionQuery = z.input<typeof TransactionQuery>;

export const TransactionPage = z.object({
  transactions: z.array(Transaction),
  total: z.number().int(),
  summary: z.object({ outflows: z.number(), inflows: z.number() }).optional(),
});
export type TransactionPage = z.infer<typeof TransactionPage>;

export const TransactionUpdate = z.object({
  /** null clears the override and falls back to Plaid's category. */
  category: z.string().trim().min(1).nullable().optional(),
  subcategory: z.string().trim().min(1).nullable().optional(),
  /** true accepts the current category as correct; setting a category verifies it too. */
  categoryVerified: z.boolean().optional(),
  notes: z.string().nullable().optional(),
  /** Mark this bank outflow as a payment on a manually tracked loan; null unlinks it. */
  linkedLoanAccountId: z.string().uuid().nullable().optional(),
  /** When linking to a manual loan, also reduce the loan's principal balance by the estimated principal portion. */
  applyToLoanBalance: z.boolean().optional(),
});
export type TransactionUpdate = z.infer<typeof TransactionUpdate>;

/** The uncategorized bucket in totals; transactions themselves report a null category. */
export const UNCATEGORIZED = 'UNCATEGORIZED';

export const CategoryRuleInput = z.object({
  /** Matched case-insensitively anywhere in the merchant name or description. */
  pattern: z.string().trim().min(2),
  category: z.string().trim().min(1),
  subcategory: z.string().trim().min(1).nullable().optional(),
});
export type CategoryRuleInput = z.infer<typeof CategoryRuleInput>;

export const CategoryRule = CategoryRuleInput.extend({
  id: z.string().uuid(),
  subcategory: z.string().nullable(),
  /** Transactions this rule has categorized. */
  transactionCount: z.number().int(),
});
export type CategoryRule = z.infer<typeof CategoryRule>;

export const CategoryRuleCreate = CategoryRuleInput.extend({
  /** Also recategorize existing matches that weren't categorized by hand. */
  applyToExisting: z.boolean().default(false),
});
export type CategoryRuleCreate = z.input<typeof CategoryRuleCreate>;

export const CategoryRuleResult = z.object({ rule: CategoryRule, updated: z.number().int() });
export type CategoryRuleResult = z.infer<typeof CategoryRuleResult>;
