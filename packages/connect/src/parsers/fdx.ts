import { classifyTransaction } from '../categorize/merchant';
import { extractMask, normalizeText } from '../hash';
import { normalizeDateString } from './csv';
import type {
  CanonicalAccount,
  CanonicalAccountType,
  CanonicalHolding,
  CanonicalLiability,
  CanonicalSecurity,
  CanonicalTransaction,
  ConnectorKind,
  SyncEnvelope,
} from '../types';

function mapFdxAccountCategory(category?: string, accountType?: string): { type: CanonicalAccountType; subtype: string } {
  const cat = (category ?? '').toUpperCase();
  const sub = (accountType ?? '').toUpperCase();

  if (cat.includes('LOC') || sub.includes('CREDITCARD') || sub === 'LINEOFCREDIT') {
    return { type: 'credit', subtype: 'credit card' };
  }
  if (cat.includes('LOAN') || sub.includes('MORTGAGE') || sub.includes('LOAN')) {
    if (sub.includes('MORTGAGE')) return { type: 'mortgage', subtype: 'mortgage' };
    if (sub.includes('STUDENT')) return { type: 'loan', subtype: 'student' };
    if (sub.includes('AUTO')) return { type: 'loan', subtype: 'auto' };
    return { type: 'loan', subtype: 'loan' };
  }
  if (cat.includes('INVESTMENT') || /(401K|403B|IRA|ROTH|BROKERAGE|529|HSA)/.test(sub)) {
    if (sub.includes('ROTH') && sub.includes('401')) return { type: 'investment', subtype: 'roth 401k' };
    if (sub.includes('401K')) return { type: 'investment', subtype: '401k' };
    if (sub.includes('ROTH')) return { type: 'investment', subtype: 'roth' };
    if (sub.includes('IRA')) return { type: 'investment', subtype: 'ira' };
    if (sub.includes('HSA')) return { type: 'investment', subtype: 'hsa' };
    if (sub.includes('529')) return { type: 'investment', subtype: '529' };
    return { type: 'investment', subtype: 'brokerage' };
  }
  if (sub.includes('SAVINGS')) return { type: 'depository', subtype: 'savings' };
  if (sub.includes('MONEYMARKET')) return { type: 'depository', subtype: 'money market' };
  if (sub.includes('CD')) return { type: 'depository', subtype: 'cd' };
  return { type: 'depository', subtype: 'checking' };
}

/**
 * Parses Financial Data Exchange (FDX v5/v6 — the CFPB Section 1033 US Open Banking standard)
 * JSON payloads into a canonical `SyncEnvelope`.
 */
export function parseFdxPayload(
  payload: Record<string, unknown>,
  options: { provider?: ConnectorKind; institutionName?: string } = {},
): SyncEnvelope {
  const provider = options.provider ?? 'fdx';
  const accounts: CanonicalAccount[] = [];
  const transactions: CanonicalTransaction[] = [];
  const securitiesById = new Map<string, CanonicalSecurity>();
  const holdings: CanonicalHolding[] = [];
  const liabilities: CanonicalLiability[] = [];

  const rawAccounts = Array.isArray(payload.accounts) ? payload.accounts : [];
  for (const entry of rawAccounts) {
    if (!entry || typeof entry !== 'object') continue;
    const wrapper = entry as Record<string, unknown>;
    const innerKey = ['depositAccount', 'locAccount', 'investmentAccount', 'loanAccount'].find(
      (k) => wrapper[k] && typeof wrapper[k] === 'object',
    );
    const a = (innerKey ? (wrapper[innerKey] as Record<string, unknown>) : wrapper);
    const accountId = String(a.accountId ?? '');
    if (!accountId) continue;

    const { type, subtype } = mapFdxAccountCategory(
      String(a.accountCategory ?? innerKey ?? ''),
      String(a.accountType ?? ''),
    );
    const currentBalance =
      typeof a.currentBalance === 'number'
        ? a.currentBalance
        : typeof a.principalBalance === 'number'
          ? a.principalBalance
          : typeof a.currentValue === 'number'
            ? a.currentValue
            : null;
    const availableBalance =
      typeof a.availableBalance === 'number'
        ? a.availableBalance
        : typeof a.availableCash === 'number'
          ? a.availableCash
          : typeof a.availableCredit === 'number'
            ? a.availableCredit
            : null;
    const displayNum = typeof a.accountNumberDisplay === 'string' ? a.accountNumberDisplay : null;
    const currencyObj = a.currency as Record<string, unknown> | undefined;
    const currency = typeof currencyObj?.currencyCode === 'string' ? currencyObj.currencyCode : 'USD';

    accounts.push({
      externalId: `fdx_acct:${accountId}`,
      name: normalizeText(String(a.nickname ?? a.productName ?? a.description ?? subtype)),
      officialName: a.productName ? normalizeText(String(a.productName)) : null,
      mask: extractMask(displayNum),
      type,
      subtype,
      currentBalance,
      availableBalance,
      creditLimit: typeof a.creditLine === 'number' ? a.creditLine : null,
      currency,
    });

    if (type === 'credit' || type === 'loan' || type === 'mortgage') {
      liabilities.push({
        accountExternalId: `fdx_acct:${accountId}`,
        kind: type === 'mortgage' ? 'mortgage' : type === 'credit' ? 'credit' : subtype === 'student' ? 'student' : 'credit',
        interestRatePct:
          typeof a.interestRate === 'number'
            ? a.interestRate
            : typeof a.purchasesApr === 'number'
              ? a.purchasesApr
              : null,
        minimumPayment: typeof a.minimumPaymentAmount === 'number' ? a.minimumPaymentAmount : null,
        nextPaymentDueDate: normalizeDateString(String(a.nextPaymentDate ?? '')),
        originationPrincipal: typeof a.originalPrincipal === 'number' ? a.originalPrincipal : null,
        escrowBalance: typeof a.escrowBalance === 'number' ? a.escrowBalance : null,
      });
    }

    if (Array.isArray(a.holdings)) {
      for (const hRaw of a.holdings) {
        if (!hRaw || typeof hRaw !== 'object') continue;
        const h = hRaw as Record<string, unknown>;
        const symbol = typeof h.symbol === 'string' ? h.symbol : null;
        const secId = `sec:${String(h.holdingId ?? symbol ?? h.holdingName ?? 'unknown')}`;
        if (!securitiesById.has(secId)) {
          securitiesById.set(secId, {
            externalId: secId,
            tickerSymbol: symbol,
            name: normalizeText(String(h.holdingName ?? symbol ?? 'Holding')),
            type: typeof h.holdingType === 'string' ? h.holdingType.toLowerCase() : 'equity',
            closePrice: typeof h.currentUnitPrice === 'number' ? h.currentUnitPrice : null,
          });
        }
        if (typeof h.units === 'number') {
          holdings.push({
            accountExternalId: `fdx_acct:${accountId}`,
            securityExternalId: secId,
            quantity: h.units,
            institutionPrice: typeof h.currentUnitPrice === 'number' ? h.currentUnitPrice : null,
            institutionValue: typeof h.marketValue === 'number' ? h.marketValue : null,
            costBasis: typeof h.purchasedPrice === 'number' ? Math.round(h.purchasedPrice * h.units * 100) / 100 : null,
          });
        }
      }
    }
  }

  const rawTxns = Array.isArray(payload.transactions) ? payload.transactions : [];
  for (const entry of rawTxns) {
    if (!entry || typeof entry !== 'object') continue;
    const wrapper = entry as Record<string, unknown>;
    const innerKey = ['depositTransaction', 'locTransaction', 'investmentTransaction', 'loanTransaction'].find(
      (k) => wrapper[k] && typeof wrapper[k] === 'object',
    );
    const t = innerKey ? (wrapper[innerKey] as Record<string, unknown>) : wrapper;
    const txId = String(t.transactionId ?? '');
    const acctId = String(t.accountId ?? '');
    const date = normalizeDateString(String(t.postedTimestamp ?? t.transactionTimestamp ?? ''));
    if (!txId || !acctId || !date || typeof t.amount !== 'number') continue;

    // FDX uses debitCreditMemo = 'DEBIT' | 'CREDIT' with unsigned positive amounts (or signed amounts).
    const memoType = String(t.debitCreditMemo ?? '').toUpperCase();
    let amount = t.amount;
    if (memoType === 'CREDIT') amount = -Math.abs(t.amount);
    else if (memoType === 'DEBIT') amount = Math.abs(t.amount);
    const desc = normalizeText(String(t.description ?? t.memo ?? 'Transaction'));
    const classified = classifyTransaction(desc, amount);

    transactions.push({
      externalId: `fdx_txn:${acctId}:${txId}`,
      accountExternalId: `fdx_acct:${acctId}`,
      amount: Math.round(amount * 100) / 100,
      currency: 'USD',
      date,
      authorizedDate: normalizeDateString(String(t.transactionTimestamp ?? '')),
      name: desc,
      merchantName: classified.merchantName,
      categoryPrimary: classified.categoryPrimary,
      categoryDetailed: classified.categoryDetailed,
      pending: String(t.status ?? '').toUpperCase() === 'PENDING',
      fitid: txId,
      rawConfidence: 'exact',
    });
  }

  return {
    provider,
    institution: options.institutionName ? { name: options.institutionName } : undefined,
    accounts,
    transactions,
    securities: [...securitiesById.values()],
    holdings,
    investmentTransactions: [],
    liabilities,
    statementChecks: [],
  };
}
