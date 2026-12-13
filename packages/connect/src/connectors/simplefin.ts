import { classifyTransaction } from '../categorize/merchant';
import { decodeBase64Utf8, encodeBase64Utf8, extractMask, normalizeText } from '../hash';
import type {
  CanonicalAccount,
  CanonicalAccountType,
  CanonicalHolding,
  CanonicalSecurity,
  CanonicalTransaction,
  SyncEnvelope,
} from '../types';

/**
 * Exchanges a one-time SimpleFIN Setup Token (base64 claim URL) for a permanent SimpleFIN Access URL.
 */
export async function claimSimpleFinSetupToken(
  setupToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const claimUrl = decodeBase64Utf8(setupToken).trim();
  if (!/^https?:\/\//i.test(claimUrl)) {
    throw new Error('Invalid SimpleFIN setup token');
  }
  const res = await fetchImpl(claimUrl, { method: 'POST' });
  if (!res.ok) {
    throw new Error(`SimpleFIN token claim failed with HTTP ${res.status} (tokens can only be claimed once)`);
  }
  const accessUrl = (await res.text()).trim();
  if (!/^https?:\/\//i.test(accessUrl)) {
    throw new Error('SimpleFIN did not return a valid access URL');
  }
  return accessUrl;
}

function inferSimpleFinAccountType(name: string, balance: number, hasHoldings: boolean): { type: CanonicalAccountType; subtype: string } {
  const s = name.toLowerCase();
  if (hasHoldings || /(401k|403b|ira|roth|brokerage|investment|portfolio|hsa|529)/.test(s)) {
    return { type: 'investment', subtype: s.includes('401') ? '401k' : s.includes('roth') ? 'roth' : s.includes('ira') ? 'ira' : 'brokerage' };
  }
  if (/(mortgage|home\s+loan)/.test(s)) return { type: 'mortgage', subtype: 'mortgage' };
  if (/(loan|auto\s+loan|student)/.test(s)) return { type: 'loan', subtype: 'loan' };
  if (/(credit|card|visa|mastercard|amex|sapphire|discover)/.test(s) || balance < 0) {
    if (/(checking|savings)/.test(s)) return { type: 'depository', subtype: s.includes('savings') ? 'savings' : 'checking' };
    if (/(credit|card|visa|mastercard|amex|sapphire|discover)/.test(s)) return { type: 'credit', subtype: 'credit card' };
  }
  if (/savings/.test(s)) return { type: 'depository', subtype: 'savings' };
  return { type: 'depository', subtype: 'checking' };
}

function unixToIsoDate(ts: number | string | undefined): string {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString().slice(0, 10);
  return new Date(n * 1000).toISOString().slice(0, 10);
}

/**
 * Syncs accounts, balances, transactions, and holdings from a SimpleFIN Bridge Access URL.
 */
export async function syncSimpleFin(
  accessUrl: string,
  options: { startDateUnix?: number } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<SyncEnvelope[]> {
  const parsed = new URL(accessUrl);
  const username = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  parsed.username = '';
  parsed.password = '';
  const accountsEndpoint = new URL(`${parsed.toString().replace(/\/$/, '')}/accounts`);
  const startTs = options.startDateUnix ?? Math.floor((Date.now() - 90 * 86_400_000) / 1000);
  accountsEndpoint.searchParams.set('start-date', String(startTs));

  const res = await fetchImpl(accountsEndpoint.toString(), {
    headers: {
      Authorization: `Basic ${encodeBase64Utf8(`${username}:${password}`)}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) throw new Error(`SimpleFIN accounts fetch failed with HTTP ${res.status}`);
  const payload = (await res.json()) as {
    errors?: string[];
    accounts?: Record<string, unknown>[];
  };

  // Group by organization so each institution emits a clean SyncEnvelope
  const byOrg = new Map<string, SyncEnvelope>();

  for (const rawAcct of payload.accounts ?? []) {
    const org = (rawAcct.org ?? {}) as Record<string, unknown>;
    const orgName = normalizeText(String(org.name ?? org.domain ?? 'SimpleFIN Institution'));
    const orgKey = String(org.id ?? org.domain ?? orgName);

    let env = byOrg.get(orgKey);
    if (!env) {
      env = {
        provider: 'simplefin',
        institution: {
          externalId: `sfin_org:${orgKey}`,
          name: orgName,
          domain: typeof org.domain === 'string' ? org.domain : undefined,
        },
        accounts: [],
        transactions: [],
        securities: [],
        holdings: [],
        investmentTransactions: [],
        liabilities: [],
        statementChecks: [],
      };
      byOrg.set(orgKey, env);
    }

    const acctId = String(rawAcct.id ?? '');
    if (!acctId) continue;
    const extAcctId = `sfin_acct:${acctId}`;
    const name = normalizeText(String(rawAcct.name ?? 'Account'));
    const rawBal = Number(rawAcct.balance ?? 0);
    const rawAvail = rawAcct['available-balance'] !== undefined ? Number(rawAcct['available-balance']) : null;
    const rawHoldings = Array.isArray(rawAcct.holdings) ? (rawAcct.holdings as Record<string, unknown>[]) : [];
    const { type, subtype } = inferSimpleFinAccountType(name, rawBal, rawHoldings.length > 0);
    const isLiability = type === 'credit' || type === 'loan' || type === 'mortgage';
    const currentBalance = isLiability && rawBal < 0 ? -rawBal : rawBal;

    const acct: CanonicalAccount = {
      externalId: extAcctId,
      name,
      officialName: name,
      mask: extractMask(name),
      type,
      subtype,
      currentBalance: Number.isFinite(currentBalance) ? currentBalance : null,
      availableBalance: rawAvail !== null && Number.isFinite(rawAvail) ? rawAvail : null,
      currency: typeof rawAcct.currency === 'string' ? rawAcct.currency : 'USD',
      asOf: rawAcct['balance-date'] ? unixToIsoDate(rawAcct['balance-date'] as number) : undefined,
    };
    env.accounts.push(acct);

    const rawTxns = Array.isArray(rawAcct.transactions) ? (rawAcct.transactions as Record<string, unknown>[]) : [];
    for (const t of rawTxns) {
      const txId = String(t.id ?? '');
      const rawAmt = Number(t.amount ?? NaN);
      if (!txId || !Number.isFinite(rawAmt)) continue;
      // SimpleFIN convention: negative = outflow, positive = inflow
      const amount = Math.round(-rawAmt * 100) / 100;
      const desc = normalizeText(String(t.description ?? t.payee ?? 'Transaction'));
      const payee = typeof t.payee === 'string' && t.payee.trim() ? normalizeText(t.payee) : null;
      const date = unixToIsoDate((t.posted ?? t.transacted_at) as number);
      const pending = Boolean(t.pending);
      const classified = classifyTransaction(desc, amount, payee);
      const txn: CanonicalTransaction = {
        externalId: `sfin_txn:${acctId}:${txId}`,
        accountExternalId: extAcctId,
        amount: Object.is(amount, -0) ? 0 : amount,
        currency: acct.currency,
        date,
        authorizedDate: t.transacted_at ? unixToIsoDate(t.transacted_at as number) : null,
        name: desc,
        merchantName: classified.merchantName,
        categoryPrimary: classified.categoryPrimary,
        categoryDetailed: classified.categoryDetailed,
        pending,
        fitid: txId,
        rawConfidence: 'exact',
      };
      env.transactions.push(txn);
    }

    const existingSecs = new Set(env.securities.map((s) => s.externalId));
    for (const h of rawHoldings) {
      const symbol = typeof h.symbol === 'string' && h.symbol.trim() ? h.symbol.trim().toUpperCase() : null;
      const hId = String(h.id ?? symbol ?? h.description ?? '');
      if (!hId) continue;
      const secId = `sfin_sec:${symbol ?? hId}`;
      const shares = Number(h.shares ?? 0);
      const mktVal = Number(h.market_value ?? NaN);
      const costBasis = Number(h.cost_basis ?? NaN);
      const purchasePrice = Number(h.purchase_price ?? NaN);
      const unitPrice = Number.isFinite(mktVal) && shares !== 0 ? Math.round((mktVal / shares) * 10000) / 10000 : null;

      if (!existingSecs.has(secId)) {
        existingSecs.add(secId);
        const sec: CanonicalSecurity = {
          externalId: secId,
          tickerSymbol: symbol,
          name: normalizeText(String(h.description ?? symbol ?? 'Holding')),
          type: 'equity',
          closePrice: unitPrice,
        };
        env.securities.push(sec);
      }

      const holding: CanonicalHolding = {
        accountExternalId: extAcctId,
        securityExternalId: secId,
        quantity: shares,
        institutionPrice: unitPrice,
        institutionValue: Number.isFinite(mktVal) ? mktVal : null,
        costBasis: Number.isFinite(costBasis)
          ? costBasis
          : Number.isFinite(purchasePrice) && shares
            ? Math.round(purchasePrice * shares * 100) / 100
            : null,
      };
      env.holdings.push(holding);
    }
  }

  return [...byOrg.values()];
}
