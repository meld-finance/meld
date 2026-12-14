import { classifyTransaction } from '../categorize/merchant';
import {
  backfillMissingCostBasisFromTrades,
  classifyInvestmentAction,
  normalizeInvestmentSigns,
  resolveSecurityMetadata,
} from '../categorize/securities';
import { deterministicId, extractMask, normalizeText } from '../hash';
import { normalizeDateString, parseCsv, parseCurrencyNumber } from '../parsers/csv';
import { parseFdxPayload } from '../parsers/fdx';
import { parseOfx } from '../parsers/ofx';
import type {
  CanonicalAccount,
  CanonicalAccountType,
  CanonicalHolding,
  CanonicalInvestmentTransaction,
  CanonicalLiability,
  CanonicalSecurity,
  CanonicalTransaction,
  ConnectorKind,
  SyncEnvelope,
} from '../types';
import {
  synthesizeNetworkTapsFromStructure,
  synthesizeTableExtractorFromStructure,
  type CapturedTableSnapshot,
} from './redact';
import type { InstitutionRecipe, NetworkTapSpec, TableExtractorSpec } from './schema';

export type CapturedExportFile = {
  format: 'ofx' | 'qfx' | 'csv' | 'fdx';
  url?: string;
  filename?: string;
  content: string;
};

export type CapturedNetworkResponse = {
  url: string;
  json: unknown;
};

export type SessionCaptureBundle = {
  provider: Extract<ConnectorKind, 'vault' | 'extension'>;
  pageUrl: string;
  pageTitle?: string;
  exports?: CapturedExportFile[];
  network?: CapturedNetworkResponse[];
  tables?: CapturedTableSnapshot[];
  /** Optional discovered account balance cards on dashboard */
  accountCards?: {
    name: string;
    mask?: string | null;
    balance: string | number;
    type?: CanonicalAccountType;
  }[];
  /** Optional APR, credit limit, minimum payment, and due-date details captured on card/loan detail pages */
  liabilityCards?: {
    accountMaskHint?: string | null;
    accountNameHint?: string | null;
    interestRatePct?: string | number | null;
    minimumPayment?: string | number | null;
    nextPaymentDueDate?: string | null;
    creditLimit?: string | number | null;
    originationPrincipal?: string | number | null;
    escrowBalance?: string | number | null;
  }[];
};

function readDotPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

type ExtractedArrayItem = {
  item: Record<string, unknown>;
  parent: Record<string, unknown> | null;
};

/**
 * Traverses both flat paths (`holdings`, `data.positions`) AND nested array-of-parents paths
 * (`accounts[].holdings`, `data.portfolios[].positions`), carrying each item's enclosing parent
 * object so child holdings/trades link automatically to their owning brokerage account.
 */
function readItemsAlongPath(root: unknown, itemsPath: string): ExtractedArrayItem[] {
  if (!itemsPath) {
    if (!Array.isArray(root)) return [];
    return root
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x))
      .map((item) => ({ item, parent: null }));
  }

  const segments = itemsPath.split('.').filter(Boolean);
  const out: ExtractedArrayItem[] = [];

  const walk = (node: unknown, idx: number, parent: Record<string, unknown> | null) => {
    if (node === null || node === undefined || typeof node !== 'object') return;
    if (idx === segments.length) {
      if (Array.isArray(node)) {
        for (const el of node) {
          if (el && typeof el === 'object' && !Array.isArray(el)) {
            out.push({ item: el as Record<string, unknown>, parent });
          }
        }
      } else if (typeof node === 'object') {
        out.push({ item: node as Record<string, unknown>, parent });
      }
      return;
    }

    const seg = segments[idx]!;
    if (seg === '*') {
      if (Array.isArray(node)) {
        for (const el of node) {
          if (el && typeof el === 'object' && !Array.isArray(el)) {
            walk(el, idx + 1, el as Record<string, unknown>);
          }
        }
      } else {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            const enriched = { accountId: (v as Record<string, unknown>).accountId ?? k, ...(v as Record<string, unknown>) };
            walk(enriched, idx + 1, enriched);
          }
        }
      }
      return;
    }
    if (seg.endsWith('[]')) {
      const key = seg.slice(0, -2);
      const arr = key ? (node as Record<string, unknown>)[key] : node;
      if (!Array.isArray(arr)) return;
      for (const el of arr) {
        if (el && typeof el === 'object' && !Array.isArray(el)) {
          walk(el, idx + 1, el as Record<string, unknown>);
        }
      }
      return;
    }

    walk((node as Record<string, unknown>)[seg], idx + 1, parent);
  };

  walk(root, 0, null);
  return out;
}

function extractParentAccountHint(parent: Record<string, unknown> | null): {
  rawId: string | null;
  name: string | null;
  mask: string | null;
} {
  if (!parent) return { rawId: null, name: null, mask: null };
  const idKeys = ['accountId', 'acctId', 'accountNumber', 'id', 'accountKey', 'accountUid', 'adxAccountId'];
  const nameKeys = ['nickname', 'accountName', 'accountDisplayName', 'displayName', 'name', 'accountTitle', 'registrationName'];
  const maskKeys = ['mask', 'last4', 'lastFour', 'accountNumberDisplay', 'displayAccountNumber', 'accountNumber'];

  let rawId: string | null = null;
  for (const k of idKeys) {
    const v = parent[k];
    if (typeof v === 'string' || typeof v === 'number') {
      const s = String(v).trim();
      if (s) {
        rawId = s;
        break;
      }
    }
  }
  let name: string | null = null;
  for (const k of nameKeys) {
    const v = parent[k];
    if (typeof v === 'string' && v.trim()) {
      name = normalizeText(v);
      break;
    }
  }
  let mask: string | null = null;
  for (const k of maskKeys) {
    const v = parent[k];
    if (typeof v === 'string' || typeof v === 'number') {
      const m = extractMask(String(v));
      if (m) {
        mask = m;
        break;
      }
    }
  }
  return { rawId, name, mask };
}

/**
 * Splits combined brokerage symbol cells like `"VTI Vanguard Total Stock Market ETF"` or
 * `"VFIAX - Vanguard 500 Index"` into a clean ticker and security name.
 */
function splitTickerAndName(rawSym: string, rawName: string): { symbol: string; name: string } {
  const sym = rawSym.replace(/[*]+$/g, '').trim();
  const name = normalizeText(rawName);
  if (!sym) return { symbol: '', name };
  const combo = sym.match(/^([A-Z]{1,6}(?:\.[A-Z])?)\s*(?:[-–—|:]\s*|\s+)(.{3,})$/);
  if (combo) {
    return { symbol: combo[1]!, name: name && name !== sym ? name : normalizeText(combo[2]!) };
  }
  return { symbol: sym, name: name || sym };
}

const TRANSACTION_ROW_NOISE_RE =
  /(?:^\s*\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b(?:DES|INDN|CO\s+ID|PPD\s+ID|WEB\s+ID|ORIG\s+CO)\s*:|\bID:[xX*0-9]+|#\s*[xX*]{3,}\d{3,4}|\b(?:WITHDRWL|ATM\s+\d{1,2}\/\d{1,2}|POS\s+DEBIT|ACH\s+DEBIT|ACH\s+CREDIT|DIRECT\s+DEP|RECURRING\s+DEBIT|CHECK\s+#\d+)\b)/i;

const DEBIT_CHECKCARD_RE = /\b(check\s*card|debit\s*card|atm\s*card)\b/i;

/**
 * Guards against scraping transaction table rows (e.g. `08/26/2026 PGANDE DES:WEB ONLINE ID:XXXXX2226`)
 * or zero-balance linked debit-card tiles (e.g. `PLATINUM CHECKCARD - 8443 $0.00`) as accounts.
 */
export function isLikelyTransactionOrGhostAccount(name: string, balance?: number | null): boolean {
  const clean = normalizeText(name);
  if (!clean || clean.length > 120) return true;
  if (TRANSACTION_ROW_NOISE_RE.test(clean)) return true;
  if (DEBIT_CHECKCARD_RE.test(clean) && (balance === null || balance === undefined || Math.abs(balance) < 0.01)) {
    return true;
  }
  return false;
}

/**
 * Unwraps both flat money scalars (`1234.56`, `"$1,234.56"`) and nested enterprise money objects
 * (`{ amount: 1234.56, currencyCode: "USD" }`, `{ value: "-42.10" }`, `{ formattedAmount: "$42.10" }`).
 */
function extractMoneyValue(raw: unknown): number | null {
  if (typeof raw === 'number' || typeof raw === 'string') return parseCurrencyNumber(raw);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    for (const k of ['amount', 'value', 'val', 'balance', 'rawAmount', 'formattedAmount', 'displayAmount']) {
      if (k in rec && (typeof rec[k] === 'number' || typeof rec[k] === 'string')) {
        const parsed = parseCurrencyNumber(rec[k] as string | number);
        if (parsed !== null) return parsed;
      }
    }
  }
  return null;
}

function extractMaskFromLabel(text: string): string | null {
  const m = text.match(/(?:[*•xX.…]{2,}|\(\s*[.…*•xX-]{2,}|ending\s+in\s+|[A-Za-z)]\s+[-–—]\s*)(\d{4})\b/i);
  return m ? m[1]! : extractMask(text);
}

function inferAccountTypeFromLabel(label: string, fallback: CanonicalAccountType): { type: CanonicalAccountType; subtype: string } {
  const s = label.toLowerCase();
  // Debit / ATM / Checkcards (e.g. "PLATINUM CHECKCARD - 8443") are depository checking cards, NEVER credit cards!
  if (DEBIT_CHECKCARD_RE.test(s)) return { type: 'depository', subtype: 'checking' };
  if (/(mortgage|home\s+loan)/.test(s)) return { type: 'mortgage', subtype: 'mortgage' };
  if (/(auto\s+loan|student\s+loan|personal\s+loan|\bloan\b)/.test(s)) return { type: 'loan', subtype: 'loan' };
  if (
    /(credit\s+card|sapphire|freedom|amex|platinum|gold\s+card|venture|quicksilver|double\s+cash|custom\s+cash|active\s+cash|autograph|bankamericard|(?:customized|unlimited|travel|premium)\s+(?:cash\s+)?rewards|discover|visa|mastercard)/.test(
      s,
    )
  ) {
    return { type: 'credit', subtype: 'credit card' };
  }
  if (/(roth\s*401|401\s*\(?k\)?)/.test(s)) {
    return { type: 'investment', subtype: s.includes('roth') ? 'roth 401k' : '401k' };
  }
  if (/(403\s*\(?b\)?|457\s*\(?b\)?)/.test(s)) {
    return { type: 'investment', subtype: s.includes('403') ? '403b' : '457b' };
  }
  if (/\bhsa\b|health\s+savings/.test(s)) return { type: 'investment', subtype: 'hsa' };
  if (/\b529\b/.test(s)) return { type: 'investment', subtype: '529' };
  if (/\broth\b/.test(s)) return { type: 'investment', subtype: 'roth' };
  if (/\bira\b|rollover/.test(s)) return { type: 'investment', subtype: 'ira' };
  if (/(brokerage|individual\s+tod|investment|portfolio|stock\s+plan|rsu)/.test(s)) {
    return { type: 'investment', subtype: 'brokerage' };
  }
  if (/\bsavings\b|high\s+yield/.test(s)) return { type: 'depository', subtype: 'savings' };
  if (/money\s+market/.test(s)) return { type: 'depository', subtype: 'money market' };
  return { type: fallback, subtype: fallback === 'credit' ? 'credit card' : fallback === 'investment' ? 'brokerage' : 'checking' };
}

/**
 * Executes a 3-tier extraction cascade over a browser/Electron Vault session capture:
 *   Tier 1: Official structured exports (`.ofx`, `.qfx`, `.csv`, `.fdx`) captured in-session
 *   Tier 2: Internal SPA JSON responses (using recipe `networkTaps` + structure-only synthesized taps)
 *   Tier 3: Semantic accessibility/HTML table snapshots (using recipe `tables` + structure-only synthesized extractors)
 */
export function executeSessionCapture(capture: SessionCaptureBundle, recipe: InstitutionRecipe): SyncEnvelope {
  const accountsById = new Map<string, CanonicalAccount>();
  const transactionsById = new Map<string, CanonicalTransaction>();
  const securitiesById = new Map<string, CanonicalSecurity>();
  const holdingsByKey = new Map<string, CanonicalHolding>();
  const invTxnsById = new Map<string, CanonicalInvestmentTransaction>();
  const liabilitiesByAcctId = new Map<string, CanonicalLiability>();
  const statementChecks: SyncEnvelope['statementChecks'] = [];

  const mergeEnvelope = (env: SyncEnvelope) => {
    for (const a of env.accounts) accountsById.set(a.externalId, a);
    for (const t of env.transactions) transactionsById.set(t.externalId, t);
    for (const s of env.securities) securitiesById.set(s.externalId, s);
    for (const h of env.holdings) holdingsByKey.set(`${h.accountExternalId}|${h.securityExternalId}`, h);
    for (const it of env.investmentTransactions) invTxnsById.set(it.externalId, it);
    for (const l of env.liabilities) liabilitiesByAcctId.set(l.accountExternalId, l);
    statementChecks.push(...env.statementChecks);
  };

  // Tier 1: Structured export files captured inside the authenticated session
  for (const exp of capture.exports ?? []) {
    if (exp.format === 'ofx' || exp.format === 'qfx') {
      mergeEnvelope(parseOfx(exp.content, { provider: capture.provider, institutionName: recipe.name }));
    } else if (exp.format === 'fdx') {
      const json = JSON.parse(exp.content) as Record<string, unknown>;
      mergeEnvelope(parseFdxPayload(json, { provider: capture.provider, institutionName: recipe.name }));
    } else if (exp.format === 'csv') {
      mergeEnvelope(
        parseCsv(exp.content, {
          provider: capture.provider,
          institutionName: recipe.name,
          accountType: recipe.defaultAccountType,
        }),
      );
    }
  }

  // Seed discovered dashboard account balance cards (if Tier 1 didn't already supply accounts)
  for (const card of capture.accountCards ?? []) {
    const bal = parseCurrencyNumber(card.balance);
    if (bal === null) continue;
    const cleanName = normalizeText(card.name);
    if (isLikelyTransactionOrGhostAccount(cleanName, bal)) continue;
    const mask = card.mask ? extractMask(card.mask) : extractMaskFromLabel(cleanName);
    const inferred = inferAccountTypeFromLabel(cleanName, card.type ?? recipe.defaultAccountType);
    const extId = deterministicId('vault_acct', recipe.id, mask ?? cleanName.toLowerCase());
    if (!accountsById.has(extId)) {
      accountsById.set(extId, {
        externalId: extId,
        name: cleanName,
        officialName: cleanName,
        mask,
        type: inferred.type,
        subtype: inferred.subtype,
        currentBalance: bal,
        currency: 'USD',
      });
    }
  }

  const ensureDefaultAccount = (): CanonicalAccount => {
    const first = accountsById.values().next().value;
    if (first) return first;
    const inferred = inferAccountTypeFromLabel(capture.pageTitle ?? recipe.name, recipe.defaultAccountType);
    const fallback: CanonicalAccount = {
      externalId: deterministicId('vault_acct', recipe.id, 'primary'),
      name: `${recipe.name} Account`,
      officialName: capture.pageTitle ? normalizeText(capture.pageTitle) : `${recipe.name} Account`,
      mask: null,
      type: inferred.type,
      subtype: inferred.subtype,
      currentBalance: null,
      currency: 'USD',
    };
    accountsById.set(fallback.externalId, fallback);
    return fallback;
  };

  // Tier 2: Network JSON taps (explicit recipe taps + zero-PII structure-synthesized taps).
  // Collect all taps first and execute `accounts` taps before `transactions`/`holdings` so XHR arrival order never matters.
  const pendingNetworkTaps: { json: unknown; tap: NetworkTapSpec }[] = [];
  for (const net of capture.network ?? []) {
    if (!net.json || typeof net.json !== 'object') continue;
    // Check if it's natively FDX-shaped first
    const asRecord = net.json as Record<string, unknown>;
    if (
      Array.isArray(asRecord.accounts) &&
      asRecord.accounts.some((x) => x && typeof x === 'object' && ('depositAccount' in x || 'locAccount' in x || 'investmentAccount' in x))
    ) {
      mergeEnvelope(parseFdxPayload(asRecord, { provider: capture.provider, institutionName: recipe.name }));
      continue;
    }

    const matchingTaps: NetworkTapSpec[] = recipe.networkTaps.filter((t) => new RegExp(t.urlPattern, 'i').test(net.url));
    let tapsToRun: NetworkTapSpec[] = matchingTaps;
    if (tapsToRun.length === 0) {
      try {
        tapsToRun = synthesizeNetworkTapsFromStructure(net.url, net.json);
      } catch {
        // Skip non-financial or malformed telemetry JSON payloads safely
        continue;
      }
    }
    for (const tap of tapsToRun) {
      pendingNetworkTaps.push({ json: net.json, tap });
    }
  }

  pendingNetworkTaps.sort((a, b) => (a.tap.entity === 'accounts' ? -1 : 1) - (b.tap.entity === 'accounts' ? -1 : 1));

  for (const { json: netJson, tap } of pendingNetworkTaps) {
    {
      const extractedItems = readItemsAlongPath(netJson, tap.itemsPath);
      if (extractedItems.length === 0) continue;

      if (tap.entity === 'accounts') {
        for (const { item } of extractedItems) {
          const rawName = readDotPath(item, tap.fields.name ?? 'name');
          const rawBal = extractMoneyValue(readDotPath(item, tap.fields.currentBalance ?? 'balance'));
          if (!rawName || rawBal === null) continue;
          const nameStr = normalizeText(String(rawName));
          if (isLikelyTransactionOrGhostAccount(nameStr, rawBal)) continue;
          const rawMask = tap.fields.mask ? String(readDotPath(item, tap.fields.mask) ?? '') : '';
          const mask = extractMask(rawMask) ?? extractMaskFromLabel(nameStr);
          const rawId = tap.fields.externalId ? readDotPath(item, tap.fields.externalId) : null;
          const rawType = tap.fields.type ? String(readDotPath(item, tap.fields.type) ?? '') : '';
          const inferred = inferAccountTypeFromLabel(`${nameStr} ${rawType}`, tap.defaultAccountType ?? recipe.defaultAccountType);
          const avail = tap.fields.availableBalance
            ? extractMoneyValue(readDotPath(item, tap.fields.availableBalance))
            : null;
          const creditLimit = tap.fields.creditLimit
            ? extractMoneyValue(readDotPath(item, tap.fields.creditLimit))
            : null;
          const extId = rawId
            ? `tap_acct:${recipe.id}:${String(rawId)}`
            : deterministicId('vault_acct', recipe.id, mask ?? nameStr.toLowerCase());
          accountsById.set(extId, {
            externalId: extId,
            name: nameStr,
            officialName: nameStr,
            mask,
            type: inferred.type,
            subtype: inferred.subtype,
            currentBalance: rawBal,
            availableBalance: avail,
            creditLimit,
            currency: 'USD',
          });

          if (inferred.type === 'credit' || inferred.type === 'loan' || inferred.type === 'mortgage') {
            const apr = tap.fields.interestRatePct
              ? extractMoneyValue(readDotPath(item, tap.fields.interestRatePct))
              : null;
            const minPay = tap.fields.minimumPayment
              ? extractMoneyValue(readDotPath(item, tap.fields.minimumPayment))
              : null;
            const due = tap.fields.nextPaymentDueDate
              ? normalizeDateString(String(readDotPath(item, tap.fields.nextPaymentDueDate) ?? ''))
              : null;
            if (apr !== null || minPay !== null || due !== null) {
              liabilitiesByAcctId.set(extId, {
                accountExternalId: extId,
                kind: inferred.type === 'mortgage' ? 'mortgage' : inferred.subtype.includes('student') ? 'student' : 'credit',
                interestRatePct: apr,
                minimumPayment: minPay,
                nextPaymentDueDate: due,
              });
            }
          }
        }
      } else if (tap.entity === 'transactions') {
        const occ = new Map<string, number>();
        for (const { item, parent } of extractedItems) {
          const dt = normalizeDateString(String(readDotPath(item, tap.fields.date ?? 'date') ?? ''));
          const rawAmt = extractMoneyValue(readDotPath(item, tap.fields.amount ?? 'amount'));
          const rawDesc = readDotPath(item, tap.fields.name ?? 'description');
          if (!dt || rawAmt === null || !rawDesc) continue;

          const signed = tap.amountPolarity === 'positive_outflow' ? rawAmt : -rawAmt;
          const amount = Math.round(signed * 100) / 100;
          const desc = normalizeText(String(rawDesc));
          const parentHint = extractParentAccountHint(parent);
          const rawAcctId = (tap.fields.accountExternalId ? readDotPath(item, tap.fields.accountExternalId) : null) ?? parentHint.rawId;
          const acctExtId = rawAcctId
            ? `tap_acct:${recipe.id}:${String(rawAcctId)}`
            : ensureDefaultAccount().externalId;
          if (!accountsById.has(acctExtId)) {
            const acctLabel = parentHint.name ?? `${recipe.name} Account`;
            const inferred = inferAccountTypeFromLabel(acctLabel, tap.defaultAccountType ?? recipe.defaultAccountType);
            accountsById.set(acctExtId, {
              externalId: acctExtId,
              name: acctLabel,
              officialName: acctLabel,
              mask: parentHint.mask,
              type: inferred.type,
              subtype: inferred.subtype,
              currentBalance: null,
              currency: 'USD',
            });
          }

          const rawTxId = tap.fields.externalId ? readDotPath(item, tap.fields.externalId) : null;
          const dayKey = `${acctExtId}|${dt}|${amount.toFixed(2)}|${desc.toLowerCase()}`;
          const seq = (occ.get(dayKey) ?? 0) + 1;
          occ.set(dayKey, seq);
          const extId = rawTxId
            ? `tap_txn:${recipe.id}:${String(rawTxId)}`
            : deterministicId('tap_txn', acctExtId, dt, amount.toFixed(2), desc.toLowerCase(), seq);

          const rawPending = tap.fields.pending ? readDotPath(item, tap.fields.pending) : false;
          const pending =
            rawPending === true || (typeof rawPending === 'string' && /pending|auth/i.test(rawPending));
          const classified = classifyTransaction(desc, amount);

          transactionsById.set(extId, {
            externalId: extId,
            accountExternalId: acctExtId,
            amount,
            currency: 'USD',
            date: dt,
            name: desc,
            merchantName: classified.merchantName,
            categoryPrimary: classified.categoryPrimary,
            categoryDetailed: classified.categoryDetailed,
            pending,
            fitid: rawTxId ? String(rawTxId) : null,
            rawConfidence: 'exact',
          });
        }
      } else if (tap.entity === 'holdings') {
        const fallbackAcct = ensureDefaultAccount();
        fallbackAcct.type = 'investment';
        fallbackAcct.subtype = fallbackAcct.subtype === 'checking' ? 'brokerage' : fallbackAcct.subtype;
        for (const { item, parent } of extractedItems) {
          const symRawField = tap.fields.symbol ? String(readDotPath(item, tap.fields.symbol) ?? '').trim() : '';
          const cusipRaw = tap.fields.cusip ? String(readDotPath(item, tap.fields.cusip) ?? '').trim() : '';
          const secNameField = tap.fields.name
            ? normalizeText(String(readDotPath(item, tap.fields.name) ?? symRawField))
            : symRawField;
          const { symbol: symRaw, name: secName } = splitTickerAndName(symRawField, secNameField);
          if (!symRaw && !secName && !cusipRaw) continue;

          const qty = tap.fields.quantity ? extractMoneyValue(readDotPath(item, tap.fields.quantity)) : null;
          const val = tap.fields.value ? extractMoneyValue(readDotPath(item, tap.fields.value)) : null;
          const price = tap.fields.price ? extractMoneyValue(readDotPath(item, tap.fields.price)) : null;
          if (qty === null && val === null) continue;

          const resolvedMeta = resolveSecurityMetadata({
            tickerSymbol: symRaw || null,
            cusip: cusipRaw || null,
            name: secName || symRaw,
          });
          const isCash = resolvedMeta.type === 'cash' && (qty === null || price === null || price === 1);
          const effectiveQty = qty ?? (isCash && val !== null ? val : 0);
          const effectiveVal = val ?? (qty !== null && price !== null ? Math.round(qty * price * 100) / 100 : null);

          let basis = tap.fields.costBasis ? extractMoneyValue(readDotPath(item, tap.fields.costBasis)) : null;
          if (basis === null && tap.fields.averageCost && effectiveQty > 0) {
            const avgCost = extractMoneyValue(readDotPath(item, tap.fields.averageCost));
            if (avgCost !== null) basis = Math.round(effectiveQty * avgCost * 100) / 100;
          }
          if (basis === null && tap.fields.unrealizedGainLoss && effectiveVal !== null) {
            const gainLoss = extractMoneyValue(readDotPath(item, tap.fields.unrealizedGainLoss));
            if (gainLoss !== null) basis = Math.round((effectiveVal - gainLoss) * 100) / 100;
          }
          if (basis === null && isCash && effectiveVal !== null) {
            basis = effectiveVal;
          }

          const vestedQuantity = tap.fields.vestedQuantity
            ? extractMoneyValue(readDotPath(item, tap.fields.vestedQuantity))
            : null;
          const vestedValue = tap.fields.vestedValue
            ? extractMoneyValue(readDotPath(item, tap.fields.vestedValue))
            : vestedQuantity !== null && price !== null
              ? Math.round(vestedQuantity * price * 100) / 100
              : null;

          const parentHint = extractParentAccountHint(parent);
          const rawAcctId = (tap.fields.accountExternalId ? readDotPath(item, tap.fields.accountExternalId) : null) ?? parentHint.rawId;
          const acctExtId = rawAcctId ? `tap_acct:${recipe.id}:${String(rawAcctId)}` : fallbackAcct.externalId;
          if (!accountsById.has(acctExtId)) {
            const acctLabel = parentHint.name ?? `${recipe.name} Investment`;
            const inferred = inferAccountTypeFromLabel(acctLabel, 'investment');
            accountsById.set(acctExtId, {
              externalId: acctExtId,
              name: acctLabel,
              officialName: acctLabel,
              mask: parentHint.mask,
              type: 'investment',
              subtype: inferred.type === 'investment' ? inferred.subtype : 'brokerage',
              currentBalance: null,
              currency: 'USD',
            });
          } else {
            const existing = accountsById.get(acctExtId)!;
            existing.type = 'investment';
            if (existing.subtype === 'checking') existing.subtype = 'brokerage';
          }

          const secKey = (resolvedMeta.tickerSymbol || cusipRaw || symRaw || deterministicId('sec', secName)).toUpperCase();
          const secId = `sec:${secKey}`;
          securitiesById.set(secId, {
            externalId: secId,
            tickerSymbol: resolvedMeta.tickerSymbol,
            cusip: cusipRaw || null,
            name: secName || resolvedMeta.tickerSymbol || symRaw,
            type: resolvedMeta.type,
            closePrice: price ?? (isCash ? 1 : null),
          });
          holdingsByKey.set(`${acctExtId}|${secId}`, {
            accountExternalId: acctExtId,
            securityExternalId: secId,
            quantity: effectiveQty,
            institutionPrice: price ?? (isCash ? 1 : null),
            institutionValue: effectiveVal,
            costBasis: basis,
            vestedQuantity,
            vestedValue,
          });
        }
      } else if (tap.entity === 'investment_transactions') {
        const fallbackAcct = ensureDefaultAccount();
        fallbackAcct.type = 'investment';
        fallbackAcct.subtype = fallbackAcct.subtype === 'checking' ? 'brokerage' : fallbackAcct.subtype;
        const occ = new Map<string, number>();

        for (const { item, parent } of extractedItems) {
          const dt = normalizeDateString(String(readDotPath(item, tap.fields.date ?? 'date') ?? ''));
          if (!dt) continue;
          const symRawField = tap.fields.symbol ? String(readDotPath(item, tap.fields.symbol) ?? '').trim() : '';
          const actionRaw = tap.fields.action ? String(readDotPath(item, tap.fields.action) ?? '').trim() : '';
          const descRawField = tap.fields.name ? normalizeText(String(readDotPath(item, tap.fields.name) ?? '')) : '';
          const { symbol: symRaw, name: descRaw } = splitTickerAndName(symRawField, descRawField);
          const rawQty = tap.fields.quantity ? extractMoneyValue(readDotPath(item, tap.fields.quantity)) : null;
          const rawPrice = tap.fields.price ? extractMoneyValue(readDotPath(item, tap.fields.price)) : null;
          const rawAmt = tap.fields.amount ? extractMoneyValue(readDotPath(item, tap.fields.amount)) : null;
          const rawFees = tap.fields.fees ? extractMoneyValue(readDotPath(item, tap.fields.fees)) : null;
          if (rawQty === null && rawAmt === null) continue;

          const parentHint = extractParentAccountHint(parent);
          const rawAcctId = (tap.fields.accountExternalId ? readDotPath(item, tap.fields.accountExternalId) : null) ?? parentHint.rawId;
          const acctExtId = rawAcctId ? `tap_acct:${recipe.id}:${String(rawAcctId)}` : fallbackAcct.externalId;
          if (!accountsById.has(acctExtId)) {
            const acctLabel = parentHint.name ?? `${recipe.name} Investment`;
            const inferred = inferAccountTypeFromLabel(acctLabel, 'investment');
            accountsById.set(acctExtId, {
              externalId: acctExtId,
              name: acctLabel,
              officialName: acctLabel,
              mask: parentHint.mask,
              type: 'investment',
              subtype: inferred.type === 'investment' ? inferred.subtype : 'brokerage',
              currentBalance: null,
              currency: 'USD',
            });
          }

          let secId: string | null = null;
          if (symRaw || (rawQty !== null && descRaw)) {
            const resolvedMeta = resolveSecurityMetadata({ tickerSymbol: symRaw || null, name: descRaw || symRaw });
            const secKey = (resolvedMeta.tickerSymbol || symRaw || deterministicId('sec', descRaw)).toUpperCase();
            secId = `sec:${secKey}`;
            if (!securitiesById.has(secId)) {
              securitiesById.set(secId, {
                externalId: secId,
                tickerSymbol: resolvedMeta.tickerSymbol,
                name: descRaw || resolvedMeta.tickerSymbol || symRaw,
                type: resolvedMeta.type,
                closePrice: rawPrice,
                closePriceAsOf: dt,
              });
            }
          }

          const classified = classifyInvestmentAction(actionRaw, descRaw);
          const normalized = normalizeInvestmentSigns(classified, rawQty, rawPrice, rawAmt);
          const fullLabel = normalizeText([actionRaw, symRaw, descRaw].filter(Boolean).join(' ')) || 'Investment Activity';

          const rawTxId = tap.fields.externalId ? readDotPath(item, tap.fields.externalId) : null;
          const dayKey = `${acctExtId}|${dt}|${classified.subtype}|${secId ?? ''}|${normalized.amount.toFixed(2)}|${normalized.quantity ?? 0}`;
          const seq = (occ.get(dayKey) ?? 0) + 1;
          occ.set(dayKey, seq);
          const extId = rawTxId
            ? `tap_invtxn:${recipe.id}:${String(rawTxId)}`
            : deterministicId('tap_invtxn', dayKey, seq);

          invTxnsById.set(extId, {
            externalId: extId,
            accountExternalId: acctExtId,
            securityExternalId: secId,
            date: dt,
            name: fullLabel,
            type: classified.type,
            subtype: classified.subtype,
            quantity: normalized.quantity,
            price: normalized.price,
            amount: normalized.amount,
            fees: rawFees !== null && Math.abs(rawFees) > 0 ? Math.abs(rawFees) : null,
          });
        }
      }
    }
  }

  const resolveAccountForTable = (table: CapturedTableSnapshot): CanonicalAccount => {
    const maskHint =
      (table.accountMaskHint ? extractMask(table.accountMaskHint) : null) ??
      (table.accountNameHint ? extractMaskFromLabel(table.accountNameHint) : null);

    if (maskHint) {
      for (const existing of accountsById.values()) {
        if (existing.mask === maskHint) return existing;
      }
      const cleanName = table.accountNameHint ? normalizeText(table.accountNameHint) : `${recipe.name} ••${maskHint}`;
      const inferred = inferAccountTypeFromLabel(cleanName, recipe.defaultAccountType);
      const created: CanonicalAccount = {
        externalId: deterministicId('vault_acct', recipe.id, maskHint),
        name: cleanName,
        officialName: cleanName,
        mask: maskHint,
        type: inferred.type,
        subtype: inferred.subtype,
        currentBalance: null,
        currency: 'USD',
      };
      accountsById.set(created.externalId, created);
      return created;
    }

    if (table.accountNameHint) {
      const needle = normalizeText(table.accountNameHint).toLowerCase();
      for (const existing of accountsById.values()) {
        const hay = existing.name.toLowerCase();
        if (hay === needle || (needle.length >= 5 && (hay.includes(needle) || needle.includes(hay)))) {
          return existing;
        }
      }
    }

    return ensureDefaultAccount();
  };

  // Tier 3: Accessibility / HTML Table Extraction (runs per account whenever Tier 1 & Tier 2 did not already
  // populate transactions/holdings for that account—supporting both Pending + Posted split tables and multi-account sessions)
  if ((capture.tables?.length ?? 0) > 0) {
    const tier12AccountsWithTxns = new Set([...transactionsById.values()].map((t) => t.accountExternalId));
    const tier12AccountsWithHoldings = new Set([...holdingsByKey.values()].map((h) => h.accountExternalId));
    const tier12AccountsWithInvTxns = new Set([...invTxnsById.values()].map((it) => it.accountExternalId));

    for (const table of capture.tables ?? []) {
      if (table.headers.length < 2 || table.rows.length === 0) continue;
      const spec: TableExtractorSpec | null =
        findMatchingTableSpec(table, recipe.tables) ?? synthesizeTableExtractorFromStructure(table);
      if (!spec) continue;

      const acct = resolveAccountForTable(table);
      if (spec.entity === 'transactions' && tier12AccountsWithTxns.has(acct.externalId)) continue;
      if (spec.entity === 'holdings' && tier12AccountsWithHoldings.has(acct.externalId)) continue;
      if (spec.entity === 'investment_transactions' && tier12AccountsWithInvTxns.has(acct.externalId)) continue;

      if (spec.entity === 'holdings' || spec.entity === 'investment_transactions') {
        acct.type = 'investment';
        if (acct.subtype === 'checking') acct.subtype = 'brokerage';
      }

      // Delegate through our universal CSV engine by serializing the sanitized table headers & rows!
      const csvLines = [table.headers, ...table.rows].map((row) =>
        row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','),
      );
      const parsed = parseCsv(csvLines.join('\n'), {
        provider: capture.provider,
        institutionName: recipe.name,
        accountExternalId: acct.externalId,
        accountName: acct.name,
        accountMask: acct.mask,
        accountType: spec.defaultAccountType ?? acct.type,
        accountSubtype: acct.subtype,
        currentBalance: acct.currentBalance,
        polarity: spec.amountPolarity,
      });
      mergeEnvelope(parsed);
    }
  }

  // Merge any captured DOM liability detail cards (APR %, credit limit, minimum payment, due date)
  for (const card of capture.liabilityCards ?? []) {
    const acct = resolveAccountForTable({
      headers: [],
      rows: [],
      accountMaskHint: card.accountMaskHint,
      accountNameHint: card.accountNameHint,
    });
    const limit = card.creditLimit !== undefined ? parseCurrencyNumber(card.creditLimit) : null;
    if (limit !== null && acct.creditLimit == null) acct.creditLimit = limit;
    const apr = card.interestRatePct !== undefined ? parseCurrencyNumber(String(card.interestRatePct ?? '').replace(/%/g, '')) : null;
    const minPay = card.minimumPayment !== undefined ? parseCurrencyNumber(card.minimumPayment) : null;
    const due = card.nextPaymentDueDate ? normalizeDateString(card.nextPaymentDueDate) : null;
    const origPrincipal = card.originationPrincipal !== undefined ? parseCurrencyNumber(card.originationPrincipal) : null;
    const escrow = card.escrowBalance !== undefined ? parseCurrencyNumber(card.escrowBalance) : null;
    if (apr !== null || minPay !== null || due !== null || origPrincipal !== null || escrow !== null) {
      liabilitiesByAcctId.set(acct.externalId, {
        accountExternalId: acct.externalId,
        kind: acct.type === 'mortgage' ? 'mortgage' : acct.subtype?.includes('student') ? 'student' : 'credit',
        interestRatePct: apr,
        minimumPayment: minPay,
        nextPaymentDueDate: due,
        originationPrincipal: origPrincipal,
        escrowBalance: escrow,
      });
    }
  }

  const primaryFallbackId = deterministicId('vault_acct', recipe.id, 'primary');
  const primaryFallback = accountsById.get(primaryFallbackId);
  const realAccounts = [...accountsById.values()].filter((a) => a.externalId !== primaryFallbackId);
  if (primaryFallback && primaryFallback.currentBalance === null && realAccounts.length === 1) {
    const soleReal = realAccounts[0]!;
    accountsById.delete(primaryFallbackId);
    for (const t of transactionsById.values()) {
      if (t.accountExternalId === primaryFallbackId) t.accountExternalId = soleReal.externalId;
    }
    for (const it of invTxnsById.values()) {
      if (it.accountExternalId === primaryFallbackId) it.accountExternalId = soleReal.externalId;
    }
    for (const [key, h] of [...holdingsByKey.entries()]) {
      if (h.accountExternalId === primaryFallbackId) {
        holdingsByKey.delete(key);
        h.accountExternalId = soleReal.externalId;
        const targetKey = `${soleReal.externalId}|${h.securityExternalId}`;
        if (!holdingsByKey.has(targetKey)) holdingsByKey.set(targetKey, h);
      }
    }
    const primaryLiab = liabilitiesByAcctId.get(primaryFallbackId);
    if (primaryLiab && !liabilitiesByAcctId.has(soleReal.externalId)) {
      liabilitiesByAcctId.delete(primaryFallbackId);
      primaryLiab.accountExternalId = soleReal.externalId;
      liabilitiesByAcctId.set(soleReal.externalId, primaryLiab);
    }
  }

  const finalHoldings = [...holdingsByKey.values()];
  const finalInvTxns = [...invTxnsById.values()];
  backfillMissingCostBasisFromTrades(finalHoldings, finalInvTxns);

  // Ensure investment accounts without an explicit top-level balance sum their holdings accurately
  const holdingsSumByAcct = new Map<string, number>();
  for (const h of finalHoldings) {
    if (h.institutionValue !== null && h.institutionValue !== undefined) {
      holdingsSumByAcct.set(
        h.accountExternalId,
        Math.round(((holdingsSumByAcct.get(h.accountExternalId) ?? 0) + h.institutionValue) * 100) / 100,
      );
    }
  }
  for (const [acctId, sumVal] of holdingsSumByAcct) {
    const acct = accountsById.get(acctId);
    if (acct && (acct.currentBalance === null || acct.currentBalance === undefined)) {
      acct.currentBalance = sumVal;
    }
  }

  return {
    provider: capture.provider,
    institution: {
      externalId: `recipe:${recipe.id}`,
      name: recipe.name,
      domain: recipe.domains[0],
    },
    accounts: [...accountsById.values()],
    transactions: [...transactionsById.values()],
    securities: [...securitiesById.values()],
    holdings: finalHoldings,
    investmentTransactions: finalInvTxns,
    liabilities: [...liabilitiesByAcctId.values()],
    statementChecks,
  };
}

function findMatchingTableSpec(table: CapturedTableSnapshot, specs: TableExtractorSpec[]): TableExtractorSpec | null {
  for (const spec of specs) {
    const allRequiredMatch = Object.values(spec.columns).every((pattern) => {
      const re = new RegExp(pattern, 'i');
      return table.headers.some((h) => re.test(h));
    });
    if (allRequiredMatch) return spec;
  }
  return null;
}
