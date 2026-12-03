import {
  addDays,
  addMonths,
  daysBetween,
  UNCATEGORIZED,
  type CardPaymentBreakdownCategory,
  type CardPaymentCycleConfidence,
  type LinkedCardPayment,
} from '@meld/shared';
import { round2 } from './format';

export type PaymentTxnLike = {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  name: string;
  merchantName: string | null;
  category: string | null;
  plaidCategoryPrimary: string | null;
  plaidCategoryDetailed: string | null;
};

export type CreditAccountRef = {
  accountId: string;
  accountName: string;
  accountOfficialName: string | null;
  institutionName: string | null;
  accountMask: string | null;
};

export type AutopayLinkRef = {
  fundingAccountId: string;
  payeeAccountId: string;
};

export type CycleChargeInput = {
  date: string;
  amount: number;
  pending: boolean;
};

const BANK_OUTFLOW_RE = /\b(payment|autopay|epay|credit\s*c(a)?rd|card\s*s(vc|ervices)|pmt|pymt|bill\s*pay)\b/i;
const CARD_INFLOW_RE =
  /\b(autopay|thank\s*you|credit\s*card\s*payment|online\s*payment|electronic\s*payment|mobile\s*payment|payment\s*-|payment\s+received|epay|bill\s*pay)\b/i;
const CARD_PAYMENT_FALLBACK_RE = /\b(credit\s*c(a)?rd|card\s*s(vc|ervices)|card\s*autopay|autopay)\b/i;

const GENERIC_TOKENS = new Set([
  'bank',
  'card',
  'credit',
  'services',
  'service',
  'visa',
  'mastercard',
  'checking',
  'savings',
  'payment',
  'payments',
  'autopay',
  'online',
  'epay',
  'bill',
  'pay',
  'thank',
  'you',
  'the',
  'and',
  'for',
  'crd',
  'pmt',
  'pymt',
  'ach',
  'web',
  'electronic',
  'transfer',
  'loan',
]);

/** Whether a bank outflow looks like a payment or transfer toward another account (e.g. a card). */
export function isBankPaymentOutflow(
  t: Pick<PaymentTxnLike, 'amount' | 'name' | 'merchantName' | 'category' | 'plaidCategoryPrimary' | 'plaidCategoryDetailed'>,
): boolean {
  if (t.amount <= 0) return false;
  if (t.plaidCategoryDetailed?.startsWith('LOAN_PAYMENTS')) return true;
  if (t.plaidCategoryPrimary === 'TRANSFER_OUT' || t.plaidCategoryPrimary === 'LOAN_PAYMENTS') return true;
  if (t.category === 'TRANSFER_OUT' || t.category === 'LOAN_PAYMENTS') return true;
  return BANK_OUTFLOW_RE.test(`${t.name} ${t.merchantName ?? ''}`);
}

/** Whether a credit card inflow looks like a payment to the card rather than a merchant refund. */
export function isCardPaymentInflow(
  t: Pick<PaymentTxnLike, 'amount' | 'name'> &
    Partial<Pick<PaymentTxnLike, 'category' | 'plaidCategoryPrimary' | 'plaidCategoryDetailed'>>,
): boolean {
  if (t.amount >= 0) return false;
  if (t.plaidCategoryDetailed?.startsWith('LOAN_PAYMENTS')) return true;
  if (t.plaidCategoryPrimary === 'TRANSFER_IN' || t.plaidCategoryPrimary === 'LOAN_PAYMENTS') return true;
  if (t.category === 'TRANSFER_IN' || t.category === 'LOAN_PAYMENTS') return true;
  return CARD_INFLOW_RE.test(t.name) || /^\s*payment\b/i.test(t.name);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractDistinctiveTokens(texts: (string | null | undefined)[]): string[] {
  const tokens = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const part of text.toLowerCase().split(/[^a-z0-9]+/)) {
      if (part.length >= 3 && !GENERIC_TOKENS.has(part) && !/^\d+$/.test(part)) {
        tokens.add(part);
      }
    }
  }
  return [...tokens];
}

function nameOrMaskMatchesCard(bank: Pick<PaymentTxnLike, 'name' | 'merchantName'>, card: CreditAccountRef): boolean {
  const bankRaw = `${bank.name} ${bank.merchantName ?? ''}`;
  const mask = card.accountMask?.trim();
  if (mask && mask.length >= 3 && new RegExp(`(?:^|\\D)${escapeRegex(mask)}(?:$|\\D)`).test(bankRaw)) {
    return true;
  }
  const bankTokens = extractDistinctiveTokens([bank.merchantName, bank.name]);
  const cardTokens = extractDistinctiveTokens([card.institutionName, card.accountName, card.accountOfficialName]);
  if (!bankTokens.length || !cardTokens.length) return false;
  const bankSet = new Set(bankTokens);
  return cardTokens.some(
    (ct) => bankSet.has(ct) || (ct.length >= 4 && bankTokens.some((bt) => bt.startsWith(ct) || ct.startsWith(bt))),
  );
}

function toLinkedCard(card: CreditAccountRef, cardPayment: { id: string; date: string } | null): LinkedCardPayment {
  return {
    accountId: card.accountId,
    accountName: card.accountName,
    accountOfficialName: card.accountOfficialName,
    institutionName: card.institutionName,
    accountMask: card.accountMask,
    cardPaymentTransactionId: cardPayment?.id ?? null,
    cardPaymentDate: cardPayment?.date ?? null,
  };
}

/**
 * Matches bank payment outflows to visible credit cards.
 * Pass 1 pairs equal-and-opposite payment postings within ±5 days (using name/mask and autopay links as tie-breakers).
 * Pass 2 falls back to matching by card name/institution/mask when only the bank side has synced.
 */
export function matchBankPaymentsToCards({
  bankPayments,
  cardPayments,
  creditAccounts,
  autopayLinks,
}: {
  bankPayments: PaymentTxnLike[];
  cardPayments: PaymentTxnLike[];
  creditAccounts: CreditAccountRef[];
  autopayLinks: AutopayLinkRef[];
}): Map<string, LinkedCardPayment> {
  const result = new Map<string, LinkedCardPayment>();
  if (!bankPayments.length || !creditAccounts.length) return result;

  const creditById = new Map(creditAccounts.map((c) => [c.accountId, c]));
  const linkKeys = new Set(autopayLinks.map((l) => `${l.fundingAccountId}|${l.payeeAccountId}`));

  // Pass 1: equal-and-opposite counterpart matching within ±5 days.
  type PairCandidate = {
    bank: PaymentTxnLike;
    cardPayment: PaymentTxnLike;
    card: CreditAccountRef;
    score: number;
    dayDiff: number;
  };
  const candidates: PairCandidate[] = [];
  for (const bank of bankPayments) {
    if (bank.amount <= 0) continue;
    for (const cp of cardPayments) {
      const card = creditById.get(cp.accountId);
      if (!card) continue;
      if (Math.abs(bank.amount + cp.amount) >= 0.01) continue;
      const dayDiff = Math.abs(daysBetween(bank.date, cp.date));
      if (dayDiff > 5) continue;
      const nameMatch = nameOrMaskMatchesCard(bank, card) ? 4 : 0;
      const linkMatch = linkKeys.has(`${bank.accountId}|${card.accountId}`) ? 3 : 0;
      const score = nameMatch + linkMatch - 0.5 * dayDiff;
      candidates.push({ bank, cardPayment: cp, card, score, dayDiff });
    }
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.dayDiff - b.dayDiff ||
      b.bank.date.localeCompare(a.bank.date) ||
      a.bank.id.localeCompare(b.bank.id) ||
      a.cardPayment.id.localeCompare(b.cardPayment.id),
  );

  const usedBanks = new Set<string>();
  const usedCardPayments = new Set<string>();
  for (const c of candidates) {
    if (usedBanks.has(c.bank.id) || usedCardPayments.has(c.cardPayment.id)) continue;
    usedBanks.add(c.bank.id);
    usedCardPayments.add(c.cardPayment.id);
    result.set(c.bank.id, toLinkedCard(c.card, { id: c.cardPayment.id, date: c.cardPayment.date }));
  }

  // Pass 2: bank-only fallback when card payment side hasn't synced yet.
  for (const bank of bankPayments) {
    if (usedBanks.has(bank.id) || bank.amount <= 0) continue;
    const explicitCardPayment =
      bank.plaidCategoryDetailed === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' ||
      (!bank.plaidCategoryDetailed?.startsWith('LOAN_PAYMENTS_') &&
        CARD_PAYMENT_FALLBACK_RE.test(`${bank.name} ${bank.merchantName ?? ''}`));
    if (!explicitCardPayment) continue;

    let best: { card: CreditAccountRef; score: number } | null = null;
    for (const card of creditAccounts) {
      if (!nameOrMaskMatchesCard(bank, card)) continue;
      const maskHit =
        card.accountMask &&
        card.accountMask.trim().length >= 3 &&
        new RegExp(`(?:^|\\D)${escapeRegex(card.accountMask.trim())}(?:$|\\D)`).test(`${bank.name} ${bank.merchantName ?? ''}`);
      const linkHit = linkKeys.has(`${bank.accountId}|${card.accountId}`);
      const score = (maskHit ? 6 : 4) + (linkHit ? 3 : 0);
      if (!best || score > best.score || (score === best.score && card.accountId < best.card.accountId)) {
        best = { card, score };
      }
    }
    if (best) result.set(bank.id, toLinkedCard(best.card, null));
  }

  return result;
}

type PrefixIndex = {
  dates: string[];
  prefixCents: number[];
  prefixCount: number[];
};

function buildPrefixIndex(charges: readonly CycleChargeInput[]): PrefixIndex {
  const byDate = new Map<string, { cents: number; count: number }>();
  for (const c of charges) {
    const cents = Math.round(c.amount * 100);
    const cur = byDate.get(c.date);
    if (cur) {
      cur.cents += cents;
      cur.count += 1;
    } else {
      byDate.set(c.date, { cents, count: 1 });
    }
  }
  const dates = [...byDate.keys()].sort();
  const prefixCents = new Array<number>(dates.length + 1).fill(0);
  const prefixCount = new Array<number>(dates.length + 1).fill(0);
  for (let i = 0; i < dates.length; i++) {
    const entry = byDate.get(dates[i]!)!;
    prefixCents[i + 1] = prefixCents[i]! + entry.cents;
    prefixCount[i + 1] = prefixCount[i]! + entry.count;
  }
  return { dates, prefixCents, prefixCount };
}

function lowerBound(arr: readonly string[], target: string): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound(arr: readonly string[], target: string): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function queryWindow(idx: PrefixIndex, from: string, to: string): { cents: number; count: number } {
  if (from > to || !idx.dates.length) return { cents: 0, count: 0 };
  const l = lowerBound(idx.dates, from);
  const r = upperBound(idx.dates, to);
  return { cents: idx.prefixCents[r]! - idx.prefixCents[l]!, count: idx.prefixCount[r]! - idx.prefixCount[l]! };
}

export type ResolveCycleInput = {
  paymentDate: string;
  paymentAmount: number;
  cardPaymentDate: string | null;
  statementDate: string | null;
  nextPaymentDueDate: string | null;
  autopayRule: string | null;
  paymentDescription: string;
  prevCardPaymentDate: string | null;
  charges: CycleChargeInput[];
  earliestCardDate: string | null;
  customFrom?: string;
  customTo?: string;
};

export type ResolvedCycle = {
  from: string;
  to: string;
  confidence: CardPaymentCycleConfidence;
  difference: number;
  historyIncomplete: boolean;
};

function inferCycleBounds(input: Omit<ResolveCycleInput, 'customFrom' | 'customTo'>): {
  from: string;
  to: string;
  confidence: Exclude<CardPaymentCycleConfidence, 'custom'>;
} {
  const anchorDate = input.cardPaymentDate ?? input.paymentDate;
  const targetCents = Math.round(input.paymentAmount * 100);
  const postedIdx = buildPrefixIndex(input.charges.filter((c) => !c.pending));
  const allIdx = buildPrefixIndex(input.charges);

  // Case 1: Bank reported a statement issue date.
  if (input.statementDate) {
    const rawGrace = input.nextPaymentDueDate ? daysBetween(input.statementDate, input.nextPaymentDueDate) : 25;
    const graceDays = rawGrace >= 15 && rawGrace <= 35 ? rawGrace : 25;
    const expectedClose = addDays(anchorDate, -graceDays);

    const kCandidates: { k: number; estClose: string; estPrevClose: string; dist: number }[] = [];
    const windowStart = addDays(anchorDate, -40);
    for (let k = -36; k <= 12; k++) {
      const estClose = addMonths(input.statementDate, k);
      if (estClose < windowStart || estClose > anchorDate) continue;
      kCandidates.push({
        k,
        estClose,
        estPrevClose: addMonths(input.statementDate, k - 1),
        dist: Math.abs(daysBetween(estClose, expectedClose)),
      });
    }
    // Fallback if statementDate was weirdly far or future-dated relative to anchorDate.
    if (!kCandidates.length) {
      const approxMonths = Math.round(daysBetween(input.statementDate, expectedClose) / 30);
      const estClose = addMonths(input.statementDate, approxMonths);
      kCandidates.push({
        k: approxMonths,
        estClose: estClose <= anchorDate ? estClose : addMonths(estClose, -1),
        estPrevClose: addMonths(input.statementDate, (estClose <= anchorDate ? approxMonths : approxMonths - 1) - 1),
        dist: 0,
      });
    }
    kCandidates.sort((a, b) => a.dist - b.dist || b.estClose.localeCompare(a.estClose));

    type MatchCandidate = {
      from: string;
      to: string;
      centsDiff: number;
      penalty: number;
      cycleDaysDiff: number;
    };

    const searchExactWithIndex = (idx: PrefixIndex): MatchCandidate | null => {
      let best: MatchCandidate | null = null;
      for (const kc of kCandidates) {
        const offsets: { dPrev: number; dClose: number; penalty: number }[] = [];
        for (let dPrev = -4; dPrev <= 4; dPrev++) {
          for (let dClose = -4; dClose <= 4; dClose++) {
            const penalty =
              Math.abs(dPrev) + Math.abs(dClose) + (kc.k === 0 && dClose !== 0 ? 0.5 : 0) + kc.dist * 0.05;
            offsets.push({ dPrev, dClose, penalty });
          }
        }
        offsets.sort((a, b) => a.penalty - b.penalty);
        for (const o of offsets) {
          const close = addDays(kc.estClose, o.dClose);
          const prevClose = addDays(kc.estPrevClose, o.dPrev);
          if (close > anchorDate) continue;
          const cycleDays = daysBetween(prevClose, close);
          if (cycleDays < 24 || cycleDays > 37) continue;
          const from = addDays(prevClose, 1);
          const w = queryWindow(idx, from, close);
          if (w.count === 0) continue;
          const centsDiff = Math.abs(w.cents - targetCents);
          if (centsDiff <= 1) {
            const cand: MatchCandidate = {
              from,
              to: close,
              centsDiff,
              penalty: o.penalty,
              cycleDaysDiff: Math.abs(cycleDays - 30),
            };
            if (
              !best ||
              cand.centsDiff < best.centsDiff ||
              (cand.centsDiff === best.centsDiff &&
                (cand.penalty < best.penalty || (cand.penalty === best.penalty && cand.cycleDaysDiff < best.cycleDaysDiff)))
            ) {
              best = cand;
            }
          }
        }
      }
      return best;
    };

    const exact = searchExactWithIndex(postedIdx) ?? searchExactWithIndex(allIdx);
    if (exact) return { from: exact.from, to: exact.to, confidence: 'exact' };

    const primary = kCandidates[0]!;
    return {
      from: addDays(primary.estPrevClose, 1),
      to: primary.estClose,
      confidence: 'statement',
    };
  }

  // Case 2: No statementDate reported by Liabilities.
  const searchNoStatement = (idx: PrefixIndex) => {
    let best: { from: string; to: string; centsDiff: number; score: number } | null = null;
    const consider = (from: string, close: string, prevClose: string, score: number) => {
      const w = queryWindow(idx, from, close);
      if (w.count === 0) return;
      const centsDiff = Math.abs(w.cents - targetCents);
      if (centsDiff > 1) return;
      if (
        !best ||
        centsDiff < best.centsDiff ||
        (centsDiff === best.centsDiff && (score < best.score || (score === best.score && close > best.to)))
      ) {
        best = { from, to: close, centsDiff, score };
      }
    };

    // Strategy A: standard ~25-day grace period statement cycle.
    for (let offset = 0; offset <= 34; offset++) {
      const close = addDays(anchorDate, -offset);
      const basePrev = addMonths(close, -1);
      for (let dPrev = -3; dPrev <= 3; dPrev++) {
        const prevClose = addDays(basePrev, dPrev);
        const cycleDays = daysBetween(prevClose, close);
        if (cycleDays < 24 || cycleDays > 37) continue;
        const score = Math.abs(offset - 25) + Math.abs(cycleDays - 30) * 0.25;
        consider(addDays(prevClose, 1), close, prevClose, score);
      }
    }

    // Strategy B: manual "pay full balance between payments" payers.
    if (input.prevCardPaymentDate) {
      const gap = daysBetween(input.prevCardPaymentDate, anchorDate);
      if (gap >= 15 && gap <= 45) {
        for (let dClose = -3; dClose <= 0; dClose++) {
          const close = addDays(anchorDate, dClose);
          for (let dPrev = -3; dPrev <= 3; dPrev++) {
            const prevClose = addDays(input.prevCardPaymentDate, dPrev);
            const cycleDays = daysBetween(prevClose, close);
            if (cycleDays < 15 || cycleDays > 45) continue;
            const score = Math.abs(dClose) + Math.abs(dPrev) + 2;
            consider(addDays(prevClose, 1), close, prevClose, score);
          }
        }
      }
    }

    return best as { from: string; to: string; centsDiff: number; score: number } | null;
  };

  const exact = searchNoStatement(postedIdx) ?? searchNoStatement(allIdx);
  if (exact) return { from: exact.from, to: exact.to, confidence: 'exact' };

  const statementStyle =
    input.autopayRule === 'statement_balance' || /\b(autopay|automatic|statement)\b/i.test(input.paymentDescription);
  const to = statementStyle ? addDays(anchorDate, -25) : anchorDate;
  const from = addDays(addMonths(to, -1), 1);
  return { from, to, confidence: 'estimated' };
}

/** Resolves the billing cycle window `[from, to]` for a credit card payment. */
export function resolveCardPaymentCycle(input: ResolveCycleInput): ResolvedCycle {
  const { customFrom, customTo, ...rest } = input;
  const targetCents = Math.round(input.paymentAmount * 100);
  const allIdx = buildPrefixIndex(input.charges);

  let from: string;
  let to: string;
  let confidence: CardPaymentCycleConfidence;

  if (customFrom !== undefined || customTo !== undefined) {
    if (customFrom !== undefined && customTo !== undefined) {
      from = customFrom;
      to = customTo;
    } else {
      const inferred = inferCycleBounds(rest);
      from = customFrom ?? (customTo! < inferred.from ? customTo! : inferred.from);
      to = customTo ?? (customFrom! > inferred.to ? customFrom! : inferred.to);
    }
    confidence = 'custom';
  } else {
    const inferred = inferCycleBounds(rest);
    from = inferred.from;
    to = inferred.to;
    confidence = inferred.confidence;
  }

  const netCents = queryWindow(allIdx, from, to).cents;
  const difference = round2((netCents - targetCents) / 100);
  const historyIncomplete = Boolean(input.earliestCardDate && input.earliestCardDate > from);

  return { from, to, confidence, difference, historyIncomplete };
}

/** Summarizes charges, refunds/credits, net total, and category totals for transactions inside a cycle. */
export function summarizeBreakdown(txns: readonly { amount: number; category: string | null }[]): {
  chargesTotal: number;
  creditsTotal: number;
  netTotal: number;
  categories: CardPaymentBreakdownCategory[];
} {
  let chargesCents = 0;
  let creditsCents = 0;
  const byCategory = new Map<string, { cents: number; count: number }>();

  for (const t of txns) {
    const cents = Math.round(t.amount * 100);
    if (cents > 0) chargesCents += cents;
    else if (cents < 0) creditsCents += -cents;

    const key = t.category ?? UNCATEGORIZED;
    const cur = byCategory.get(key);
    if (cur) {
      cur.cents += cents;
      cur.count += 1;
    } else {
      byCategory.set(key, { cents, count: 1 });
    }
  }

  const categories: CardPaymentBreakdownCategory[] = [...byCategory.entries()]
    .map(([category, v]) => ({ category, amount: round2(v.cents / 100), count: v.count }))
    .sort((a, b) => b.amount - a.amount || b.count - a.count || a.category.localeCompare(b.category));

  return {
    chargesTotal: round2(chargesCents / 100),
    creditsTotal: round2(creditsCents / 100),
    netTotal: round2((chargesCents - creditsCents) / 100),
    categories,
  };
}
