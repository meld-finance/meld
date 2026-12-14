import {
  addDays,
  addMonths,
  BOND_FUND_SHARE,
  daysBetween,
  InvestmentTransactionQuery,
  isCashSecurity,
  ownedBalance,
  passiveTaxBucket,
  shiftYears,
  taxTreatment,
  type Holding,
  type IncomeTotals,
  type InvestmentAccount,
  type InvestmentIncome,
  type InvestmentsSummary,
  type InvestmentTransactionPage,
  type NetWorthSummary,
  type ProfileResult,
  type TaxTreatment,
} from '@meld/shared';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { AIProvider } from '../ai/provider';
import type { Db } from '../db/client';
import { accounts, balanceSnapshots, holdings, institutions, investmentTransactions, securities } from '../db/schema';
import { round2 } from '../lib/format';
import { localDate } from '../lib/networth';
import { effectiveAccountSubtype, listAccounts, listHoldings, unvestedAmountsByAccount, unvestedHoldingAmount } from './accounts';
import { recentMonths } from './overview';
import { escapeLike } from './transactions';

/** Fund make-up drifts slowly; look again after this long. */
const PROFILE_MAX_AGE_DAYS = 90;
/** Securities per AI call. */
const PROFILE_BATCH = 20;
/** AI calls in flight at once. */
const PROFILE_CONCURRENCY = 3;
/** Without a snapshot this old, there's no meaningful change to show. */
const MIN_CHANGE_DAYS = 30;

/** Visible, non-cash securities that need a (fresh) look inside. */
function needsProfile() {
  const stale = sql`now() - make_interval(days => ${PROFILE_MAX_AGE_DAYS})`;
  // Bond funds profiled before yield and duration were asked for.
  const missingBondStats = sql`(${securities.profile}->'assetClasses'->>'bonds')::float8 >= ${BOND_FUND_SHARE} and ${securities.profile}->'bondStats' is null`;
  return and(
    eq(accounts.hidden, false),
    or(isNull(securities.type), ne(securities.type, 'cash')),
    or(isNull(securities.profiledAt), lt(securities.profiledAt, stale), missingBondStats),
  );
}

async function unprofiledSecurities(db: Db) {
  return db
    .selectDistinct({
      id: securities.id,
      ticker: securities.tickerSymbol,
      name: securities.name,
      type: securities.type,
      subtype: securities.subtype,
      sector: securities.sector,
      industry: securities.industry,
    })
    .from(securities)
    .innerJoin(holdings, eq(holdings.securityId, securities.id))
    .innerJoin(accounts, eq(accounts.id, holdings.accountId))
    .where(needsProfile());
}

/** Investment balances now vs. the snapshot nearest six months ago (or the oldest, if it's at least a month old). */
async function investmentChange(db: Db, current: number, today: string): Promise<InvestmentsSummary['change']> {
  const target = addMonths(today, -6);
  const columns = { date: balanceSnapshots.date, breakdown: balanceSnapshots.breakdown };
  const [before] = await db
    .select(columns)
    .from(balanceSnapshots)
    .where(lte(balanceSnapshots.date, target))
    .orderBy(desc(balanceSnapshots.date))
    .limit(1);
  const snapshot =
    before ??
    (
      await db
        .select(columns)
        .from(balanceSnapshots)
        .where(lte(balanceSnapshots.date, addDays(today, -MIN_CHANGE_DAYS)))
        .orderBy(asc(balanceSnapshots.date))
        .limit(1)
    )[0];
  if (!snapshot) return null;
  const byType = (snapshot.breakdown ?? []) as NetWorthSummary['byType'];
  const previous = byType.find((b) => b.type === 'investment')?.total;
  if (previous === undefined) return null;
  return { since: snapshot.date, previous, current: round2(current) };
}

/** Holdings count only your share of a joint account. */
function ownedHolding(h: Holding, share: number): Holding {
  if (share === 1) return h;
  const scale = (n: number | null) => (n === null ? null : round2(n * share));
  return {
    ...h,
    quantity: h.quantity * share,
    value: scale(h.value),
    costBasis: scale(h.costBasis),
    vestedQuantity: h.vestedQuantity === null ? null : h.vestedQuantity * share,
    vestedValue: scale(h.vestedValue),
  };
}

export async function getInvestmentsSummary(db: Db, ai: AIProvider | null, today = localDate()): Promise<InvestmentsSummary> {
  const [accountList, holdingList, unprofiled, unvestedByAccount] = await Promise.all([
    listAccounts(db, and(eq(accounts.hidden, false), eq(accounts.type, 'investment'))),
    listHoldings(db, eq(accounts.hidden, false)),
    unprofiledSecurities(db),
    unvestedAmountsByAccount(db),
  ]);
  const accountById = new Map(accountList.map((a) => [a.id, a]));
  const owned = holdingList.map((h) => {
    const scaled = ownedHolding(h, (accountById.get(h.accountId)?.ownershipPercent ?? 100) / 100);
    if (unvestedHoldingAmount(scaled) > 0) {
      return { ...scaled, quantity: scaled.vestedQuantity!, value: scaled.vestedValue! };
    }
    return scaled;
  });

  const valueByAccount = new Map<string, number>();
  for (const h of owned) valueByAccount.set(h.accountId, (valueByAccount.get(h.accountId) ?? 0) + (h.value ?? 0));
  for (const a of accountList) {
    if (!valueByAccount.has(a.id)) {
      const excess = unvestedByAccount.get(a.id) ?? 0;
      const adjusted = a.currentBalance === null ? null : Math.max(0, a.currentBalance - excess);
      const bal = ownedBalance({ ...a, currentBalance: adjusted });
      if (bal > 0) valueByAccount.set(a.id, bal);
    }
  }
  const investmentAccounts: InvestmentAccount[] = [...valueByAccount]
    .map(([id, value]) => {
      // Holdings in a non-investment account (rare) still list, under their own account name.
      const a = accountById.get(id);
      const h = owned.find((x) => x.accountId === id);
      const subtype = a ? a.subtype : h!.accountSubtype;
      return {
        id,
        name: a?.name ?? h!.accountName,
        officialName: a?.officialName ?? h?.accountOfficialName ?? null,
        institutionName: a?.institutionName ?? h?.institutionName ?? null,
        mask: a?.mask ?? h?.accountMask ?? null,
        subtype,
        taxTreatment: taxTreatment(subtype),
        value: round2(value),
      };
    })
    .sort((a, b) => b.value - a.value);

  const currentBalance = accountList.reduce((sum, a) => {
    const excess = unvestedByAccount.get(a.id) ?? 0;
    const adjusted = a.currentBalance === null ? null : Math.max(0, a.currentBalance - excess);
    return sum + ownedBalance({ ...a, currentBalance: adjusted });
  }, 0);
  return {
    totalValue: round2(investmentAccounts.reduce((sum, a) => sum + a.value, 0)),
    holdings: owned,
    accounts: investmentAccounts,
    change: await investmentChange(db, currentBalance, today),
    unprofiled: unprofiled.length,
    canProfile: ai !== null,
  };
}

// One lookup at a time; a second caller shares the run in flight.
let profiling: Promise<ProfileResult> | null = null;

/** Asks the AI what's inside each held security that hasn't been looked at recently. */
export function profileSecurities(db: Db, ai: AIProvider): Promise<ProfileResult> {
  profiling ??= runProfiling(db, ai).finally(() => {
    profiling = null;
  });
  return profiling;
}

async function runProfiling(db: Db, ai: AIProvider): Promise<ProfileResult> {
  const pending = await unprofiledSecurities(db);
  const batches = Array.from({ length: Math.ceil(pending.length / PROFILE_BATCH) }, (_, i) =>
    pending.slice(i * PROFILE_BATCH, (i + 1) * PROFILE_BATCH),
  );
  let profiled = 0;
  let unrecognized = 0;
  const work = async (batch: typeof pending) => {
    const profiles = await ai.profileSecurities(batch);
    const now = new Date();
    await db.transaction(async (tx) => {
      for (const [n, s] of batch.entries()) {
        const profile = profiles[n] ?? null;
        if (profile) profiled++;
        else unrecognized++;
        // A security the AI didn't recognize is marked too, so it isn't asked about again until it's stale.
        await tx.update(securities).set({ profile, profiledAt: now }).where(eq(securities.id, s.id));
      }
    });
  };
  for (let i = 0; i < batches.length; i += PROFILE_CONCURRENCY) {
    await Promise.all(batches.slice(i, i + PROFILE_CONCURRENCY).map(work));
  }
  return { profiled, unrecognized };
}

// --- Income -----------------------------------------------------------------------

/** Plaid investment transaction subtypes that are income, and those that put it back to work. */
export const DIVIDEND_SUBTYPES = [
  'dividend',
  'qualified dividend',
  'non-qualified dividend',
  'long-term capital gain',
  'short-term capital gain',
];
export const INTEREST_SUBTYPES = ['interest'];
export const REINVEST_SUBTYPES = [
  'dividend reinvestment',
  'interest reinvestment',
  'long-term capital gain reinvestment',
  'short-term capital gain reinvestment',
];

/** Less history than this is too little to scale up to a year. */
const MIN_ANNUALIZE_DAYS = 28;

const zero = (): IncomeTotals => ({ dividends: 0, interest: 0, reinvested: 0 });

function roundTotals<T extends IncomeTotals>(t: T): T {
  return { ...t, dividends: round2(t.dividends), interest: round2(t.interest), reinvested: round2(t.reinvested) };
}

/** Loads visible investment income transactions matching `dateFilter` (dividends, interest, reinvestments). */
export function fetchInvestmentIncomeRows(db: Db, dateFilter: SQL) {
  const share = sql<number>`coalesce(${accounts.ownershipPercent}, 100) / 100`;
  return db
    .select({
      accountId: accounts.id,
      accountName: accounts.name,
      accountOfficialName: accounts.officialName,
      institutionName: institutions.name,
      accountMask: accounts.mask,
      accountSubtype: effectiveAccountSubtype,
      securityId: investmentTransactions.securityId,
      ticker: securities.tickerSymbol,
      securityType: securities.type,
      securityName: securities.name,
      securityProfile: securities.profile,
      date: investmentTransactions.date,
      subtype: investmentTransactions.subtype,
      amount: sql<number>`(coalesce(${investmentTransactions.amount}, 0) * ${share})::float8`,
    })
    .from(investmentTransactions)
    .innerJoin(accounts, eq(accounts.id, investmentTransactions.accountId))
    .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
    .leftJoin(securities, eq(securities.id, investmentTransactions.securityId))
    .where(
      and(
        eq(accounts.hidden, false),
        dateFilter,
        inArray(investmentTransactions.subtype, [...DIVIDEND_SUBTYPES, ...INTEREST_SUBTYPES, ...REINVEST_SUBTYPES]),
      ),
    );
}

export type InvestmentIncomeRow = Awaited<ReturnType<typeof fetchInvestmentIncomeRows>>[number];

/** Classifies a dividend/interest/reinvest row into both high-level totals and passive-income tax buckets. */
export function classifyIncomeRow(
  r: Pick<InvestmentIncomeRow, 'subtype' | 'securityId' | 'ticker' | 'securityType' | 'securityName' | 'securityProfile'>,
) {
  const isReinvest = REINVEST_SUBTYPES.includes(r.subtype!);
  const isInterestSubtype = INTEREST_SUBTYPES.includes(r.subtype!);
  const isCash = isCashSecurity({
    ticker: r.ticker,
    securityType: r.securityType,
    name: r.securityName,
    profile: r.securityProfile,
  });
  const isSettlementIncome = !isReinvest && (isCash || (isInterestSubtype && !r.securityId));
  return {
    isReinvest,
    incomeKey: (isReinvest ? 'reinvested' : isInterestSubtype ? 'interest' : 'dividends') as keyof IncomeTotals,
    passiveKind: (isReinvest
      ? 'reinvested'
      : isSettlementIncome
        ? 'settlementInterest'
        : isInterestSubtype
          ? 'bondInterest'
          : 'dividends') as 'reinvested' | 'settlementInterest' | 'bondInterest' | 'dividends',
    isSettlementIncome,
  };
}

export async function getInvestmentIncome(db: Db, today = localDate()): Promise<InvestmentIncome> {
  const months = recentMonths(24, today);
  const from = `${months[0]}-01`;
  const [rows, historyStarts] = await Promise.all([
    fetchInvestmentIncomeRows(db, and(gte(investmentTransactions.date, from), lte(investmentTransactions.date, today))!),
    db
      .select({ accountId: investmentTransactions.accountId, first: sql<string>`min(${investmentTransactions.date})` })
      .from(investmentTransactions)
      .groupBy(investmentTransactions.accountId),
  ]);

  const year = today.slice(0, 4);
  const lastYearToday = shiftYears(today, -1);
  const lastYearStart = `${Number(year) - 1}-01-01`;
  const ytd = zero();
  const ytdTaxable = zero();
  const ytdRetirement = zero();
  let ytdSettlement = 0;
  const previousYtd = zero();
  const trailing12 = zero();
  const byMonth = new Map(months.map((m) => [m, zero()]));
  const byAccount = new Map<
    string,
    IncomeTotals & {
      accountId: string;
      accountName: string;
      accountOfficialName: string | null;
      institutionName: string | null;
      accountMask: string | null;
      accountSubtype: string | null;
      taxTreatment: TaxTreatment;
    }
  >();
  const byHolding = new Map<string, { accountId: string; securityId: string; income: number }>();

  for (const r of rows) {
    // Plaid: negative amounts are money into the account (income); reinvestment buys are positive.
    const { incomeKey: key, isSettlementIncome } = classifyIncomeRow(r);
    const amount = key === 'reinvested' ? r.amount : -r.amount;
    const add = (t: IncomeTotals) => (t[key] += amount);

    add(byMonth.get(r.date.slice(0, 7))!);
    if (r.date > lastYearToday) {
      add(trailing12);
      if (key !== 'reinvested' && r.securityId) {
        const k = `${r.accountId}:${r.securityId}`;
        const h = byHolding.get(k) ?? { accountId: r.accountId, securityId: r.securityId, income: 0 };
        h.income += amount;
        byHolding.set(k, h);
      }
    }
    if (r.date.startsWith(year)) {
      add(ytd);
      const bucket = passiveTaxBucket('investment', r.accountSubtype);
      add(bucket === 'retirement' ? ytdRetirement : ytdTaxable);
      if (isSettlementIncome) ytdSettlement += amount;
      let account = byAccount.get(r.accountId);
      if (!account) {
        account = {
          accountId: r.accountId,
          accountName: r.accountName,
          accountOfficialName: r.accountOfficialName,
          institutionName: r.institutionName,
          accountMask: r.accountMask,
          accountSubtype: r.accountSubtype,
          taxTreatment: taxTreatment(r.accountSubtype),
          ...zero(),
        };
        byAccount.set(r.accountId, account);
      }
      add(account);
    } else if (r.date >= lastYearStart && r.date <= lastYearToday) {
      add(previousYtd);
    }
  }

  const firstByAccount = new Map(historyStarts.map((r) => [r.accountId, r.first]));
  const annualized = [...byHolding.values()].flatMap(({ accountId, securityId, income }) => {
    const first = firstByAccount.get(accountId)!;
    const days = first > lastYearToday ? daysBetween(first, today) : 365;
    if (days < MIN_ANNUALIZE_DAYS || income <= 0) return [];
    return [{ accountId, securityId, annualIncome: round2((income * 365) / days), days }];
  });

  return {
    asOf: today,
    ytd: roundTotals(ytd),
    ytdTaxable: roundTotals(ytdTaxable),
    ytdRetirement: roundTotals(ytdRetirement),
    ytdSettlement: round2(ytdSettlement),
    previousYtd: roundTotals(previousYtd),
    trailing12: roundTotals(trailing12),
    months: months.map((month) => roundTotals({ month, ...byMonth.get(month)! })),
    byAccount: [...byAccount.values()]
      .map(roundTotals)
      .sort((a, b) => b.dividends + b.interest - (a.dividends + a.interest)),
    byHolding: annualized,
  };
}

// --- Activity ---------------------------------------------------------------------

const isReinvestment = sql`coalesce(${investmentTransactions.subtype} in (${sql.join(
  REINVEST_SUBTYPES.map((s) => sql`${s}`),
  sql`, `,
)}), false)`;

const isIncomeSubtype = sql`coalesce(${investmentTransactions.subtype} in (${sql.join(
  [...DIVIDEND_SUBTYPES, ...INTEREST_SUBTYPES].map((s) => sql`${s}`),
  sql`, `,
)}), false)`;

// Exclude settlement sweeps and money-market funds from trades without hiding 401(k) stock funds Plaid types as 'cash'.
const isCashOrSweep = sql`coalesce(
  ${investmentTransactions.name} ilike '%sweep%'
  or ${securities.tickerSymbol} ilike 'CUR:%'
  or ${securities.tickerSymbol} = 'FCASH'
  or (${securities.tickerSymbol} is null and ${securities.type} = 'cash')
  or (${securities.tickerSymbol} ~* '^[A-Z]{4}X$' and (${securities.type} = 'cash' or ${securities.name} ilike '%money market%'))
  or (${securities.type} = 'cash' and ${securities.name} ~* 'money market|\\mcash\\M|sweep|treasury|government|liquidity|deposit|reserves?\\M'),
  false
)`;

function activityKindFilter(kind: z.output<typeof InvestmentTransactionQuery>['kind']): SQL | undefined {
  switch (kind) {
    case 'trades':
      return and(inArray(investmentTransactions.type, ['buy', 'sell']), sql`not (${isReinvestment})`, sql`not (${isCashOrSweep})`);
    case 'buys':
      return and(eq(investmentTransactions.type, 'buy'), sql`not (${isReinvestment})`, sql`not (${isCashOrSweep})`);
    case 'sells':
      return and(eq(investmentTransactions.type, 'sell'), sql`not (${isCashOrSweep})`);
    case 'income':
      return inArray(investmentTransactions.subtype, [...DIVIDEND_SUBTYPES, ...INTEREST_SUBTYPES, ...REINVEST_SUBTYPES]);
    case 'transfers':
      return and(inArray(investmentTransactions.type, ['transfer', 'cash', 'fee']), sql`not (${isIncomeSubtype})`);
    case 'all':
      return undefined;
  }
}

/** Paginated, filterable investment transactions across visible accounts. */
export async function queryInvestmentTransactions(
  db: Db,
  q: z.output<typeof InvestmentTransactionQuery>,
): Promise<InvestmentTransactionPage> {
  const needle = q.search ? `%${escapeLike(q.search)}%` : null;
  const where = and(
    eq(accounts.hidden, false),
    q.accountId ? eq(investmentTransactions.accountId, q.accountId) : undefined,
    activityKindFilter(q.kind),
    q.from ? gte(investmentTransactions.date, q.from) : undefined,
    q.to ? lte(investmentTransactions.date, q.to) : undefined,
    needle
      ? or(
          ilike(securities.tickerSymbol, needle),
          ilike(securities.name, needle),
          ilike(investmentTransactions.name, needle),
          ilike(accounts.name, needle),
          ilike(institutions.name, needle),
        )
      : undefined,
  );

  const yearExpr = sql<string>`to_char(${investmentTransactions.date}, 'YYYY')`;

  const [rows, [totalRow], yearRows] = await Promise.all([
    db
      .select({
        id: investmentTransactions.id,
        accountId: investmentTransactions.accountId,
        accountName: accounts.name,
        accountOfficialName: accounts.officialName,
        institutionName: institutions.name,
        accountMask: accounts.mask,
        accountSubtype: effectiveAccountSubtype,
        securityId: investmentTransactions.securityId,
        ticker: securities.tickerSymbol,
        securityName: securities.name,
        securityType: securities.type,
        date: investmentTransactions.date,
        name: investmentTransactions.name,
        type: investmentTransactions.type,
        subtype: investmentTransactions.subtype,
        quantity: investmentTransactions.quantity,
        price: investmentTransactions.price,
        amount: investmentTransactions.amount,
        fees: investmentTransactions.fees,
      })
      .from(investmentTransactions)
      .innerJoin(accounts, eq(accounts.id, investmentTransactions.accountId))
      .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
      .leftJoin(securities, eq(securities.id, investmentTransactions.securityId))
      .where(where)
      .orderBy(desc(investmentTransactions.date), desc(investmentTransactions.createdAt), desc(investmentTransactions.id))
      .limit(q.limit)
      .offset(q.offset),
    db
      .select({ total: count() })
      .from(investmentTransactions)
      .innerJoin(accounts, eq(accounts.id, investmentTransactions.accountId))
      .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
      .leftJoin(securities, eq(securities.id, investmentTransactions.securityId))
      .where(where),
    db
      .selectDistinct({ year: yearExpr })
      .from(investmentTransactions)
      .innerJoin(accounts, eq(accounts.id, investmentTransactions.accountId))
      .where(eq(accounts.hidden, false))
      .orderBy(desc(yearExpr)),
  ]);

  return { transactions: rows, total: totalRow?.total ?? 0, years: yearRows.map((r) => r.year) };
}
