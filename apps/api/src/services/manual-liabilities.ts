import {
  addDays,
  addMonths,
  amortizeOneMonth,
  computeAssetEquity,
  currentValue,
  deriveMaturityDate,
  estimatePaymentBreakdown,
  isLiabilityType,
  manualLoanMapping,
  ownedBalance,
  ownedValue,
  principalAndInterestPayment,
  type AccountDetail,
  type LinkedManualAssetSummary,
  type LoanPaymentCandidate,
  type ManualAssetKind,
  type ManualLiabilityBalanceUpdate,
  type ManualLiabilityInput,
} from '@meld/shared';
import { and, desc, eq, gt, gte, isNull, lte } from 'drizzle-orm';
import type { Db } from '../db/client';
import { accounts, institutions, liabilities, manualAssets, transactions } from '../db/schema';
import { round2 } from '../lib/format';
import { HttpError } from '../lib/http';
import { localDate } from '../lib/networth';
import { getLiability, listAccounts } from './accounts';
import { recordSnapshot } from './overview';

const CANDIDATE_LOOKBACK_DAYS = 180;

/** Finds or creates a non-Plaid institution row for a manual lender name. Never mutates shared rows. */
async function resolveManualInstitution(db: Db, lender: string | null | undefined): Promise<string | null> {
  const name = lender?.trim();
  if (!name) return null;
  const existing = await db.query.institutions.findFirst({
    where: and(isNull(institutions.plaidInstitutionId), eq(institutions.name, name)),
    columns: { id: true },
  });
  if (existing) return existing.id;
  const [created] = await db.insert(institutions).values({ name }).returning({ id: institutions.id });
  return created!.id;
}

async function assertManualAssetExists(db: Db, id: string | null | undefined) {
  if (!id) return;
  const row = await db.query.manualAssets.findFirst({
    where: eq(manualAssets.id, id),
    columns: { id: true },
  });
  if (!row) throw new HttpError(400, 'Linked asset not found');
}

function computeTotalMonthlyPayment(pi: number | null | undefined, escrow: number | null | undefined): number | null {
  if (pi != null) return round2(pi + (escrow ?? 0));
  if (escrow != null && escrow > 0) return round2(escrow);
  return null;
}

async function loadManualAccount(db: Db, accountId: string) {
  const account = await db.query.accounts.findFirst({ where: eq(accounts.id, accountId) });
  if (!account) throw new HttpError(404, 'Account not found');
  if (account.source !== 'manual' || !isLiabilityType(account.type)) {
    throw new HttpError(400, 'Only manually tracked loans can be edited here');
  }
  const liability = await db.query.liabilities.findFirst({ where: eq(liabilities.accountId, accountId) });
  return { account, liability };
}

/** Loads a linked manual asset and computes equity across all visible loans linked to it. */
export async function getLinkedAssetSummary(
  db: Db,
  linkedManualAssetId: string | null | undefined,
  today = localDate(),
): Promise<LinkedManualAssetSummary | null> {
  if (!linkedManualAssetId) return null;
  const asset = await db.query.manualAssets.findFirst({ where: eq(manualAssets.id, linkedManualAssetId) });
  if (!asset) return null;

  const linkedLoans = await db
    .select({
      currentBalance: accounts.currentBalance,
      ownershipPercent: accounts.ownershipPercent,
    })
    .from(liabilities)
    .innerJoin(accounts, eq(accounts.id, liabilities.accountId))
    .where(and(eq(liabilities.linkedManualAssetId, asset.id), eq(accounts.hidden, false)));

  const todayDate = new Date(`${today}T00:00:00`);
  const fullValue = currentValue(asset, todayDate);
  const myValue = ownedValue(asset, todayDate);
  const myDebtBalances = linkedLoans.map((l) => ownedBalance(l));
  const summary = computeAssetEquity(myValue, myDebtBalances);

  return {
    id: asset.id,
    kind: asset.kind as ManualAssetKind,
    name: asset.name,
    address: asset.address,
    value: fullValue,
    ownershipPercent: asset.ownershipPercent,
    ownedValue: myValue,
    totalLinkedDebt: summary.totalDebt,
    equity: summary.equity,
    equityPct: summary.equityPct,
    ltvPct: summary.ltvPct,
  };
}

export async function createManualLiability(
  db: Db,
  input: ManualLiabilityInput,
  today = localDate(),
): Promise<AccountDetail> {
  await assertManualAssetExists(db, input.linkedManualAssetId);
  const institutionId = await resolveManualInstitution(db, input.lender);
  const mapping = manualLoanMapping(input.loanType);
  const balanceAsOf = input.balanceAsOf ?? today;
  const maturityDate = deriveMaturityDate(input.originationDate, input.termMonths, input.maturityDate);
  const minimumPayment = computeTotalMonthlyPayment(input.principalAndInterest, input.monthlyEscrow);
  const ownershipPercent = input.ownershipPercent === 100 ? null : (input.ownershipPercent ?? null);

  const accountId = await db.transaction(async (tx) => {
    const [acct] = await tx
      .insert(accounts)
      .values({
        source: 'manual',
        institutionId,
        name: input.name,
        mask: input.mask ?? null,
        type: mapping.accountType,
        subtype: mapping.subtype,
        currentBalance: round2(input.currentBalance),
        currency: 'USD',
        ownershipPercent,
      })
      .returning({ id: accounts.id });

    await tx.insert(liabilities).values({
      accountId: acct!.id,
      kind: mapping.liabilityKind,
      loanType: input.loanType,
      interestRatePct: input.interestRatePct ?? null,
      interestRateType: input.interestRateType ?? null,
      minimumPayment,
      monthlyEscrow: input.monthlyEscrow ?? null,
      nextPaymentDueDate: input.nextPaymentDueDate ?? null,
      originationDate: input.originationDate ?? null,
      originationPrincipal: input.originationPrincipal ?? null,
      termMonths: input.termMonths ?? null,
      maturityDate,
      escrowBalance: input.escrowBalance ?? null,
      linkedManualAssetId: input.linkedManualAssetId ?? null,
      balanceAsOf,
      autoAmortize: input.autoAmortize ?? false,
      lastAmortizedDate: balanceAsOf,
      balanceUpdateReminderDays: input.balanceUpdateReminderDays ?? null,
      notes: input.notes ?? null,
    });
    return acct!.id;
  });

  await recordSnapshot(db, today);
  const [account] = await listAccounts(db, eq(accounts.id, accountId));
  const liability = await getLiability(db, accountId);
  return {
    account: account!,
    liability,
    holdings: [],
    linkedAsset: await getLinkedAssetSummary(db, liability?.linkedManualAssetId, today),
  };
}

export async function updateManualLiability(
  db: Db,
  accountId: string,
  input: ManualLiabilityInput,
  today = localDate(),
): Promise<AccountDetail> {
  const { account: existing, liability: existingLiability } = await loadManualAccount(db, accountId);
  await assertManualAssetExists(db, input.linkedManualAssetId);
  const institutionId = await resolveManualInstitution(db, input.lender);
  const mapping = manualLoanMapping(input.loanType);

  const nextBalance = round2(input.currentBalance);
  const balanceChanged = existing.currentBalance !== nextBalance;
  const nextBalanceAsOf = input.balanceAsOf ?? (balanceChanged ? today : (existingLiability?.balanceAsOf ?? today));
  const balanceDateChanged = nextBalanceAsOf !== existingLiability?.balanceAsOf;
  const lastAmortizedDate =
    balanceChanged || balanceDateChanged
      ? nextBalanceAsOf
      : (existingLiability?.lastAmortizedDate ?? nextBalanceAsOf);

  const maturityDate = deriveMaturityDate(input.originationDate, input.termMonths, input.maturityDate);
  const minimumPayment = computeTotalMonthlyPayment(input.principalAndInterest, input.monthlyEscrow);
  const ownershipPercent = input.ownershipPercent === 100 ? null : (input.ownershipPercent ?? null);

  await db.transaction(async (tx) => {
    await tx
      .update(accounts)
      .set({
        institutionId,
        name: input.name,
        mask: input.mask ?? null,
        type: mapping.accountType,
        subtype: mapping.subtype,
        currentBalance: nextBalance,
        ownershipPercent,
      })
      .where(eq(accounts.id, accountId));

    const liabilityValues = {
      kind: mapping.liabilityKind,
      loanType: input.loanType,
      interestRatePct: input.interestRatePct ?? null,
      interestRateType: input.interestRateType ?? null,
      minimumPayment,
      monthlyEscrow: input.monthlyEscrow ?? null,
      nextPaymentDueDate: input.nextPaymentDueDate ?? null,
      originationDate: input.originationDate ?? null,
      originationPrincipal: input.originationPrincipal ?? null,
      termMonths: input.termMonths ?? null,
      maturityDate,
      escrowBalance: input.escrowBalance ?? null,
      linkedManualAssetId: input.linkedManualAssetId ?? null,
      balanceAsOf: nextBalanceAsOf,
      autoAmortize: input.autoAmortize ?? false,
      lastAmortizedDate,
      balanceUpdateReminderDays: input.balanceUpdateReminderDays ?? null,
      notes: input.notes ?? null,
    };

    if (existingLiability) {
      await tx.update(liabilities).set(liabilityValues).where(eq(liabilities.accountId, accountId));
    } else {
      await tx.insert(liabilities).values({ accountId, ...liabilityValues });
    }
  });

  await recordSnapshot(db, today);
  const [account] = await listAccounts(db, eq(accounts.id, accountId));
  const liability = await getLiability(db, accountId);
  return {
    account: account!,
    liability,
    holdings: [],
    linkedAsset: await getLinkedAssetSummary(db, liability?.linkedManualAssetId, today),
  };
}

/** Manual balance override or confirmation; resets the amortization anchor and clears stale-balance reminders. */
export async function updateManualLiabilityBalance(
  db: Db,
  accountId: string,
  input: ManualLiabilityBalanceUpdate,
  today = localDate(),
): Promise<AccountDetail> {
  await loadManualAccount(db, accountId);
  const asOf = input.balanceAsOf ?? today;
  await db.transaction(async (tx) => {
    await tx.update(accounts).set({ currentBalance: round2(input.currentBalance) }).where(eq(accounts.id, accountId));
    await tx
      .update(liabilities)
      .set({ balanceAsOf: asOf, lastAmortizedDate: asOf })
      .where(eq(liabilities.accountId, accountId));
  });
  await recordSnapshot(db, today);
  const [account] = await listAccounts(db, eq(accounts.id, accountId));
  const liability = await getLiability(db, accountId);
  return {
    account: account!,
    liability,
    holdings: [],
    linkedAsset: await getLinkedAssetSummary(db, liability?.linkedManualAssetId, today),
  };
}

export async function deleteManualLiability(db: Db, accountId: string, today = localDate()): Promise<void> {
  await loadManualAccount(db, accountId);
  await db.delete(accounts).where(eq(accounts.id, accountId));
  await recordSnapshot(db, today);
}

/**
 * Advances monthly principal amortization for manual loans with `autoAmortize` enabled.
 * Skips any monthly cycle that already has a linked bank payment so principal is never reduced twice.
 */
export async function applyAutoAmortization(db: Db, today = localDate()): Promise<{ updated: number }> {
  const rows = await db
    .select({
      accountId: accounts.id,
      currentBalance: accounts.currentBalance,
      interestRatePct: liabilities.interestRatePct,
      minimumPayment: liabilities.minimumPayment,
      monthlyEscrow: liabilities.monthlyEscrow,
      nextPaymentDueDate: liabilities.nextPaymentDueDate,
      balanceAsOf: liabilities.balanceAsOf,
      lastAmortizedDate: liabilities.lastAmortizedDate,
    })
    .from(liabilities)
    .innerJoin(accounts, eq(accounts.id, liabilities.accountId))
    .where(and(eq(accounts.source, 'manual'), eq(liabilities.autoAmortize, true), gt(accounts.currentBalance, 0)));

  let updated = 0;

  for (const r of rows) {
    const pi = principalAndInterestPayment({ minimumPayment: r.minimumPayment, monthlyEscrow: r.monthlyEscrow });
    const anchor = r.lastAmortizedDate ?? r.balanceAsOf;
    if (!anchor || r.currentBalance === null || r.currentBalance <= 0 || r.interestRatePct === null || !pi || pi <= 0) {
      continue;
    }
    if (addMonths(anchor, 1) > today) continue;

    // Fetch dates of linked bank payments after the anchor so we don't double-amortize a cycle already paid.
    const linkedPayments = await db
      .select({ date: transactions.date })
      .from(transactions)
      .where(and(eq(transactions.linkedLoanAccountId, r.accountId), gt(transactions.date, anchor), lte(transactions.date, today)));
    const paymentDates = linkedPayments.map((p) => p.date);

    let balance = r.currentBalance;
    let cursor = anchor;
    let stepped = false;
    // Cap at 240 months as a safety guard against ancient dates.
    for (let i = 0; i < 240 && balance > 0; i++) {
      const next = addMonths(cursor, 1);
      if (next > today) break;
      const alreadyPaidInCycle = paymentDates.some((d) => d > cursor && d <= next);
      if (!alreadyPaidInCycle) {
        const res = amortizeOneMonth(balance, r.interestRatePct, pi);
        balance = res.newBalance;
      }
      cursor = next;
      stepped = true;
    }

    if (!stepped) continue;

    let nextDue = r.nextPaymentDueDate;
    if (nextDue && nextDue < today) {
      for (let i = 0; i < 240 && nextDue < today; i++) nextDue = addMonths(nextDue, 1);
    }

    await db.transaction(async (tx) => {
      await tx.update(accounts).set({ currentBalance: balance }).where(eq(accounts.id, r.accountId));
      await tx
        .update(liabilities)
        .set({ lastAmortizedDate: cursor, ...(nextDue !== r.nextPaymentDueDate ? { nextPaymentDueDate: nextDue } : {}) })
        .where(eq(liabilities.accountId, r.accountId));
    });
    updated++;
  }

  if (updated > 0) await recordSnapshot(db, today);
  return { updated };
}

/**
 * Links (or unlinks) a depository transaction as a payment on a manually tracked loan.
 * When `applyToLoanBalance` is true on a new link, subtracts the estimated principal portion
 * from the loan's balance and advances `lastAmortizedDate` to the payment date.
 */
export async function setTransactionLoanLink(
  db: Db,
  transactionId: string,
  loanAccountId: string | null,
  applyToLoanBalance = false,
  today = localDate(),
): Promise<{ appliedPrincipal: number | null }> {
  const txn = await db.query.transactions.findFirst({
    where: eq(transactions.id, transactionId),
    columns: { id: true, accountId: true, amount: true, date: true, linkedLoanAccountId: true },
  });
  if (!txn) throw new HttpError(404, 'Transaction not found');

  if (loanAccountId === null) {
    await db.update(transactions).set({ linkedLoanAccountId: null }).where(eq(transactions.id, transactionId));
    return { appliedPrincipal: null };
  }

  const sourceAccount = await db.query.accounts.findFirst({
    where: eq(accounts.id, txn.accountId),
    columns: { type: true },
  });
  if (sourceAccount?.type !== 'depository' || txn.amount <= 0) {
    throw new HttpError(400, 'Only outgoing payments from a bank account can be linked to a loan');
  }

  const { account: loan, liability } = await loadManualAccount(db, loanAccountId);
  const alreadyLinkedToThisLoan = txn.linkedLoanAccountId === loanAccountId;

  let appliedPrincipal: number | null = null;
  await db.transaction(async (tx) => {
    await tx.update(transactions).set({ linkedLoanAccountId: loanAccountId }).where(eq(transactions.id, transactionId));

    if (applyToLoanBalance && !alreadyLinkedToThisLoan && loan.currentBalance !== null && loan.currentBalance > 0) {
      const breakdown = estimatePaymentBreakdown(
        txn.amount,
        loan.currentBalance,
        liability?.interestRatePct ?? null,
        liability?.monthlyEscrow ?? null,
      );
      appliedPrincipal = breakdown.principalPaid;
      await tx.update(accounts).set({ currentBalance: breakdown.newBalance }).where(eq(accounts.id, loanAccountId));
      const nextAnchor =
        !liability?.lastAmortizedDate || txn.date > liability.lastAmortizedDate ? txn.date : liability.lastAmortizedDate;
      await tx.update(liabilities).set({ lastAmortizedDate: nextAnchor }).where(eq(liabilities.accountId, loanAccountId));
    }
  });

  if (appliedPrincipal !== null) await recordSnapshot(db, today);
  return { appliedPrincipal };
}

/** Recent outgoing bank transactions that aren't linked to a loan yet, ranked by likelihood of paying this loan. */
export async function suggestLoanPaymentTransactions(
  db: Db,
  loanAccountId: string,
  today = localDate(),
): Promise<LoanPaymentCandidate[]> {
  const { account, liability } = await loadManualAccount(db, loanAccountId);
  const institution = account.institutionId
    ? await db.query.institutions.findFirst({ where: eq(institutions.id, account.institutionId), columns: { name: true } })
    : null;

  const since = addDays(today, -CANDIDATE_LOOKBACK_DAYS);
  const rows = await db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountName: accounts.name,
      accountOfficialName: accounts.officialName,
      institutionName: institutions.name,
      accountMask: accounts.mask,
      date: transactions.date,
      amount: transactions.amount,
      currency: transactions.currency,
      name: transactions.name,
      merchantName: transactions.merchantName,
      detailed: transactions.plaidCategoryDetailed,
      category: transactions.category,
      plaidCategoryPrimary: transactions.plaidCategoryPrimary,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(
      and(
        eq(accounts.type, 'depository'),
        eq(accounts.hidden, false),
        gt(transactions.amount, 0),
        isNull(transactions.linkedLoanAccountId),
        gte(transactions.date, since),
      ),
    )
    .orderBy(desc(transactions.date))
    .limit(100);

  const expected = liability?.minimumPayment ?? null;
  const keywords = [institution?.name, account.name]
    .filter((s): s is string => Boolean(s && s.trim().length >= 3))
    .flatMap((s) =>
      s
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3 && !['the', 'and', 'loan', 'home', 'auto', 'bank', 'inc', 'llc'].includes(w)),
    );

  const scored = rows.map((r) => {
    const text = `${r.merchantName ?? ''} ${r.name}`.toLowerCase();
    const amountClose = expected !== null && expected > 0 && Math.abs(r.amount - expected) <= Math.max(25, expected * 0.15);
    const nameMatch = keywords.some((k) => text.includes(k));
    const cat = r.category ?? r.plaidCategoryPrimary ?? '';
    const loanCategory = cat === 'LOAN_PAYMENTS' || (r.detailed?.startsWith('LOAN_PAYMENTS') ?? false) || /mortgage|loan|servicing|heloc/i.test(text);
    const suggested = amountClose || (nameMatch && loanCategory) || nameMatch;
    const score = (amountClose ? 4 : 0) + (nameMatch ? 3 : 0) + (loanCategory ? 1 : 0);
    return {
      score,
      candidate: {
        id: r.id,
        accountId: r.accountId,
        accountName: r.accountName,
        accountOfficialName: r.accountOfficialName,
        institutionName: r.institutionName,
        accountMask: r.accountMask,
        date: r.date,
        amount: r.amount,
        currency: r.currency,
        name: r.name,
        merchantName: r.merchantName,
        suggested,
      } satisfies LoanPaymentCandidate,
    };
  });

  scored.sort((a, b) => b.score - a.score || b.candidate.date.localeCompare(a.candidate.date));
  return scored.slice(0, 30).map((s) => s.candidate);
}
