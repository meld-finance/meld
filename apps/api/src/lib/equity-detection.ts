import {
  addDays,
  daysBetween,
  isCashSecurity,
  taxTreatment,
  type DetectedEquityVest,
  type EquityGrant,
  type EquityVestSuggestedMatch,
} from '@meld/shared';
import { round2 } from './format';

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const EPS = 1e-4;

/** Days around a scheduled vest date to look for a matching brokerage share delivery. */
const TRACKED_MATCH_WINDOW_DAYS = 7;
/** Days around a share delivery to look for a paired sell-to-cover or tax-withheld entry. */
const WITHHOLDING_WINDOW_DAYS = 3;
/** Days around an existing tracked vest that counts as already covering a brokerage delivery. */
const EXISTING_VEST_COVER_DAYS = 10;
/** How far back to surface unrecorded vest suggestions so ancient sync history doesn't spam. */
const UNRECORDED_LOOKBACK_DAYS = 365;

const VEST_KEYWORDS = /\b(rsu|restricted\s+stock|stock\s+award|share\s+release|rsu\s+release|award\s+release|vest(?:ing|ed)?|psu)\b/i;
const WITHHOLD_KEYWORDS = /\b(tax|withhold|withheld|cover|rsu|vest|release)\b/i;
const NON_VEST_TRANSFER_KEYWORDS =
  /\b(acats?|account\s+transfer|transfer\s+(?:in\s+)?from|journal|rollover|conversion|reorg|merger|spin[- ]?off|split|dividend|reinvest|espp|option\s+exercise)\b/i;

const EXCLUDED_SUBTYPES = new Set([
  'split',
  'spin off',
  'merger',
  'dividend',
  'qualified dividend',
  'non-qualified dividend',
  'dividend reinvestment',
  'interest',
  'interest reinvestment',
  'long-term capital gain',
  'long-term capital gain reinvestment',
  'short-term capital gain',
  'short-term capital gain reinvestment',
  'exercise',
  'expire',
  'assignment',
  'buy to cover',
  'sell short',
]);

const DELIVERY_TYPES = new Set(['transfer', 'buy']);

export type InvestmentTxnForDetection = {
  id: string;
  accountId: string;
  accountName: string;
  accountOfficialName: string | null;
  institutionName: string | null;
  accountMask: string | null;
  accountSubtype: string | null;
  securityId: string | null;
  ticker: string | null;
  securityName: string | null;
  securityType: string | null;
  date: string;
  name: string;
  type: string;
  subtype: string | null;
  quantity: number | null;
  price: number | null;
  amount: number | null;
  fees: number | null;
};

export type VestedSnapshotForDetection = {
  date: string;
  accountId: string;
  accountName: string;
  accountOfficialName: string | null;
  institutionName: string | null;
  accountMask: string | null;
  accountSubtype: string | null;
  securityId: string;
  ticker: string | null;
  securityName: string | null;
  securityType: string | null;
  quantity: number;
  vestedQuantity: number;
  vestedValue: number | null;
  institutionPrice: number | null;
};

export type DetectionInput = {
  grants: EquityGrant[];
  investmentTxns: InvestmentTxnForDetection[];
  vestedSnapshots: VestedSnapshotForDetection[];
  dismissedKeys: Set<string>;
  closesByTicker: Map<string, Record<string, number>>;
  securityFallbackByTicker: Map<string, { price: number; asOf: string | null }>;
  today: string;
};

export type DetectionResult = {
  matchedByVestId: Map<string, EquityVestSuggestedMatch>;
  detectedVests: DetectedEquityVest[];
};

const normTicker = (t: string | null | undefined) => {
  const s = t?.trim().toUpperCase();
  return s || null;
};

const isStockPlan = (subtype: string | null) => subtype?.toLowerCase() === 'stock plan';

function isEquitySecurity(item: {
  securityId: string | null;
  ticker: string | null;
  securityName: string | null;
  securityType: string | null;
}): boolean {
  if (!item.securityId) return false;
  if (item.securityType === 'cash') return false;
  return !isCashSecurity({
    ticker: item.ticker,
    securityType: item.securityType,
    name: item.securityName,
    profile: null,
  });
}

function latestCloseOnOrBefore(
  closes: Record<string, number> | undefined,
  targetDate: string,
  maxAgeDays = 14,
): number | null {
  if (!closes) return null;
  if (closes[targetDate] !== undefined && closes[targetDate]! > 0) return closes[targetDate]!;
  let bestDate = '';
  let bestPrice = 0;
  for (const [d, p] of Object.entries(closes)) {
    if (d <= targetDate && p > 0 && d > bestDate) {
      bestDate = d;
      bestPrice = p;
    }
  }
  if (!bestDate || daysBetween(bestDate, targetDate) > maxAgeDays) return null;
  return bestPrice;
}

function resolvePrice(
  ticker: string | null,
  date: string,
  directPrices: (number | null | undefined)[],
  closesByTicker: Map<string, Record<string, number>>,
  securityFallbackByTicker: Map<string, { price: number; asOf: string | null }>,
): number | null {
  for (const p of directPrices) {
    if (p !== null && p !== undefined && Number.isFinite(p) && p > 0) return round2(p);
  }
  if (ticker) {
    const close = latestCloseOnOrBefore(closesByTicker.get(ticker), date);
    if (close !== null) return round2(close);
    const fb = securityFallbackByTicker.get(ticker);
    if (fb && fb.price > 0) return round2(fb.price);
  }
  return null;
}

type PairedWithholding = {
  kind: 'sell_to_cover' | 'tax_withheld';
  txnId: string;
  sharesWithheld: number | null;
  taxWithheld: number | null;
  price: number | null;
};

/** Finds a same-account sell-to-cover trade or tax-withheld entry within +-3 days of a share delivery. */
function findPairedWithholding(
  delivery: InvestmentTxnForDetection,
  txnsByAccount: Map<string, InvestmentTxnForDetection[]>,
  claimedWithholdingIds: Set<string>,
): PairedWithholding | null {
  const acctTxns = txnsByAccount.get(delivery.accountId) ?? [];
  const deliveryTicker = normTicker(delivery.ticker);
  const deliveredShares = Math.abs(delivery.quantity ?? 0);

  let bestSell: { txn: InvestmentTxnForDetection; score: number; shares: number; amount: number; price: number | null } | null = null;
  let bestTax: { txn: InvestmentTxnForDetection; score: number; amount: number } | null = null;

  for (const t of acctTxns) {
    if (t.id === delivery.id || claimedWithholdingIds.has(t.id)) continue;
    const dayDiff = Math.abs(daysBetween(delivery.date, t.date));
    if (dayDiff > WITHHOLDING_WINDOW_DAYS) continue;
    const sub = t.subtype?.toLowerCase() ?? '';

    const sameSecurity =
      (delivery.securityId && t.securityId === delivery.securityId) ||
      (deliveryTicker && normTicker(t.ticker) === deliveryTicker);

    if (t.type === 'sell' && sameSecurity) {
      const shares = Math.abs(t.quantity ?? 0);
      if (shares <= EPS || shares >= deliveredShares * 0.99) continue;
      // Withholding sells are typically 15%–60% of the gross tranche.
      const ratio = deliveredShares > EPS ? shares / deliveredShares : 0;
      if (ratio < 0.1 || ratio > 0.65) continue;
      const amount = Math.abs(t.amount ?? 0);
      const price = t.price && t.price > 0 ? t.price : amount > 0 ? amount / shares : null;
      const keywordBonus = WITHHOLD_KEYWORDS.test(t.name) ? 30 : 0;
      const score = 100 - dayDiff * 15 + keywordBonus;
      if (!bestSell || score > bestSell.score) {
        bestSell = { txn: t, score, shares: round4(shares), amount: round2(amount), price };
      }
      continue;
    }

    const isTaxRow =
      sub === 'tax withheld' ||
      sub === 'tax' ||
      ((t.type === 'cash' || t.type === 'fee') && /\b(tax\s+withh|withholding\s+tax|rsu\s+tax)\b/i.test(t.name));
    if (isTaxRow) {
      const amount = Math.abs(t.amount ?? 0);
      if (amount <= 0.01) continue;
      const score = 80 - dayDiff * 15 + (sub === 'tax withheld' ? 20 : 0);
      if (!bestTax || score > bestTax.score) {
        bestTax = { txn: t, score, amount: round2(amount) };
      }
    }
  }

  if (bestSell) {
    const taxAmount =
      bestSell.amount > 0 ? bestSell.amount : bestSell.price !== null ? round2(bestSell.shares * bestSell.price) : null;
    return {
      kind: 'sell_to_cover',
      txnId: bestSell.txn.id,
      sharesWithheld: bestSell.shares,
      taxWithheld: taxAmount,
      price: bestSell.price,
    };
  }
  if (bestTax) {
    return {
      kind: 'tax_withheld',
      txnId: bestTax.txn.id,
      sharesWithheld: null,
      taxWithheld: bestTax.amount,
      price: null,
    };
  }
  return null;
}

function isCandidateDeliveryTxn(t: InvestmentTxnForDetection): boolean {
  if (!isEquitySecurity(t)) return false;
  if (!DELIVERY_TYPES.has(t.type)) return false;
  if ((t.quantity ?? 0) <= EPS) return false;
  const sub = t.subtype?.toLowerCase() ?? '';
  if (EXCLUDED_SUBTYPES.has(sub)) return false;
  if (taxTreatment(t.accountSubtype) !== 'taxable') return false;
  return true;
}

function formatSharesShort(n: number): string {
  return Number.isInteger(n) ? String(n) : String(round4(n));
}

/**
 * Matches synced Plaid investment transactions to tracked vests awaiting confirmation,
 * and surfaces unrecorded vest candidates from brokerage transactions and vested-quantity deltas.
 */
export function detectEquityVests(input: DetectionInput): DetectionResult {
  const { grants, investmentTxns, vestedSnapshots, dismissedKeys, closesByTicker, securityFallbackByTicker, today } = input;

  const claimedTxnIds = new Set<string>();
  for (const g of grants) {
    for (const v of g.vests) {
      if (v.matchedTxnId) claimedTxnIds.add(v.matchedTxnId);
    }
  }

  const txnsByAccount = new Map<string, InvestmentTxnForDetection[]>();
  for (const t of investmentTxns) {
    const list = txnsByAccount.get(t.accountId);
    if (list) list.push(t);
    else txnsByAccount.set(t.accountId, [t]);
  }

  const deliveryCandidates = investmentTxns.filter(isCandidateDeliveryTxn);
  const claimedWithholdingIds = new Set<string>();

  // --- Part A: Match tracked vests awaiting confirmation ----------------------------------

  type TrackedCandidate = {
    vestId: string;
    grant: EquityGrant;
    vest: EquityGrant['vests'][number];
    txn: InvestmentTxnForDetection;
    withholding: PairedWithholding | null;
    matchKind: 'exact_gross' | 'net_share';
    score: number;
  };

  const trackedPairs: TrackedCandidate[] = [];
  for (const grant of grants) {
    if (grant.status === 'forfeited') continue;
    const grantTicker = normTicker(grant.ticker);
    if (!grantTicker) continue;

    for (const vest of grant.vests) {
      if (!vest.needsConfirmation || vest.matchedTxnId) continue;
      for (const txn of deliveryCandidates) {
        if (claimedTxnIds.has(txn.id)) continue;
        if (normTicker(txn.ticker) !== grantTicker) continue;
        const dayDiff = Math.abs(daysBetween(vest.vestDate, txn.date));
        if (dayDiff > TRACKED_MATCH_WINDOW_DAYS) continue;
        // For buys, require an explicit RSU/vest keyword so ordinary stock purchases don't match an RSU tranche.
        const hasVestKeyword = VEST_KEYWORDS.test(txn.name);
        if (txn.type === 'buy' && !hasVestKeyword) continue;
        if (NON_VEST_TRANSFER_KEYWORDS.test(txn.name) && !hasVestKeyword) continue;

        const delivered = round4(Math.abs(txn.quantity ?? 0));
        const exactTol = Math.max(0.05, vest.shares * 0.02);
        const ratio = vest.shares > EPS ? delivered / vest.shares : 0;

        let matchKind: 'exact_gross' | 'net_share' | null = null;
        if (Math.abs(delivered - vest.shares) <= exactTol) {
          matchKind = 'exact_gross';
        } else if (delivered < vest.shares && ratio >= 0.4 && ratio <= 0.95) {
          matchKind = 'net_share';
        }
        if (!matchKind) continue;

        const linkedMatch = grant.linkedAccountId !== null && txn.accountId === grant.linkedAccountId;
        if (grant.linkedAccountId !== null && !linkedMatch && !isStockPlan(txn.accountSubtype) && !hasVestKeyword) {
          continue;
        }

        const withholding = findPairedWithholding(txn, txnsByAccount, claimedWithholdingIds);
        let score = 0;
        if (linkedMatch) score += 60;
        else if (isStockPlan(txn.accountSubtype)) score += 35;
        score += matchKind === 'exact_gross' ? 40 : 25;
        if (hasVestKeyword) score += 25;
        if (withholding) score += 20;
        score -= dayDiff * 4;

        trackedPairs.push({ vestId: vest.id, grant, vest, txn, withholding, matchKind, score });
      }
    }
  }

  trackedPairs.sort((a, b) => b.score - a.score || a.txn.date.localeCompare(b.txn.date));

  const matchedByVestId = new Map<string, EquityVestSuggestedMatch>();
  const matchedTxnIdsThisRun = new Set<string>();

  for (const pair of trackedPairs) {
    if (matchedByVestId.has(pair.vestId) || matchedTxnIdsThisRun.has(pair.txn.id)) continue;
    matchedTxnIdsThisRun.add(pair.txn.id);
    if (pair.withholding) claimedWithholdingIds.add(pair.withholding.txnId);

    const delivered = round4(Math.abs(pair.txn.quantity ?? 0));
    const ticker = normTicker(pair.grant.ticker);
    const derivedTxnPrice =
      pair.txn.amount && Math.abs(pair.txn.amount) > 0 && delivered > EPS ? Math.abs(pair.txn.amount) / delivered : null;
    const price = resolvePrice(
      ticker,
      pair.vest.vestDate,
      [pair.withholding?.price, pair.txn.price, derivedTxnPrice],
      closesByTicker,
      securityFallbackByTicker,
    );

    let sharesWithheld = pair.withholding?.sharesWithheld ?? null;
    let taxWithheld = pair.withholding?.taxWithheld ?? null;
    let reason: string;

    if (pair.matchKind === 'net_share') {
      sharesWithheld = sharesWithheld ?? round4(Math.max(0, pair.vest.shares - delivered));
      if (taxWithheld === null && price !== null && sharesWithheld > 0) {
        taxWithheld = round2(sharesWithheld * price);
      }
      reason = `${formatSharesShort(delivered)} net sh delivered (${formatSharesShort(sharesWithheld)} sh withheld)`;
    } else if (pair.withholding?.kind === 'sell_to_cover' && sharesWithheld !== null) {
      reason = `${formatSharesShort(delivered)} sh delivered + ${formatSharesShort(sharesWithheld)} sh sold to cover`;
    } else if (pair.withholding?.kind === 'tax_withheld' && taxWithheld !== null) {
      reason = `${formatSharesShort(delivered)} sh delivered + $${Math.round(taxWithheld).toLocaleString('en-US')} tax withheld`;
    } else {
      reason = `${formatSharesShort(delivered)} sh delivered on ${pair.txn.date}`;
    }

    const confidence =
      pair.score >= 85 || (pair.matchKind === 'exact_gross' && (pair.withholding !== null || VEST_KEYWORDS.test(pair.txn.name)))
        ? 'high'
        : 'medium';

    matchedByVestId.set(pair.vestId, {
      txnId: pair.txn.id,
      date: pair.txn.date,
      accountId: pair.txn.accountId,
      accountName: pair.txn.accountName,
      accountOfficialName: pair.txn.accountOfficialName,
      institutionName: pair.txn.institutionName,
      accountMask: pair.txn.accountMask,
      txnName: pair.txn.name,
      sharesDelivered: delivered,
      vestPrice: price,
      sharesWithheld,
      taxWithheld,
      withholdingTxnId: pair.withholding?.txnId ?? null,
      confidence,
      reason,
    });
  }

  // --- Part B: Detect unrecorded vests (transactions + vested-quantity deltas) -------------

  const lookbackStart = addDays(today, -UNRECORDED_LOOKBACK_DAYS);
  const nonForfeitedVests = grants
    .filter((g) => g.status !== 'forfeited')
    .flatMap((g) =>
      g.vests
        .filter((v) => v.status !== 'forfeited')
        .map((v) => ({ grantId: g.id, ticker: normTicker(g.ticker), linkedAccountId: g.linkedAccountId, vestDate: v.vestDate })),
    );

  const isCoveredByTrackedVest = (ticker: string | null, date: string, windowStart = date, windowEnd = date) => {
    if (!ticker) return false;
    return nonForfeitedVests.some(
      (v) =>
        v.ticker === ticker &&
        v.vestDate >= addDays(windowStart, -EXISTING_VEST_COVER_DAYS) &&
        v.vestDate <= addDays(windowEnd, EXISTING_VEST_COVER_DAYS),
    );
  };

  const suggestGrantFor = (ticker: string | null, accountId: string): string | null => {
    const active = grants.filter((g) => g.status !== 'forfeited');
    if (ticker) {
      const exact = active.find((g) => normTicker(g.ticker) === ticker && g.linkedAccountId === accountId);
      if (exact) return exact.id;
      const byTicker = active.find((g) => normTicker(g.ticker) === ticker);
      if (byTicker) return byTicker.id;
      const untickeredOnAcct = active.find((g) => !normTicker(g.ticker) && g.linkedAccountId === accountId);
      return untickeredOnAcct?.id ?? null;
    }
    const byAcct = active.find((g) => g.linkedAccountId === accountId);
    return byAcct?.id ?? null;
  };

  const detectedVests: DetectedEquityVest[] = [];
  const detectedTxnEvents: { accountId: string; securityId: string | null; ticker: string | null; date: string }[] = [];

  // B1. Transaction heuristics
  for (const txn of deliveryCandidates) {
    if (txn.date < lookbackStart || txn.date > today) continue;
    if (claimedTxnIds.has(txn.id) || matchedTxnIdsThisRun.has(txn.id)) continue;

    const key = `txn:${txn.id}`;
    if (dismissedKeys.has(key)) continue;

    const ticker = normTicker(txn.ticker);
    if (isCoveredByTrackedVest(ticker, txn.date)) continue;

    const sub = txn.subtype?.toLowerCase() ?? '';
    const hasVestKeyword = VEST_KEYWORDS.test(txn.name);
    const hasNonVestKeyword = NON_VEST_TRANSFER_KEYWORDS.test(txn.name);
    if (hasNonVestKeyword && !hasVestKeyword) continue;

    const stockPlan = isStockPlan(txn.accountSubtype);
    const isZeroCostTransfer = txn.type === 'transfer' && Math.abs(txn.amount ?? 0) < 0.01;
    const isStockDistribution = sub === 'stock distribution';

    const withholding = findPairedWithholding(txn, txnsByAccount, claimedWithholdingIds);

    let confidence: 'high' | 'medium' | null = null;
    let reason = '';

    if (hasVestKeyword) {
      confidence = 'high';
      reason = withholding
        ? `RSU/vest delivery paired with ${withholding.kind === 'sell_to_cover' ? 'sell-to-cover' : 'tax withholding'}`
        : 'Transaction description indicates an RSU or stock award release';
    } else if (stockPlan && txn.type === 'transfer' && withholding) {
      confidence = 'high';
      reason =
        withholding.kind === 'sell_to_cover'
          ? `Stock plan delivery paired with ${formatSharesShort(withholding.sharesWithheld ?? 0)} sh sell-to-cover`
          : 'Stock plan delivery paired with tax withholding';
    } else if (isStockDistribution && withholding) {
      confidence = 'high';
      reason = 'Stock distribution paired with tax withholding';
    } else if (stockPlan && (isZeroCostTransfer || isStockDistribution)) {
      confidence = 'medium';
      reason = 'Zero-cost share delivery in stock plan account — verify gross shares vs. shares withheld';
    }

    if (!confidence) continue;

    if (withholding) claimedWithholdingIds.add(withholding.txnId);

    const delivered = round4(Math.abs(txn.quantity ?? 0));
    const derivedTxnPrice = txn.amount && Math.abs(txn.amount) > 0 && delivered > EPS ? Math.abs(txn.amount) / delivered : null;
    const price = resolvePrice(
      ticker,
      txn.date,
      [withholding?.price, txn.price, derivedTxnPrice],
      closesByTicker,
      securityFallbackByTicker,
    );

    let sharesWithheld = withholding?.sharesWithheld ?? null;
    const taxWithheld = withholding?.taxWithheld ?? null;
    let suggestedGrossShares = delivered;
    if (withholding?.kind === 'tax_withheld' && taxWithheld !== null && price !== null && price > 0) {
      // Broker delivered net shares and reported cash tax withheld separately.
      sharesWithheld = round4(taxWithheld / price);
      suggestedGrossShares = round4(delivered + sharesWithheld);
    }

    const grossValue = price !== null ? round2(suggestedGrossShares * price) : null;

    detectedVests.push({
      key,
      source: 'transaction',
      date: txn.date,
      accountId: txn.accountId,
      accountName: txn.accountName,
      accountOfficialName: txn.accountOfficialName,
      institutionName: txn.institutionName,
      accountMask: txn.accountMask,
      ticker,
      securityName: txn.securityName,
      sharesDelivered: delivered,
      suggestedGrossShares,
      price,
      sharesWithheld,
      taxWithheld,
      grossValue,
      matchedTxnId: txn.id,
      txnName: txn.name,
      confidence,
      reason,
      suggestedGrantId: suggestGrantFor(ticker, txn.accountId),
    });
    detectedTxnEvents.push({ accountId: txn.accountId, securityId: txn.securityId, ticker, date: txn.date });
  }

  // B2. Holding vested-quantity delta snapshots (for brokers that omit vest transactions)
  const snapsByKey = new Map<string, VestedSnapshotForDetection[]>();
  for (const s of vestedSnapshots) {
    if (!isEquitySecurity(s) || taxTreatment(s.accountSubtype) !== 'taxable') continue;
    const groupKey = `${s.accountId}|${s.securityId}`;
    const list = snapsByKey.get(groupKey);
    if (list) list.push(s);
    else snapsByKey.set(groupKey, [s]);
  }

  for (const list of snapsByKey.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]!;
      const curr = list[i]!;
      if (curr.date < lookbackStart || curr.date > today) continue;

      const delta = round4(curr.vestedQuantity - prev.vestedQuantity);
      if (delta <= 0.01) continue;

      // Require either unvested shares prior to the jump or a stock-plan account so ordinary brokerage holdings don't trigger.
      const hadUnvested = prev.quantity - prev.vestedQuantity > 0.01;
      if (!hadUnvested && !isStockPlan(curr.accountSubtype)) continue;

      const key = `delta:${curr.accountId}:${curr.securityId}:${curr.date}`;
      if (dismissedKeys.has(key)) continue;

      const ticker = normTicker(curr.ticker);
      if (isCoveredByTrackedVest(ticker, curr.date, prev.date, curr.date)) continue;

      // Skip if a regular buy, dismissed delivery, or already-detected vest transaction explains this jump.
      const acctTxns = txnsByAccount.get(curr.accountId) ?? [];
      const windowFrom = prev.date;
      const windowTo = addDays(curr.date, 2);
      const matchingWindowTxns = acctTxns.filter(
        (t) =>
          t.date >= windowFrom &&
          t.date <= windowTo &&
          ((t.securityId && t.securityId === curr.securityId) || (ticker && normTicker(t.ticker) === ticker)),
      );
      const buyQty = matchingWindowTxns
        .filter((t) => t.type === 'buy')
        .reduce((sum, t) => sum + Math.max(0, t.quantity ?? 0), 0);
      if (buyQty >= delta * 0.9) continue;

      if (matchingWindowTxns.some((t) => dismissedKeys.has(`txn:${t.id}`))) continue;

      const alreadyDetectedByTxn = detectedTxnEvents.some(
        (e) =>
          e.accountId === curr.accountId &&
          (e.securityId === curr.securityId || (ticker && e.ticker === ticker)) &&
          e.date >= addDays(prev.date, -2) &&
          e.date <= addDays(curr.date, 3),
      );
      if (alreadyDetectedByTxn) continue;

      const price = resolvePrice(ticker, curr.date, [curr.institutionPrice], closesByTicker, securityFallbackByTicker);
      const grossValue = price !== null ? round2(delta * price) : null;

      detectedVests.push({
        key,
        source: 'holding_delta',
        date: curr.date,
        accountId: curr.accountId,
        accountName: curr.accountName,
        accountOfficialName: curr.accountOfficialName,
        institutionName: curr.institutionName,
        accountMask: curr.accountMask,
        ticker,
        securityName: curr.securityName,
        sharesDelivered: delta,
        suggestedGrossShares: delta,
        price,
        sharesWithheld: null,
        taxWithheld: null,
        grossValue,
        matchedTxnId: null,
        txnName: null,
        confidence: 'medium',
        reason: `Vested shares increased by ${formatSharesShort(delta)} between ${prev.date} and ${curr.date} — confirm gross shares & tax withheld`,
        suggestedGrantId: suggestGrantFor(ticker, curr.accountId),
      });
    }
  }

  detectedVests.sort((a, b) => b.date.localeCompare(a.date) || (b.grossValue ?? 0) - (a.grossValue ?? 0));

  return { matchedByVestId, detectedVests };
}
