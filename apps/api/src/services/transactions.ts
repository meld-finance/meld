import {
  addDays,
  daysBetween,
  TransactionQuery,
  UNCATEGORIZED,
  type CardPaymentBreakdown,
  type CardPaymentBreakdownQuery,
  type LinkedCardPayment,
  type LinkedLoanPayment,
  type Transaction,
  type TransactionPage,
  type TransactionSort,
} from '@meld/shared';
import type { z } from 'zod';
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client';
import { accounts, autopayLinks, institutions, liabilities, transactions } from '../db/schema';
import {
  isBankPaymentOutflow,
  isCardPaymentInflow,
  matchBankPaymentsToCards,
  resolveCardPaymentCycle,
  summarizeBreakdown,
  type PaymentTxnLike,
} from '../lib/card-payment-breakdown';
import { round2 } from '../lib/format';
import { HttpError } from '../lib/http';
import type { CardStatement } from '../lib/recurring';

export const effectiveCategory = sql<string | null>`coalesce(${transactions.category}, ${transactions.plaidCategoryPrimary})`;
/**
 * `effectiveCategory` with uncategorized transactions grouped under UNCATEGORIZED, for totals.
 * The literal is inlined, not a bind parameter, so the expression can appear in GROUP BY.
 */
export const categoryKey = sql<string>`coalesce(${transactions.category}, ${transactions.plaidCategoryPrimary}, ${sql.raw(`'${UNCATEGORIZED}'`)})`;
/** The user's subcategory, else Plaid's detailed category as long as the category is still Plaid's. */
export const effectiveSubcategory = sql<string | null>`coalesce(${transactions.subcategory}, case when ${transactions.category} is null or ${transactions.category} = ${transactions.plaidCategoryPrimary} then ${transactions.plaidCategoryDetailed} end)`;
/** Your share of a transaction on a jointly held account; needs `accounts` joined. */
export const ownedAmount = sql`${transactions.amount} * coalesce(${accounts.ownershipPercent}, 100) / 100`;

const TRANSFERS = ['TRANSFER_IN', 'TRANSFER_OUT'];
/** Paying a card moves money between your own accounts; the card purchases are the spending. */
const CARD_PAYMENT_DETAILED = 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT';

/**
 * Transactions that count toward cash flow: everyday (cash + card) accounts,
 * excluding transfers and card payments. A user override wins over Plaid's
 * classification, so recategorizing a transfer brings it back in. Needs `accounts` joined.
 */
export const countsTowardCashflow = and(
  inArray(accounts.type, ['depository', 'credit']),
  eq(accounts.hidden, false),
  sql`${categoryKey} not in (${sql.join(TRANSFERS.map((t) => sql`${t}`), sql`, `)})`,
  sql`not (${transactions.category} is null and ${transactions.plaidCategoryDetailed} is not distinct from ${CARD_PAYMENT_DETAILED})`,
)!;

export function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

type TransactionFilters = Partial<
  Pick<
    z.output<typeof TransactionQuery>,
    | 'accountId'
    | 'linkedLoanAccountId'
    | 'from'
    | 'to'
    | 'category'
    | 'subcategory'
    | 'cashflow'
    | 'verified'
    | 'search'
    | 'flow'
    | 'minAmount'
    | 'maxAmount'
  >
>;

/** Filters shared by listing and aggregation; hidden accounts are always excluded. */
function transactionFilters(q: TransactionFilters) {
  return and(
    eq(accounts.hidden, false),
    q.accountId ? eq(transactions.accountId, q.accountId) : undefined,
    q.linkedLoanAccountId ? eq(transactions.linkedLoanAccountId, q.linkedLoanAccountId) : undefined,
    q.from ? gte(transactions.date, q.from) : undefined,
    q.to ? lte(transactions.date, q.to) : undefined,
    q.category ? eq(categoryKey, q.category) : undefined,
    q.subcategory ? eq(effectiveSubcategory, q.subcategory) : undefined,
    q.cashflow ? countsTowardCashflow : undefined,
    q.verified !== undefined ? eq(transactions.categoryVerified, q.verified) : undefined,
    q.flow === 'outflow' ? gt(transactions.amount, 0) : q.flow === 'inflow' ? lt(transactions.amount, 0) : undefined,
    q.minAmount !== undefined ? sql`abs(${transactions.amount}) >= ${q.minAmount}` : undefined,
    q.maxAmount !== undefined ? sql`abs(${transactions.amount}) <= ${q.maxAmount}` : undefined,
    q.search
      ? or(
          ilike(transactions.name, `%${escapeLike(q.search)}%`),
          ilike(transactions.merchantName, `%${escapeLike(q.search)}%`),
        )
      : undefined,
  ) as SQL;
}

const transactionColumns = {
  id: transactions.id,
  accountId: transactions.accountId,
  accountName: accounts.name,
  accountOfficialName: accounts.officialName,
  institutionName: institutions.name,
  accountMask: accounts.mask,
  amount: transactions.amount,
  currency: transactions.currency,
  date: transactions.date,
  name: transactions.name,
  merchantName: transactions.merchantName,
  category: effectiveCategory,
  categoryOverridden: sql<boolean>`${transactions.category} is not null`,
  subcategory: effectiveSubcategory,
  categoryRuleId: transactions.categoryRuleId,
  categoryVerified: transactions.categoryVerified,
  pending: transactions.pending,
  notes: transactions.notes,
};

type RawTransactionRow = Omit<Transaction, 'linkedCardPayment' | 'linkedLoanPayment'> & {
  plaidCategoryPrimary: string | null;
  plaidCategoryDetailed: string | null;
  linkedLoanAccountId?: string | null;
};

function toTransactionDto(
  row: RawTransactionRow,
  linkedCardPayment: LinkedCardPayment | null,
  linkedLoanPayment: LinkedLoanPayment | null = null,
): Transaction {
  const { plaidCategoryPrimary: _p, plaidCategoryDetailed: _d, linkedLoanAccountId: _l, ...rest } = row;
  return { ...rest, linkedCardPayment, linkedLoanPayment };
}

async function resolveLinkedLoanPayments(db: Db, loanIds: string[]): Promise<Map<string, LinkedLoanPayment>> {
  const unique = [...new Set(loanIds)];
  if (!unique.length) return new Map();
  const rows = await db
    .select({
      accountId: accounts.id,
      accountName: accounts.name,
      accountOfficialName: accounts.officialName,
      institutionName: institutions.name,
      accountMask: accounts.mask,
    })
    .from(accounts)
    .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(inArray(accounts.id, unique));
  return new Map(rows.map((r) => [r.accountId, r]));
}

async function resolveLinkedCardPayments(db: Db, bankPayments: PaymentTxnLike[]): Promise<Map<string, LinkedCardPayment>> {
  if (!bankPayments.length) return new Map();

  let minDate = bankPayments[0]!.date;
  let maxDate = bankPayments[0]!.date;
  const fundingIds = new Set<string>();
  for (const p of bankPayments) {
    if (p.date < minDate) minDate = p.date;
    if (p.date > maxDate) maxDate = p.date;
    fundingIds.add(p.accountId);
  }

  const [creditAccounts, linkRows, cardInflowRows] = await Promise.all([
    db
      .select({
        accountId: accounts.id,
        accountName: accounts.name,
        accountOfficialName: accounts.officialName,
        institutionName: institutions.name,
        accountMask: accounts.mask,
      })
      .from(accounts)
      .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
      .where(and(eq(accounts.type, 'credit'), eq(accounts.hidden, false))),
    db
      .select({
        fundingAccountId: autopayLinks.fundingAccountId,
        payeeAccountId: autopayLinks.payeeAccountId,
      })
      .from(autopayLinks)
      .where(inArray(autopayLinks.fundingAccountId, [...fundingIds])),
    db
      .select({
        id: transactions.id,
        accountId: transactions.accountId,
        date: transactions.date,
        amount: transactions.amount,
        name: transactions.name,
        merchantName: transactions.merchantName,
        category: effectiveCategory,
        plaidCategoryPrimary: transactions.plaidCategoryPrimary,
        plaidCategoryDetailed: transactions.plaidCategoryDetailed,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(accounts.type, 'credit'),
          eq(accounts.hidden, false),
          lt(transactions.amount, 0),
          gte(transactions.date, addDays(minDate, -5)),
          lte(transactions.date, addDays(maxDate, 5)),
        ),
      ),
  ]);

  if (!creditAccounts.length) return new Map();

  const cardPayments = cardInflowRows.filter(isCardPaymentInflow);
  return matchBankPaymentsToCards({
    bankPayments,
    cardPayments,
    creditAccounts,
    autopayLinks: linkRows,
  });
}

function transactionOrder(sort: TransactionSort = 'date_desc') {
  const absAmount = sql`abs(${transactions.amount})`;
  switch (sort) {
    case 'date_asc':
      return [asc(transactions.date), asc(transactions.createdAt), asc(transactions.id)];
    case 'amount_desc':
      return [desc(absAmount), desc(transactions.date), desc(transactions.id)];
    case 'amount_asc':
      return [asc(absAmount), desc(transactions.date), desc(transactions.id)];
    case 'date_desc':
    default:
      return [desc(transactions.date), desc(transactions.createdAt), desc(transactions.id)];
  }
}

/** Expects parsed input (limit and offset defaulted). */
export async function queryTransactions(
  db: Db,
  q: Omit<z.output<typeof TransactionQuery>, 'sort'> & { sort?: TransactionSort },
): Promise<TransactionPage> {
  const where = transactionFilters(q);
  const [rows, [totalRow]] = await Promise.all([
    db
      .select({
        ...transactionColumns,
        accountType: accounts.type,
        plaidCategoryPrimary: transactions.plaidCategoryPrimary,
        plaidCategoryDetailed: transactions.plaidCategoryDetailed,
        linkedLoanAccountId: transactions.linkedLoanAccountId,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
      .where(where)
      .orderBy(...transactionOrder(q.sort))
      .limit(q.limit)
      .offset(q.offset),
    db
      .select({
        total: count(),
        outflows: sql<number>`coalesce(sum(${transactions.amount}) filter (where ${transactions.amount} > 0), 0)::float8`,
        inflows: sql<number>`coalesce(-sum(${transactions.amount}) filter (where ${transactions.amount} < 0), 0)::float8`,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(where),
  ]);

  const candidates = rows.filter((r) => r.accountType === 'depository' && isBankPaymentOutflow(r));
  const loanIds = rows.map((r) => r.linkedLoanAccountId).filter((id): id is string => Boolean(id));
  const [matches, loanMap] = await Promise.all([
    candidates.length ? resolveLinkedCardPayments(db, candidates) : Promise.resolve(new Map<string, LinkedCardPayment>()),
    loanIds.length ? resolveLinkedLoanPayments(db, loanIds) : Promise.resolve(new Map<string, LinkedLoanPayment>()),
  ]);

  return {
    transactions: rows.map(({ accountType: _t, ...rest }) =>
      toTransactionDto(rest, matches.get(rest.id) ?? null, rest.linkedLoanAccountId ? (loanMap.get(rest.linkedLoanAccountId) ?? null) : null),
    ),
    total: totalRow?.total ?? 0,
    summary: {
      outflows: round2(totalRow?.outflows ?? 0),
      inflows: round2(totalRow?.inflows ?? 0),
    },
  };
}

/** Resolves a bank card-payment transaction into the linked card's billing-cycle charges and totals. */
export async function getCardPaymentBreakdown(
  db: Db,
  transactionId: string,
  query: z.output<typeof CardPaymentBreakdownQuery> = {},
): Promise<CardPaymentBreakdown> {
  if (query.from && query.to) {
    if (query.from > query.to) throw new HttpError(400, 'Start date must be on or before end date');
    if (daysBetween(query.from, query.to) > 366) throw new HttpError(400, 'Date range cannot exceed 366 days');
  }

  const [paymentRow] = await db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountName: accounts.name,
      accountOfficialName: accounts.officialName,
      institutionName: institutions.name,
      accountMask: accounts.mask,
      accountType: accounts.type,
      date: transactions.date,
      amount: transactions.amount,
      currency: transactions.currency,
      name: transactions.name,
      merchantName: transactions.merchantName,
      category: effectiveCategory,
      plaidCategoryPrimary: transactions.plaidCategoryPrimary,
      plaidCategoryDetailed: transactions.plaidCategoryDetailed,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(and(eq(transactions.id, transactionId), eq(accounts.hidden, false)));

  if (!paymentRow) throw new HttpError(404, 'Transaction not found');
  if (paymentRow.accountType !== 'depository' || paymentRow.amount <= 0) {
    throw new HttpError(404, 'No linked credit card found for this payment');
  }

  // Include nearby bank payment outflows so tie-breaking matches queryTransactions deterministically.
  const nearbyRows = await db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      date: transactions.date,
      amount: transactions.amount,
      name: transactions.name,
      merchantName: transactions.merchantName,
      category: effectiveCategory,
      plaidCategoryPrimary: transactions.plaidCategoryPrimary,
      plaidCategoryDetailed: transactions.plaidCategoryDetailed,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        eq(accounts.type, 'depository'),
        eq(accounts.hidden, false),
        sql`${transactions.amount} > 0`,
        gte(transactions.date, addDays(paymentRow.date, -5)),
        lte(transactions.date, addDays(paymentRow.date, 5)),
      ),
    );

  const candidatesById = new Map<string, PaymentTxnLike>();
  candidatesById.set(paymentRow.id, paymentRow);
  for (const r of nearbyRows) {
    if (isBankPaymentOutflow(r)) candidatesById.set(r.id, r);
  }

  const matches = await resolveLinkedCardPayments(db, [...candidatesById.values()]);
  const card = matches.get(paymentRow.id);
  if (!card) throw new HttpError(404, 'No linked credit card found for this payment');

  const anchorDate = card.cardPaymentDate ?? paymentRow.date;
  const earliestAnchor = addDays(anchorDate, -100);
  const latestAnchor = addDays(anchorDate, 5);
  const fetchFrom =
    query.from && query.to
      ? query.from
      : query.from && query.from < earliestAnchor
        ? query.from
        : earliestAnchor;
  const fetchTo =
    query.from && query.to ? query.to : query.to && query.to > latestAnchor ? query.to : latestAnchor;

  const [liability, autopay, earliestRow, cardTxnRows] = await Promise.all([
    db.query.liabilities.findFirst({
      where: eq(liabilities.accountId, card.accountId),
      columns: { nextPaymentDueDate: true, details: true },
    }),
    db.query.autopayLinks.findFirst({
      where: eq(autopayLinks.payeeAccountId, card.accountId),
      columns: { amountRule: true },
    }),
    db
      .select({ first: sql<string>`min(${transactions.date})::text` })
      .from(transactions)
      .where(eq(transactions.accountId, card.accountId)),
    db
      .select({
        ...transactionColumns,
        plaidCategoryPrimary: transactions.plaidCategoryPrimary,
        plaidCategoryDetailed: transactions.plaidCategoryDetailed,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
      .where(and(eq(transactions.accountId, card.accountId), gte(transactions.date, fetchFrom), lte(transactions.date, fetchTo))),
  ]);

  const paymentInflows: RawTransactionRow[] = [];
  const nonPaymentRows: RawTransactionRow[] = [];
  for (const r of cardTxnRows) {
    if (isCardPaymentInflow(r)) paymentInflows.push(r);
    else nonPaymentRows.push(r);
  }

  const prevCutoff = addDays(anchorDate, -10);
  let prevCardPaymentDate: string | null = null;
  for (const p of paymentInflows) {
    if (p.date < prevCutoff && (!prevCardPaymentDate || p.date > prevCardPaymentDate)) {
      prevCardPaymentDate = p.date;
    }
  }

  const cycle = resolveCardPaymentCycle({
    paymentDate: paymentRow.date,
    paymentAmount: paymentRow.amount,
    cardPaymentDate: card.cardPaymentDate,
    statementDate: (liability?.details as CardStatement | null)?.last_statement_issue_date ?? null,
    nextPaymentDueDate: liability?.nextPaymentDueDate ?? null,
    autopayRule: autopay?.amountRule ?? null,
    paymentDescription: `${paymentRow.merchantName ?? ''} ${paymentRow.name}`,
    prevCardPaymentDate,
    charges: nonPaymentRows.map((r) => ({ date: r.date, amount: r.amount, pending: r.pending })),
    earliestCardDate: earliestRow[0]?.first ?? null,
    customFrom: query.from,
    customTo: query.to,
  });

  if (daysBetween(cycle.from, cycle.to) > 366) {
    throw new HttpError(400, 'Date range cannot exceed 366 days');
  }

  const inCycle = nonPaymentRows
    .filter((r) => r.date >= cycle.from && r.date <= cycle.to)
    .sort((a, b) => b.date.localeCompare(a.date) || Math.abs(b.amount) - Math.abs(a.amount) || b.id.localeCompare(a.id))
    .map((r) => toTransactionDto(r, null));

  const summary = summarizeBreakdown(inCycle);

  return {
    payment: {
      id: paymentRow.id,
      accountId: paymentRow.accountId,
      accountName: paymentRow.accountName,
      accountOfficialName: paymentRow.accountOfficialName,
      institutionName: paymentRow.institutionName,
      accountMask: paymentRow.accountMask,
      date: paymentRow.date,
      amount: paymentRow.amount,
      currency: paymentRow.currency,
      name: paymentRow.name,
      merchantName: paymentRow.merchantName,
    },
    card,
    cycle,
    netTotal: summary.netTotal,
    chargesTotal: summary.chargesTotal,
    creditsTotal: summary.creditsTotal,
    categories: summary.categories,
    transactions: inCycle,
  };
}

/**
 * Totals by merchant (Plaid sign: positive = money out), largest outflows first.
 * Transactions on shared accounts count at your ownership share.
 */
export async function totalsByMerchant(db: Db, q: TransactionFilters, limit = 25) {
  const merchant = sql<string>`coalesce(${transactions.merchantName}, ${transactions.name})`;
  const total = sql<number>`round(sum(${ownedAmount}), 2)`.mapWith(Number);
  return db
    .select({ merchant, total, count: count() })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(transactionFilters(q))
    .groupBy(merchant)
    .orderBy(desc(total))
    .limit(limit);
}

export async function listCategories(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ category: effectiveCategory })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(eq(accounts.hidden, false), sql`${effectiveCategory} is not null`))
    .orderBy(effectiveCategory);
  return rows.map((r) => r.category!);
}

/** Distinct subcategories in use under `category`, for picking one. */
export async function listSubcategories(db: Db, category: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ subcategory: effectiveSubcategory })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(eq(accounts.hidden, false), eq(categoryKey, category), sql`${effectiveSubcategory} is not null`))
    .orderBy(effectiveSubcategory);
  return rows.map((r) => r.subcategory!);
}
