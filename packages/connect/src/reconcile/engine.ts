import { cleanMerchantDescription } from '../categorize/merchant';
import type { CanonicalAccountType, CanonicalTransaction, StatementBalanceCheck } from '../types';

export type ExistingTransactionRecord = {
  id: string;
  externalId: string | null;
  fitid?: string | null;
  amount: number;
  date: string;
  authorizedDate?: string | null;
  name: string;
  merchantName: string | null;
  pending: boolean;
  categoryPrimary?: string | null;
};

export type PromotedTransactionMatch = {
  /** Incoming posted transaction that supersedes an existing pending row. */
  incomingExternalId: string;
  /** Database row `id` of the existing pending transaction being promoted. */
  supersededPendingId: string;
  confidence: number;
};

export type ReconciliationPlan = {
  /** Incoming transactions to insert or upsert (already skipping exact duplicates). */
  toUpsert: CanonicalTransaction[];
  /** Pending DB row IDs that posted and should have their user category/notes carried over, then deleted. */
  promotions: PromotedTransactionMatch[];
  /** Incoming transactions skipped because an authoritative posted row already exists in the DB. */
  skippedDuplicateAlerts: string[];
};

const TIP_ELIGIBLE_RE =
  /\b(FOOD_AND_DRINK|RESTAURANT|COFFEE|BAR|BREWERY|TAVERN|BAKERY|CAFE|PIZZA|SUSHI|TAQUERIA|BISTRO|DOORDASH|UBER|LYFT|HAIR|SALON|SPA|BARBER|HOTEL|LODGING)\b/i;

function daysBetween(dateA: string, dateB: string): number {
  const a = Date.parse(`${dateA}T00:00:00Z`);
  const b = Date.parse(`${dateB}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 999;
  return Math.round(Math.abs(a - b) / 86_400_000);
}

function merchantSimilarity(aName: string, aMerchant: string | null | undefined, bName: string, bMerchant: string | null | undefined): number {
  const stemA = cleanMerchantDescription(aMerchant || aName).stem;
  const stemB = cleanMerchantDescription(bMerchant || bName).stem;
  if (!stemA || !stemB) return 0;
  if (stemA === stemB) return 1;
  if (stemA.startsWith(stemB) || stemB.startsWith(stemA)) return 0.9;

  const tokensA = new Set(stemA.split(' ').filter((t) => t.length >= 2));
  const tokensB = new Set(stemB.split(' ').filter((t) => t.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let shared = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) shared++;
  }
  return shared / Math.min(tokensA.size, tokensB.size);
}

function scorePendingToPostedMatch(pending: ExistingTransactionRecord, posted: CanonicalTransaction): number {
  const anchorDate = pending.authorizedDate ?? pending.date;
  const postedAnchor = posted.authorizedDate ?? posted.date;
  const dayDiff = Math.min(daysBetween(anchorDate, posted.date), daysBetween(anchorDate, postedAnchor));
  if (dayDiff > 6) return -1;

  // Sign must match (outflow vs inflow)
  if (Math.sign(pending.amount) !== Math.sign(posted.amount) && pending.amount !== 0 && posted.amount !== 0) {
    return -1;
  }

  const merchSim = merchantSimilarity(pending.name, pending.merchantName, posted.name, posted.merchantName);
  const absPending = Math.abs(pending.amount);
  const absPosted = Math.abs(posted.amount);
  const exactAmount = Math.abs(absPending - absPosted) < 0.005;

  let amountScore = -1;
  if (exactAmount) {
    amountScore = 1;
  } else if (
    posted.amount > 0 &&
    absPosted > absPending &&
    merchSim >= 0.7 &&
    TIP_ELIGIBLE_RE.test(`${posted.categoryPrimary ?? ''} ${posted.categoryDetailed ?? ''} ${posted.name} ${pending.name}`)
  ) {
    // Restaurant / delivery / rideshare / salon tip adjustment: posted >= pending within +35% or +$50
    const tipDelta = absPosted - absPending;
    const maxTip = Math.max(10, Math.min(60, absPending * 0.35));
    if (tipDelta <= maxTip) {
      amountScore = 0.78;
    }
  }

  if (amountScore < 0) return -1;
  // Require at least moderate merchant overlap, OR exact unusual dollar amount within 2 days
  if (merchSim < 0.45 && !(exactAmount && dayDiff <= 2 && absPending >= 1 && (absPending * 100) % 100 !== 0)) {
    return -1;
  }

  const dateScore = Math.max(0, 1 - dayDiff * 0.12);
  return amountScore * 0.5 + merchSim * 0.35 + dateScore * 0.15;
}

/**
 * Reconciles an incoming batch of transactions (from OFX/QFX, CSV, Vault, Extension, Email Alert,
 * Apple Pay, or FinanceKit) against existing transactions on the target account:
 *  1. Updates exact `externalId` / `fitid` matches in-place.
 *  2. Promotes earlier `pending` transactions (including real-time Apple Pay / email alerts!)
 *     into incoming `posted` transactions using bipartite best-score fuzzy matching.
 *  3. Suppresses late-arriving `alert` rows if the authoritative posted transaction already landed.
 */
export function reconcileTransactions(
  existing: ExistingTransactionRecord[],
  incoming: CanonicalTransaction[],
): ReconciliationPlan {
  const existingByExternalId = new Map<string, ExistingTransactionRecord>();
  const existingByFitid = new Map<string, ExistingTransactionRecord>();
  for (const row of existing) {
    if (row.externalId) existingByExternalId.set(row.externalId, row);
    if (row.fitid) existingByFitid.set(row.fitid, row);
  }

  const pendingPool = existing.filter((r) => r.pending);
  const postedPool = existing.filter((r) => !r.pending);

  const toUpsert: CanonicalTransaction[] = [];
  const skippedDuplicateAlerts: string[] = [];
  const candidatePostedForPromotion: CanonicalTransaction[] = [];

  for (const tx of incoming) {
    const exact =
      existingByExternalId.get(tx.externalId) ?? (tx.fitid ? existingByFitid.get(tx.fitid) : undefined);

    if (exact) {
      // Align externalId so upsert updates the exact existing row in place
      toUpsert.push(exact.externalId ? { ...tx, externalId: exact.externalId } : tx);
      continue;
    }

    // If an incoming pending alert arrives AFTER the posted ledger row is already in the DB, drop the alert
    if (tx.pending && tx.rawConfidence === 'alert') {
      const alreadyPosted = postedPool.some((p) => {
        const fakePending: ExistingTransactionRecord = {
          id: 'incoming',
          externalId: tx.externalId,
          amount: tx.amount,
          date: tx.date,
          authorizedDate: tx.authorizedDate,
          name: tx.name,
          merchantName: tx.merchantName ?? null,
          pending: true,
        };
        return scorePendingToPostedMatch(fakePending, {
          ...tx,
          amount: p.amount,
          date: p.date,
          name: p.name,
          merchantName: p.merchantName,
          pending: false,
          rawConfidence: 'exact',
        }) >= 0.72;
      });
      if (alreadyPosted) {
        skippedDuplicateAlerts.push(tx.externalId);
        continue;
      }
    }

    toUpsert.push(tx);
    if (!tx.pending) {
      candidatePostedForPromotion.push(tx);
    }
  }

  // Build scored pairs between existing pending rows and new posted rows, then greedily assign highest confidence
  type ScoredPair = { pending: ExistingTransactionRecord; posted: CanonicalTransaction; score: number };
  const pairs: ScoredPair[] = [];
  for (const pending of pendingPool) {
    // Don't promote a pending row that is already being updated in-place by its own externalId
    if (incoming.some((tx) => tx.externalId === pending.externalId)) continue;
    for (const posted of candidatePostedForPromotion) {
      const score = scorePendingToPostedMatch(pending, posted);
      if (score >= 0.68) {
        pairs.push({ pending, posted, score });
      }
    }
  }

  pairs.sort((a, b) => b.score - a.score);
  const usedPending = new Set<string>();
  const usedPosted = new Set<string>();
  const promotions: PromotedTransactionMatch[] = [];

  for (const pair of pairs) {
    if (usedPending.has(pair.pending.id) || usedPosted.has(pair.posted.externalId)) continue;
    usedPending.add(pair.pending.id);
    usedPosted.add(pair.posted.externalId);
    promotions.push({
      incomingExternalId: pair.posted.externalId,
      supersededPendingId: pair.pending.id,
      confidence: Math.round(pair.score * 1000) / 1000,
    });
  }

  return { toUpsert, promotions, skippedDuplicateAlerts };
}

export type StatementVerificationResult = {
  verified: boolean;
  openingBalance: number | null;
  closingBalance: number;
  computedClosingBalance: number | null;
  /** `closingBalance - computedClosingBalance` (0 when penny-exact). */
  discrepancy: number | null;
  transactionCount: number;
};

/**
 * Verifies statement accounting ground truth to the penny:
 *  - For depository/investment asset accounts: `openingBalance - sum(amount) === closingBalance`
 *    (since positive `amount` = money out, negative `amount` = money in).
 *  - For credit/loan liability accounts (where debt owed is positive): `openingBalance + sum(amount) === closingBalance`
 *    (since positive `amount` = purchase increasing balance owed, negative `amount` = payment reducing balance owed).
 */
export function verifyStatementBalance(
  check: StatementBalanceCheck,
  accountType: CanonicalAccountType,
  transactionsInWindow: Pick<CanonicalTransaction, 'date' | 'amount' | 'pending'>[],
): StatementVerificationResult {
  const postedInPeriod = transactionsInWindow.filter(
    (t) => !t.pending && t.date >= check.startDate && t.date <= check.endDate,
  );
  if (check.openingBalance === null || check.openingBalance === undefined) {
    return {
      verified: true,
      openingBalance: null,
      closingBalance: check.closingBalance,
      computedClosingBalance: null,
      discrepancy: null,
      transactionCount: postedInPeriod.length,
    };
  }

  const netOutflow = postedInPeriod.reduce((sum, t) => sum + t.amount, 0);
  const isLiability = accountType === 'credit' || accountType === 'loan' || accountType === 'mortgage';
  const computed = isLiability
    ? Math.round((check.openingBalance + netOutflow) * 100) / 100
    : Math.round((check.openingBalance - netOutflow) * 100) / 100;
  const discrepancy = Math.round((check.closingBalance - computed) * 100) / 100;

  return {
    verified: Math.abs(discrepancy) < 0.01,
    openingBalance: check.openingBalance,
    closingBalance: check.closingBalance,
    computedClosingBalance: computed,
    discrepancy: Object.is(discrepancy, -0) ? 0 : discrepancy,
    transactionCount: postedInPeriod.length,
  };
}
