import {
  isCashSecurity,
  passiveTaxBucket,
  taxTreatment,
  type IncomeBucketTotals,
  type IncomeSummary,
  type PassiveIncomeAccount,
  type PassiveTaxBucket,
} from '@meld/shared';
import { and, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { accounts, investmentTransactions, securities, transactions } from '../db/schema';
import { effectiveAccountSubtype } from './accounts';
import { DIVIDEND_SUBTYPES, INTEREST_SUBTYPES, REINVEST_SUBTYPES } from './investments';
import { getCategoryDetail, shiftYears } from './overview';
import { categoryKey, countsTowardCashflow, effectiveSubcategory, ownedAmount } from './transactions';

const INCOME = 'INCOME';
const INTEREST = 'INCOME_INTEREST_EARNED';
const round2 = (n: number) => Math.round(n * 100) / 100;

type BucketAccumulator = {
  bankInterest: number;
  previousBankInterest: number;
  settlementInterest: number;
  previousSettlementInterest: number;
  dividends: number;
  previousDividends: number;
  bondInterest: number;
  previousBondInterest: number;
  reinvested: number;
  previousReinvested: number;
};

const emptyBucket = (): BucketAccumulator => ({
  bankInterest: 0,
  previousBankInterest: 0,
  settlementInterest: 0,
  previousSettlementInterest: 0,
  dividends: 0,
  previousDividends: 0,
  bondInterest: 0,
  previousBondInterest: 0,
  reinvested: 0,
  previousReinvested: 0,
});

function finalizeBucket(b: BucketAccumulator): IncomeBucketTotals {
  const invCurrent = b.settlementInterest + b.dividends + b.bondInterest;
  const invPrevious = b.previousSettlementInterest + b.previousDividends + b.previousBondInterest;
  return {
    bankInterest: round2(b.bankInterest),
    previousBankInterest: round2(b.previousBankInterest),
    settlementInterest: round2(b.settlementInterest),
    previousSettlementInterest: round2(b.previousSettlementInterest),
    dividends: round2(b.dividends),
    previousDividends: round2(b.previousDividends),
    bondInterest: round2(b.bondInterest),
    previousBondInterest: round2(b.previousBondInterest),
    reinvested: round2(b.reinvested),
    previousReinvested: round2(b.previousReinvested),
    paidOut: round2(b.bankInterest + Math.max(invCurrent - b.reinvested, 0)),
    previousPaidOut: round2(b.previousBankInterest + Math.max(invPrevious - b.previousReinvested, 0)),
    total: round2(b.bankInterest + invCurrent),
    previousTotal: round2(b.previousBankInterest + invPrevious),
  };
}

/**
 * Combines cash-flow income deposits (paychecks, contractor, bank interest, etc.) with
 * passive/investment income across depository and investment accounts, split into Taxable vs. Retirement.
 */
export async function getIncomeSummary(db: Db, from: string, to: string): Promise<IncomeSummary> {
  const previousFrom = shiftYears(from, -1);
  const previousTo = shiftYears(to, -1);

  const inBankCurrent = and(gte(transactions.date, from), lte(transactions.date, to));
  const inBankPrevious = and(gte(transactions.date, previousFrom), lte(transactions.date, previousTo));
  const inInvCurrent = and(gte(investmentTransactions.date, from), lte(investmentTransactions.date, to));
  const inInvPrevious = and(gte(investmentTransactions.date, previousFrom), lte(investmentTransactions.date, previousTo));
  const invShare = sql<number>`coalesce(${accounts.ownershipPercent}, 100) / 100`;

  const [detail, bankInterestRows, invRows, saleRows] = await Promise.all([
    getCategoryDetail(db, INCOME, from, to),
    db
      .select({
        accountId: accounts.id,
        accountName: accounts.name,
        accountType: accounts.type,
        accountSubtype: effectiveAccountSubtype,
        amount: sql<number>`coalesce(sum(-${ownedAmount}) filter (where ${inBankCurrent}), 0)::float8`,
        previous: sql<number>`coalesce(sum(-${ownedAmount}) filter (where ${inBankPrevious}), 0)::float8`,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          countsTowardCashflow,
          eq(categoryKey, INCOME),
          eq(effectiveSubcategory, INTEREST),
          or(inBankCurrent, inBankPrevious),
        ),
      )
      .groupBy(accounts.id, accounts.name, accounts.type, accounts.subtype, accounts.subtypeOverride),
    db
      .select({
        accountId: accounts.id,
        accountName: accounts.name,
        accountSubtype: effectiveAccountSubtype,
        securityId: investmentTransactions.securityId,
        ticker: securities.tickerSymbol,
        securityType: securities.type,
        securityName: securities.name,
        securityProfile: securities.profile,
        date: investmentTransactions.date,
        subtype: investmentTransactions.subtype,
        amount: sql<number>`(coalesce(${investmentTransactions.amount}, 0) * ${invShare})::float8`,
      })
      .from(investmentTransactions)
      .innerJoin(accounts, eq(accounts.id, investmentTransactions.accountId))
      .leftJoin(securities, eq(securities.id, investmentTransactions.securityId))
      .where(
        and(
          eq(accounts.hidden, false),
          or(inInvCurrent, inInvPrevious),
          inArray(investmentTransactions.subtype, [...DIVIDEND_SUBTYPES, ...INTEREST_SUBTYPES, ...REINVEST_SUBTYPES]),
        ),
      ),
    db
      .select({
        accountSubtype: effectiveAccountSubtype,
        ticker: securities.tickerSymbol,
        securityType: securities.type,
        securityName: securities.name,
        securityProfile: securities.profile,
      })
      .from(investmentTransactions)
      .innerJoin(accounts, eq(accounts.id, investmentTransactions.accountId))
      .leftJoin(securities, eq(securities.id, investmentTransactions.securityId))
      .where(
        and(
          eq(accounts.hidden, false),
          eq(investmentTransactions.type, 'sell'),
          gte(investmentTransactions.date, from),
          lte(investmentTransactions.date, to),
        ),
      ),
  ]);

  const buckets: Record<PassiveTaxBucket, BucketAccumulator> = {
    taxable: emptyBucket(),
    retirement: emptyBucket(),
  };
  const byAccount = new Map<string, Omit<PassiveIncomeAccount, 'total'>>();

  const ensureAccount = (p: {
    accountId: string;
    accountName: string;
    accountType: 'depository' | 'investment';
    accountSubtype: string | null;
  }) => {
    let row = byAccount.get(p.accountId);
    if (!row) {
      const bucket = passiveTaxBucket(p.accountType, p.accountSubtype);
      const treatment =
        p.accountType === 'depository'
          ? p.accountSubtype?.toLowerCase() === 'hsa'
            ? 'tax_free'
            : 'taxable'
          : taxTreatment(p.accountSubtype);
      row = {
        accountId: p.accountId,
        accountName: p.accountName,
        accountType: p.accountType,
        accountSubtype: p.accountSubtype,
        taxTreatment: treatment,
        bucket,
        bankInterest: 0,
        settlementInterest: 0,
        dividends: 0,
        bondInterest: 0,
        reinvested: 0,
        previous: 0,
      };
      byAccount.set(p.accountId, row);
    }
    return row;
  };

  let bankInterest = 0;
  let previousBankInterest = 0;
  for (const r of bankInterestRows) {
    bankInterest += r.amount;
    previousBankInterest += r.previous;
    const acct = ensureAccount({
      accountId: r.accountId,
      accountName: r.accountName,
      accountType: r.accountType === 'investment' ? 'investment' : 'depository',
      accountSubtype: r.accountSubtype,
    });
    acct.bankInterest += r.amount;
    acct.previous += r.previous;
    const b = buckets[acct.bucket];
    b.bankInterest += r.amount;
    b.previousBankInterest += r.previous;
  }

  for (const r of invRows) {
    const isReinvest = REINVEST_SUBTYPES.includes(r.subtype!);
    const amount = isReinvest ? r.amount : -r.amount;
    const isInterestSubtype = INTEREST_SUBTYPES.includes(r.subtype!);
    const isCash = isCashSecurity({
      ticker: r.ticker,
      securityType: r.securityType,
      name: r.securityName,
      profile: r.securityProfile,
    });
    const kind: 'reinvested' | 'settlementInterest' | 'bondInterest' | 'dividends' = isReinvest
      ? 'reinvested'
      : isCash || (isInterestSubtype && !r.securityId)
        ? 'settlementInterest'
        : isInterestSubtype
          ? 'bondInterest'
          : 'dividends';

    const acct = ensureAccount({
      accountId: r.accountId,
      accountName: r.accountName,
      accountType: 'investment',
      accountSubtype: r.accountSubtype,
    });
    const b = buckets[acct.bucket];

    const inCurrent = r.date >= from && r.date <= to;
    const inPrevious = r.date >= previousFrom && r.date <= previousTo;
    if (inCurrent) {
      acct[kind] += amount;
      b[kind] += amount;
    }
    if (inPrevious) {
      if (kind === 'reinvested') {
        b.previousReinvested += amount;
      } else {
        acct.previous += amount;
        if (kind === 'settlementInterest') b.previousSettlementInterest += amount;
        else if (kind === 'bondInterest') b.previousBondInterest += amount;
        else b.previousDividends += amount;
      }
    }
  }

  const taxable = finalizeBucket(buckets.taxable);
  const retirement = finalizeBucket(buckets.retirement);
  const accountList: PassiveIncomeAccount[] = [...byAccount.values()]
    .map((a) => ({
      ...a,
      bankInterest: round2(a.bankInterest),
      settlementInterest: round2(a.settlementInterest),
      dividends: round2(a.dividends),
      bondInterest: round2(a.bondInterest),
      reinvested: round2(a.reinvested),
      total: round2(a.bankInterest + a.settlementInterest + a.dividends + a.bondInterest),
      previous: round2(a.previous),
    }))
    .filter((a) => a.total > 0 || a.previous > 0)
    .sort((a, b) => b.total - a.total || b.previous - a.previous);

  const taxableSalesCount = saleRows.filter(
    (r) =>
      passiveTaxBucket('investment', r.accountSubtype) === 'taxable' &&
      !isCashSecurity({
        ticker: r.ticker,
        securityType: r.securityType,
        name: r.securityName,
        profile: r.securityProfile,
      }),
  ).length;

  return {
    from,
    to,
    previousFrom,
    previousTo,
    deposits: {
      amount: detail.amount,
      previous: detail.previous,
      bankInterest: round2(bankInterest),
      previousBankInterest: round2(previousBankInterest),
      subcategories: detail.subcategories,
      sources: detail.merchants.map((m) => ({ source: m.merchant, count: m.count, amount: m.amount, previous: m.previous })),
    },
    passive: {
      taxable,
      retirement,
      total: round2(taxable.total + retirement.total),
      previousTotal: round2(taxable.previousTotal + retirement.previousTotal),
      byAccount: accountList,
      taxableSalesCount,
    },
  };
}
