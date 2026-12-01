import { z } from 'zod';
import { TaxTreatment } from './account-subtypes';
import { PassiveTaxBucket } from './investments';
import { ComparisonPeriodFields } from './overview';

export const IncomeBucketTotals = z.object({
  bankInterest: z.number(),
  previousBankInterest: z.number(),
  settlementInterest: z.number(),
  previousSettlementInterest: z.number(),
  dividends: z.number(),
  previousDividends: z.number(),
  bondInterest: z.number(),
  previousBondInterest: z.number(),
  reinvested: z.number(),
  previousReinvested: z.number(),
  paidOut: z.number(),
  previousPaidOut: z.number(),
  total: z.number(),
  previousTotal: z.number(),
});
export type IncomeBucketTotals = z.infer<typeof IncomeBucketTotals>;

export const PassiveIncomeAccount = z.object({
  accountId: z.string().uuid(),
  accountName: z.string(),
  accountOfficialName: z.string().nullable().default(null),
  institutionName: z.string().nullable().default(null),
  accountMask: z.string().nullable().default(null),
  accountType: z.enum(['depository', 'investment']),
  accountSubtype: z.string().nullable(),
  taxTreatment: TaxTreatment,
  bucket: PassiveTaxBucket,
  bankInterest: z.number(),
  settlementInterest: z.number(),
  dividends: z.number(),
  bondInterest: z.number(),
  reinvested: z.number(),
  total: z.number(),
  previous: z.number(),
});
export type PassiveIncomeAccount = z.infer<typeof PassiveIncomeAccount>;

export const IncomeSummary = z.object({
  ...ComparisonPeriodFields,
  deposits: z.object({
    amount: z.number(),
    previous: z.number(),
    bankInterest: z.number(),
    previousBankInterest: z.number(),
    subcategories: z.array(z.object({ subcategory: z.string().nullable(), amount: z.number(), previous: z.number() })),
    sources: z.array(z.object({ source: z.string(), count: z.number().int(), amount: z.number(), previous: z.number() })),
  }),
  passive: z.object({
    taxable: IncomeBucketTotals,
    retirement: IncomeBucketTotals,
    total: z.number(),
    previousTotal: z.number(),
    byAccount: z.array(PassiveIncomeAccount),
    taxableSalesCount: z.number().int(),
  }),
});
export type IncomeSummary = z.infer<typeof IncomeSummary>;
