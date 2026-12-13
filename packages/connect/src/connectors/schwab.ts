import { encodeBase64Utf8, extractMask, normalizeText } from '../hash';
import { normalizeDateString } from '../parsers/csv';
import type {
  CanonicalAccount,
  CanonicalHolding,
  CanonicalInvestmentTransaction,
  CanonicalSecurity,
  SyncEnvelope,
} from '../types';

export type SchwabConfig = {
  appKey: string;
  appSecret: string;
  refreshToken: string;
  accessToken?: string;
  accessTokenExpiresAt?: number;
  baseUrl?: string;
};

export type SchwabTokenRefreshResult = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

const DEFAULT_SCHWAB_BASE = 'https://api.schwabapi.com';

/** Builds the Schwab Individual Developer OAuth2 authorization URL. */
export function buildSchwabAuthorizeUrl(appKey: string, redirectUri: string): string {
  const url = new URL(`${DEFAULT_SCHWAB_BASE}/v1/oauth/authorize`);
  url.searchParams.set('client_id', appKey);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  return url.toString();
}

/** Exchanges an authorization code or refresh token against Schwab's OAuth2 endpoint. */
export async function exchangeSchwabToken(
  params: {
    appKey: string;
    appSecret: string;
    grantType: 'authorization_code' | 'refresh_token';
    code?: string;
    redirectUri?: string;
    refreshToken?: string;
    baseUrl?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<SchwabTokenRefreshResult> {
  const base = (params.baseUrl ?? DEFAULT_SCHWAB_BASE).replace(/\/$/, '');
  const body = new URLSearchParams();
  body.set('grant_type', params.grantType);
  if (params.grantType === 'authorization_code') {
    body.set('code', params.code ?? '');
    body.set('redirect_uri', params.redirectUri ?? '');
  } else {
    body.set('refresh_token', params.refreshToken ?? '');
  }

  const res = await fetchImpl(`${base}/v1/oauth/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${encodeBase64Utf8(`${params.appKey}:${params.appSecret}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  if (!res.ok) {
    throw new Error(`Schwab OAuth token exchange failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? params.refreshToken ?? '',
    expiresAt: Date.now() + (data.expires_in ?? 1800) * 1000,
  };
}

/**
 * Syncs retail brokerage & IRA accounts, positions, cash sweeps, trades, and dividends via
 * Charles Schwab's official Individual Developer API (`developer.schwab.com`).
 */
export async function syncSchwab(
  config: SchwabConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ envelope: SyncEnvelope; tokens?: SchwabTokenRefreshResult }> {
  const base = (config.baseUrl ?? DEFAULT_SCHWAB_BASE).replace(/\/$/, '');
  let accessToken = config.accessToken;
  let refreshed: SchwabTokenRefreshResult | undefined;

  if (!accessToken || !config.accessTokenExpiresAt || config.accessTokenExpiresAt < Date.now() + 60_000) {
    refreshed = await exchangeSchwabToken(
      {
        appKey: config.appKey,
        appSecret: config.appSecret,
        grantType: 'refresh_token',
        refreshToken: config.refreshToken,
        baseUrl: base,
      },
      fetchImpl,
    );
    accessToken = refreshed.accessToken;
  }

  const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  const numbersRes = await fetchImpl(`${base}/trader/v1/accounts/accountNumbers`, { headers });
  if (!numbersRes.ok) throw new Error(`Schwab accountNumbers failed with HTTP ${numbersRes.status}`);
  const accountNumbers = (await numbersRes.json()) as { accountNumber: string; hashValue: string }[];
  const hashByNumber = new Map(accountNumbers.map((a) => [a.accountNumber, a.hashValue]));

  const acctsRes = await fetchImpl(`${base}/trader/v1/accounts?fields=positions`, { headers });
  if (!acctsRes.ok) throw new Error(`Schwab accounts fetch failed with HTTP ${acctsRes.status}`);
  const rawAccts = (await acctsRes.json()) as Record<string, unknown>[];

  const accounts: CanonicalAccount[] = [];
  const securitiesById = new Map<string, CanonicalSecurity>();
  const holdings: CanonicalHolding[] = [];
  const investmentTransactions: CanonicalInvestmentTransaction[] = [];

  const endDate = new Date().toISOString();
  const startDate = new Date(Date.now() - 365 * 86_400_000).toISOString();

  for (const wrapper of rawAccts) {
    const secAcct = (wrapper.securitiesAccount ?? wrapper) as Record<string, unknown>;
    const acctNum = String(secAcct.accountNumber ?? '');
    if (!acctNum) continue;
    const hashValue = hashByNumber.get(acctNum) ?? acctNum;
    const extId = `schwab_acct:${hashValue}`;
    const mask = extractMask(acctNum);
    const balances = (secAcct.currentBalances ?? {}) as Record<string, unknown>;
    const liqVal = typeof balances.liquidationValue === 'number' ? balances.liquidationValue : null;
    const cashBal =
      typeof balances.cashBalance === 'number'
        ? balances.cashBalance
        : typeof balances.availableFunds === 'number'
          ? balances.availableFunds
          : 0;

    accounts.push({
      externalId: extId,
      name: `Schwab Brokerage${mask ? ` ••${mask}` : ''}`,
      officialName: `Charles Schwab ${String(secAcct.type ?? 'Account')}`,
      mask,
      type: 'investment',
      subtype: 'brokerage',
      currentBalance: liqVal,
      availableBalance: cashBal,
      currency: 'USD',
    });

    const positions = Array.isArray(secAcct.positions) ? (secAcct.positions as Record<string, unknown>[]) : [];
    for (const p of positions) {
      const inst = (p.instrument ?? {}) as Record<string, unknown>;
      const symbol = String(inst.symbol ?? '').trim();
      if (!symbol) continue;
      const longQty = typeof p.longQuantity === 'number' ? p.longQuantity : 0;
      const shortQty = typeof p.shortQuantity === 'number' ? p.shortQuantity : 0;
      const qty = longQty - shortQty;
      if (Math.abs(qty) < 1e-8) continue;

      const mktVal = typeof p.marketValue === 'number' ? p.marketValue : null;
      const avgPrice = typeof p.averagePrice === 'number' ? p.averagePrice : null;
      const unitPrice = mktVal !== null && qty !== 0 ? Math.round((mktVal / qty) * 1_000_000) / 1_000_000 : null;
      const assetType = String(inst.assetType ?? 'EQUITY').toLowerCase();
      const secId = `schwab_sec:${inst.cusip || symbol}`;

      if (!securitiesById.has(secId)) {
        securitiesById.set(secId, {
          externalId: secId,
          tickerSymbol: symbol,
          cusip: typeof inst.cusip === 'string' ? inst.cusip : null,
          name: normalizeText(String(inst.description ?? symbol)),
          type: assetType.includes('cash') ? 'cash' : assetType.includes('fixed') || assetType.includes('bond') ? 'fixed income' : 'equity',
          closePrice: unitPrice,
        });
      }

      holdings.push({
        accountExternalId: extId,
        securityExternalId: secId,
        quantity: qty,
        institutionPrice: unitPrice,
        institutionValue: mktVal,
        costBasis: avgPrice !== null ? Math.round(avgPrice * Math.abs(qty) * 100) / 100 : null,
      });
    }

    if (cashBal > 0.005) {
      const cashSecId = 'schwab_sec:USD_CASH';
      if (!securitiesById.has(cashSecId)) {
        securitiesById.set(cashSecId, {
          externalId: cashSecId,
          tickerSymbol: 'USD',
          name: 'Schwab Cash',
          type: 'cash',
          closePrice: 1,
        });
      }
      holdings.push({
        accountExternalId: extId,
        securityExternalId: cashSecId,
        quantity: cashBal,
        institutionPrice: 1,
        institutionValue: cashBal,
        costBasis: cashBal,
      });
    }

    // Fetch recent transactions for this account
    const txUrl = `${base}/trader/v1/accounts/${encodeURIComponent(hashValue)}/transactions?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`;
    const txRes = await fetchImpl(txUrl, { headers }).catch(() => null);
    if (txRes?.ok) {
      const rawTxns = (await txRes.json()) as Record<string, unknown>[];
      for (const t of rawTxns) {
        const activityId = String(t.activityId ?? '');
        const dt = normalizeDateString(String(t.tradeDate ?? t.time ?? ''));
        const netAmt = typeof t.netAmount === 'number' ? t.netAmount : null;
        if (!activityId || !dt || netAmt === null) continue;

        const rawType = String(t.type ?? 'TRADE').toUpperCase();
        const items = Array.isArray(t.transferItems) ? (t.transferItems as Record<string, unknown>[]) : [];
        const primaryItem = items.find((i) => {
          const inst = (i.instrument ?? {}) as Record<string, unknown>;
          return inst.assetType !== 'CURRENCY';
        });
        const inst = (primaryItem?.instrument ?? {}) as Record<string, unknown>;
        const sym = typeof inst.symbol === 'string' ? inst.symbol : null;
        const secId = sym ? `schwab_sec:${inst.cusip || sym}` : null;
        if (secId && sym && !securitiesById.has(secId)) {
          securitiesById.set(secId, {
            externalId: secId,
            tickerSymbol: sym,
            name: normalizeText(String(inst.description ?? sym)),
            type: 'equity',
          });
        }
        const qty = typeof primaryItem?.amount === 'number' ? Math.abs(primaryItem.amount) : null;
        const price = typeof primaryItem?.price === 'number' ? primaryItem.price : null;
        const type = rawType.includes('DIVIDEND') || rawType.includes('INTEREST')
          ? 'cash'
          : netAmt < 0
            ? 'buy'
            : 'sell';

        const signedQty = qty !== null ? (type === 'sell' ? -qty : qty) : null;
        const subtype = rawType.includes('DIVIDEND')
          ? 'dividend'
          : rawType.includes('INTEREST')
            ? 'interest'
            : type;

        investmentTransactions.push({
          externalId: `schwab_txn:${activityId}`,
          accountExternalId: extId,
          securityExternalId: secId,
          date: dt,
          name: normalizeText(String(t.description ?? `${rawType}${sym ? ` ${sym}` : ''}`)),
          type,
          subtype,
          quantity: signedQty,
          price,
          amount: Math.round(-netAmt * 100) / 100,
        });
      }
    }
  }

  return {
    envelope: {
      provider: 'schwab',
      institution: { externalId: 'schwab', name: 'Charles Schwab', domain: 'schwab.com' },
      accounts,
      transactions: [],
      securities: [...securitiesById.values()],
      holdings,
      investmentTransactions,
      liabilities: [],
      statementChecks: [],
    },
    tokens: refreshed,
  };
}
