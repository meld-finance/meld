import { classifyTransaction } from '../categorize/merchant';
import {
  classifyInvestmentAction,
  normalizeInvestmentSigns,
  resolveSecurityMetadata,
} from '../categorize/securities';
import { deterministicId, extractMask, normalizeText } from '../hash';
import type {
  CanonicalAccount,
  CanonicalAccountType,
  CanonicalHolding,
  CanonicalInvestmentTransaction,
  CanonicalSecurity,
  CanonicalTransaction,
  ConnectorKind,
  SyncEnvelope,
} from '../types';

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

export function normalizeDateString(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/^["']|["']$/g, '');
  // YYYY-MM-DD or YYYY/MM/DD or ISO-8601 YYYY-MM-DDTHH:mm:ssZ
  let m = s.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/);
  if (m) {
    const mm = Number(m[2]);
    const dd = Number(m[3]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
    }
  }

  // MM/DD/YYYY or MM-DD-YYYY or MM/DD/YY
  m = s.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/);
  if (m) {
    const mm = Number(m[1]);
    const dd = Number(m[2]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const yr = m[3]!.length === 2 ? (Number(m[3]) >= 70 ? `19${m[3]}` : `20${m[3]}`) : m[3]!;
      return `${yr}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}`;
    }
  }

  // DD-MMM-YYYY or MMM DD, YYYY
  m = s.match(/\b(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{2,4})\b/);
  if (m) {
    const mon = MONTHS[m[2]!.toLowerCase()];
    const dd = Number(m[1]);
    if (mon && dd >= 1 && dd <= 31) {
      const yr = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
      return `${yr}-${mon}-${m[1]!.padStart(2, '0')}`;
    }
  }
  m = s.match(/\b([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (m) {
    const mon = MONTHS[m[1]!.toLowerCase()];
    const dd = Number(m[2]);
    if (mon && dd >= 1 && dd <= 31) return `${m[3]}-${mon}-${m[2]!.padStart(2, '0')}`;
  }
  return null;
}

function parseCleanCurrencyScalar(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '--' || trimmed === 'N/A') return null;
  const parenNeg = /^\(.*\)$/.test(trimmed) || /^[+-]\s*\(.*\)$/.test(trimmed);
  const trailingCr = /\bCR$/i.test(trimmed);
  const trailingDr = /\bDR$/i.test(trimmed);
  const cleaned = trimmed.replace(/[()$€£,\s]|CR$|DR$/gi, '');
  if (!cleaned) return null;
  let n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  if (parenNeg) n = -Math.abs(n);
  if (trailingCr && n > 0) n = -n;
  if (trailingDr && n < 0) n = Math.abs(n);
  return n;
}

export function parseCurrencyNumber(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (!raw) return null;
  const direct = parseCleanCurrencyScalar(raw);
  if (direct !== null) return direct;

  // Fallback for bank HTML table cells that embed screen-reader labels around currency amounts
  // (e.g. "Amount -$42.10 View details" or "($84.50) Pending").
  const embedded = raw.match(
    /([+-]?\s*\(\s*[$€£]?\s*\d[\d,]*\.\d{2}\s*\)|[+-]?\s*[$€£]?\s*\d[\d,]*\.\d{2})(?:\s*(CR|DR))?(?!\d)/i,
  );
  if (!embedded) return null;
  const token = embedded[2] ? `${embedded[1]} ${embedded[2]}` : embedded[1]!;
  return parseCleanCurrencyScalar(token);
}

function detectDelimiter(lines: string[]): string {
  const candidates = [',', '\t', ';'];
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = lines.slice(0, 15).map((l) => splitCsvLine(l, delim).length).filter((c) => c > 1);
    if (counts.length === 0) continue;
    const score = counts.reduce((a, b) => a + b, 0);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

export function splitCsvLine(line: string, delimiter = ','): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

export type ParseCsvOptions = {
  provider?: ConnectorKind;
  institutionName?: string;
  accountName?: string;
  accountExternalId?: string;
  accountMask?: string | null;
  accountType?: CanonicalAccountType;
  accountSubtype?: string | null;
  currentBalance?: number | null;
  /**
   * Optional explicit polarity for single-column amounts:
   * - 'negative_outflow': bank convention (-42.10 = purchase, +2500 = paycheck)
   * - 'positive_outflow': Amex/Apple Card convention (+42.10 = purchase, -500 = payment)
   * - 'auto' (default): inferred from Transaction Type column or payment/payroll keywords
   */
  polarity?: 'auto' | 'negative_outflow' | 'positive_outflow';
};

/**
 * Universal CSV parser for both bank/card transaction exports (Chase, Amex, BofA, Capital One,
 * Citi, Wells Fargo, Apple Card, credit unions) and brokerage position exports (Fidelity, Schwab,
 * Vanguard). Skips preamble lines automatically.
 */
export function parseCsv(raw: string, options: ParseCsvOptions = {}): SyncEnvelope {
  const provider = options.provider ?? 'statement';
  const lines = raw
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return {
      provider,
      accounts: [],
      transactions: [],
      securities: [],
      holdings: [],
      investmentTransactions: [],
      liabilities: [],
      statementChecks: [],
    };
  }

  const delimiter = detectDelimiter(lines);
  const rows = lines.map((l) => splitCsvLine(l, delimiter));

  // Locate header row (handles BofA / Fidelity / Schwab / Vanguard / 401k multi-line summary preambles)
  let headerIdx = -1;
  let isHoldingsCsv = false;
  let isInvestmentActivityCsv = false;
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const cols = rows[i]!.map((c) => c.toLowerCase().replace(/[^a-z0-9\s/]/g, '').trim());
    const hasDate = cols.some((c) => /\bdate\b/.test(c));
    const hasSymbol = cols.some((c) => /(?:^symbol\b|\bticker\b|^cusip\b|^instrument\b|symbol\s*\/\s*name)/.test(c));
    const hasFundName = cols.some((c) => /(?:^investment(?:\s+name)?$|^fund(?:\s+name)?$|^security(?:\s+name)?$|^holding$)/.test(c));
    const hasQty = cols.some((c) => /\b(quantity|shares|units)\b/.test(c));
    const hasVal = cols.some((c) => /(current\s+value|market\s+value|total\s+value|ending\s+value|current\s+balance|total\s+balance|\bvalue\b|\bbalance\b)/.test(c));
    const hasPrice = cols.some((c) => /\b(price|share\s+price|unit\s+price|last\s+price|nav)\b/.test(c));
    const hasInvAction = cols.some((c) => /^(action|trans\s*code|activity\s*type|transaction\s*type|trade\s*type)$/.test(c));
    const hasDesc = cols.some((c) => /(description|merchant|payee|name|memo|narrative|details|activity)/.test(c));
    const hasAmt = cols.some((c) => /(amount|debit|credit|withdrawal|deposit|charge|payment|value|principal|proceeds|net)/.test(c));

    // 1. Brokerage & 401(k) trade/dividend/activity history (has Date + Symbol/Shares + Action/Price/Amount)
    if (hasDate && (hasSymbol || hasQty) && (hasInvAction || hasPrice || hasAmt) && cols.length >= 4) {
      headerIdx = i;
      isInvestmentActivityCsv = true;
      break;
    }
    // 2. Brokerage & 401(k) positions / holdings (Symbol or Fund Name + Quantity/Value, without transaction Date)
    if (!hasDate && ((hasSymbol && (hasQty || hasVal)) || (hasFundName && hasQty && hasVal))) {
      headerIdx = i;
      isHoldingsCsv = true;
      break;
    }
    // 3. Bank & credit card transactions
    if (hasDate && (hasDesc || hasAmt) && cols.length >= 3) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error('Could not locate a transaction or holdings header row in CSV.');
  }

  const headers = rows[headerIdx]!.map((h) => h.toLowerCase().trim());
  const dataRows = rows.slice(headerIdx + 1);

  if (isInvestmentActivityCsv) {
    return parseInvestmentActivityCsvRows(headers, dataRows, options, provider);
  }
  if (isHoldingsCsv) {
    return parseHoldingsCsvRows(headers, dataRows, options, provider);
  }

  const findCol = (re: RegExp) => headers.findIndex((h) => re.test(h));
  const postDateCol = findCol(/^(post(?:ed|ing)?\s*date|clearing\s*date)$/);
  const txDateCol = findCol(/^(transaction\s*date|trans\.?\s*date|date)$/);
  const dateCol = txDateCol >= 0 ? txDateCol : postDateCol >= 0 ? postDateCol : findCol(/date/);
  const descCol = findCol(/^(description|payee|merchant(?:\s*name)?|name|narrative)$/);
  const fallbackDescCol = descCol >= 0 ? descCol : findCol(/(description|merchant|memo|details)/);
  const merchantCol = findCol(/^merchant(?:\s*name)?$/);
  const categoryCol = findCol(/^(category|type\s*category)$/);
  const typeCol = findCol(/^(type|transaction\s*type|debit\/credit|dr\/cr)$/);
  const amountCol = findCol(/^(amount|amount\s*\(?usd\)?|transaction\s*amount|\$\s*amount)$/);
  const debitCol = findCol(/^(debit|withdrawal|withdrawals|charge|charges|outflow)$/);
  const creditCol = findCol(/^(credit|deposit|deposits|payment|payments|inflow)$/);
  const balanceCol = findCol(/^(balance|running\s*bal(?:ance)?\.?|ending\s*balance\.?)$/);
  const accountCol = findCol(/^(account(?:\s*name|\s*number)?|card\s*(?:no|number))$/);

  const defaultAcctType: CanonicalAccountType = options.accountType ?? 'depository';
  const defaultAcctExtId =
    options.accountExternalId ??
    deterministicId('csv_acct', options.institutionName ?? 'local', options.accountName ?? 'Imported Account', options.accountMask);

  // Detect single-column polarity when set to 'auto'
  let negateSingleAmount = true; // default bank CSV: -42.10 = outflow -> negate to +42.10
  if (options.polarity === 'positive_outflow') {
    negateSingleAmount = false;
  } else if (options.polarity === 'negative_outflow') {
    negateSingleAmount = true;
  } else if (amountCol >= 0 && debitCol < 0) {
    // Score rows for positive-outflow indicators (Amex, Apple Card, Capital One single-col, Discover)
    let posOutflowSignals = 0;
    let negOutflowSignals = 0;
    for (const r of dataRows.slice(0, 100)) {
      const amt = parseCurrencyNumber(r[amountCol]);
      if (amt === null || amt === 0) continue;
      const desc = `${r[fallbackDescCol] ?? ''} ${typeCol >= 0 ? (r[typeCol] ?? '') : ''}`.toLowerCase();
      const txType = typeCol >= 0 ? (r[typeCol] ?? '').toLowerCase() : '';

      if (/\b(debit|purchase|sale|charge)\b/.test(txType)) {
        if (amt > 0) posOutflowSignals += 3;
        else negOutflowSignals += 3;
      } else if (/\b(credit|payment|deposit|refund)\b/.test(txType)) {
        if (amt < 0) posOutflowSignals += 3;
        else negOutflowSignals += 3;
      } else if (/\b(payroll|direct\s+dep|thank\s+you|autopay\s+payment)\b/.test(desc)) {
        if (amt < 0) posOutflowSignals += 2;
        else negOutflowSignals += 2;
      } else if (defaultAcctType === 'credit' && amt > 0) {
        posOutflowSignals += 0.5;
      } else if (amt < 0) {
        negOutflowSignals += 0.5;
      }
    }
    negateSingleAmount = negOutflowSignals >= posOutflowSignals;
  }

  const accountsById = new Map<string, CanonicalAccount>();
  const latestBalanceByAcct = new Map<string, { date: string; balance: number }>();
  const occurrenceCounts = new Map<string, number>();
  const transactions: CanonicalTransaction[] = [];

  const todayIso = new Date().toISOString().slice(0, 10);

  for (const r of dataRows) {
    if (r.length < 2) continue;
    const rawPrimaryDateCell = String(r[postDateCol >= 0 ? postDateCol : dateCol] ?? '');
    const primaryDate = normalizeDateString(rawPrimaryDateCell);
    const authDate = txDateCol >= 0 && postDateCol >= 0 ? normalizeDateString(r[txDateCol]) : null;
    const isPendingDateCell = !primaryDate && !authDate && /\bpending\b/i.test(rawPrimaryDateCell);
    const effectiveDate = primaryDate ?? authDate ?? (isPendingDateCell ? todayIso : null);
    if (!effectiveDate) continue;

    const rawDesc = normalizeText(r[fallbackDescCol] ?? r[merchantCol] ?? 'Transaction');
    if (!rawDesc) continue;

    let amount: number | null = null;
    if (debitCol >= 0 || creditCol >= 0) {
      const debit = debitCol >= 0 ? parseCurrencyNumber(r[debitCol]) : null;
      const credit = creditCol >= 0 ? parseCurrencyNumber(r[creditCol]) : null;
      if (debit !== null && Math.abs(debit) > 0) amount = Math.abs(debit);
      else if (credit !== null && Math.abs(credit) > 0) amount = -Math.abs(credit);
      else if (debit === 0 || credit === 0) amount = 0;
    }
    if (amount === null && amountCol >= 0) {
      const rawAmt = parseCurrencyNumber(r[amountCol]);
      if (rawAmt !== null) {
        const txType = typeCol >= 0 ? (r[typeCol] ?? '').toLowerCase() : '';
        if (/^(credit|deposit|refund)$/i.test(txType.trim())) {
          amount = -Math.abs(rawAmt);
        } else if (/^(debit|purchase|sale|withdrawal|fee)$/i.test(txType.trim())) {
          amount = Math.abs(rawAmt);
        } else {
          amount = negateSingleAmount ? -rawAmt : rawAmt;
        }
      }
    }
    if (amount === null) continue;
    amount = Math.round(amount * 100) / 100;
    if (Object.is(amount, -0)) amount = 0;

    const acctCell = accountCol >= 0 && r[accountCol] ? normalizeText(r[accountCol]!) : null;
    const acctExtId = acctCell
      ? deterministicId('csv_acct', options.institutionName ?? 'local', acctCell)
      : defaultAcctExtId;
    const mask = acctCell ? (extractMask(acctCell) ?? options.accountMask ?? null) : (options.accountMask ?? null);

    if (!accountsById.has(acctExtId)) {
      accountsById.set(acctExtId, {
        externalId: acctExtId,
        name: acctCell ?? options.accountName ?? 'Imported Account',
        officialName: acctCell ?? options.accountName ?? null,
        mask,
        type: defaultAcctType,
        subtype: options.accountSubtype ?? (defaultAcctType === 'credit' ? 'credit card' : 'checking'),
        currentBalance: options.currentBalance ?? null,
        currency: 'USD',
      });
    }

    if (balanceCol >= 0) {
      const runningBal = parseCurrencyNumber(r[balanceCol]);
      if (runningBal !== null) {
        const prev = latestBalanceByAcct.get(acctExtId);
        if (!prev || effectiveDate >= prev.date) {
          latestBalanceByAcct.set(acctExtId, { date: effectiveDate, balance: runningBal });
        }
      }
    }

    const explicitMerchant = merchantCol >= 0 && r[merchantCol] ? normalizeText(r[merchantCol]!) : null;
    const classified = classifyTransaction(rawDesc, amount, explicitMerchant);
    const csvCategory = categoryCol >= 0 && r[categoryCol] ? normalizeText(r[categoryCol]!) : null;
    const mappedCsvCategory = !classified.categoryPrimary && csvCategory ? mapBankCsvCategory(csvCategory, amount) : null;

    // Occurrence index prevents collisions when two identical coffees happen on the same day,
    // while keeping re-imports of the same CSV 100% idempotent.
    const dayKey = `${acctExtId}|${effectiveDate}|${amount.toFixed(2)}|${rawDesc.toLowerCase()}`;
    const seq = (occurrenceCounts.get(dayKey) ?? 0) + 1;
    occurrenceCounts.set(dayKey, seq);

    transactions.push({
      externalId: deterministicId('csv_txn', acctExtId, effectiveDate, amount.toFixed(2), rawDesc.toLowerCase(), seq),
      accountExternalId: acctExtId,
      amount,
      currency: 'USD',
      date: effectiveDate,
      authorizedDate: authDate,
      name: rawDesc,
      merchantName: classified.merchantName,
      categoryPrimary: classified.categoryPrimary ?? mappedCsvCategory?.primary ?? null,
      categoryDetailed: classified.categoryDetailed ?? mappedCsvCategory?.detailed ?? null,
      pending: isPendingDateCell || /\bpending\b/i.test(rawDesc),
      rawConfidence: 'exact',
    });
  }

  for (const [acctId, snap] of latestBalanceByAcct) {
    const acct = accountsById.get(acctId);
    if (acct && acct.currentBalance === null) {
      acct.currentBalance = acct.type === 'credit' && snap.balance < 0 ? -snap.balance : snap.balance;
    }
  }

  return {
    provider,
    institution: options.institutionName ? { name: options.institutionName } : undefined,
    accounts: [...accountsById.values()],
    transactions,
    securities: [],
    holdings: [],
    investmentTransactions: [],
    liabilities: [],
    statementChecks: [],
  };
}

function parseHoldingsCsvRows(
  headers: string[],
  dataRows: string[][],
  options: ParseCsvOptions,
  provider: ConnectorKind,
): SyncEnvelope {
  const findCol = (re: RegExp) => headers.findIndex((h) => re.test(h));
  const acctNumCol = findCol(/account\s*(?:number|name)/);
  const symbolCol = findCol(/(?:^symbol\b|\bticker\b|^instrument\b|symbol\s*\/\s*name)/);
  const cusipCol = findCol(/\bcusip\b/);
  const descCol = findCol(/(description|security\s*name|investment(?:\s*name)?|fund(?:\s*name)?|holding|name)/);
  const qtyCol = findCol(/\b(quantity|shares|units)\b/);
  const priceCol = findCol(/(last\s*price|share\s*price|unit\s*price|\bprice\b|\bnav\b)/);
  const valCol = findCol(/(current\s*value|market\s*value|total\s*value|ending\s*value|current\s*balance|total\s*balance|\bvalue\b|\bbalance\b)/);
  const basisCol = findCol(/cost\s*basis(?:\s*total)?|^total\s*cost$/);
  const avgCostCol = findCol(/(average\s*cost|avg\.?\s*cost|cost\s*(?:\/|per)\s*share|unit\s*cost)/);
  const gainLossCol = headers.findIndex(
    (h) => /(total\s*gain|unrealized\s*gain|gain\s*\/?\s*loss)/.test(h) && !/(%|percent|pct)/.test(h),
  );
  const vestedQtyCol = findCol(/vested\s*(?:shares|quantity|units)/);
  const vestedValCol = findCol(/vested\s*(?:value|balance)/);

  const defaultAcctId =
    options.accountExternalId ??
    deterministicId('csv_inv_acct', options.institutionName ?? 'Brokerage', options.accountName ?? 'Investment Account');

  const accountsById = new Map<string, CanonicalAccount>();
  const securitiesById = new Map<string, CanonicalSecurity>();
  const holdings: CanonicalHolding[] = [];
  const totalsByAcct = new Map<string, number>();

  for (const r of dataRows) {
    const rawSymCell = symbolCol >= 0 ? (r[symbolCol] ?? '').replace(/[*]+$/g, '').trim() : '';
    const comboMatch = rawSymCell.match(/^([A-Z]{1,6}(?:\.[A-Z])?)\s*(?:[-–—|:]\s*|\s+)(.{3,})$/);
    const symbolRaw = comboMatch ? comboMatch[1]! : rawSymCell;
    const cusipRaw = cusipCol >= 0 ? (r[cusipCol] ?? '').trim() : '';
    const rawDescCell = descCol >= 0 && descCol !== symbolCol ? normalizeText(r[descCol] ?? '') : '';
    const desc = rawDescCell || (comboMatch ? normalizeText(comboMatch[2]!) : normalizeText(rawSymCell));
    if (!symbolRaw && !desc && !cusipRaw) continue;
    if (/^(account\s+total|total|subtotal|pending\s+activity|disclaimer)/i.test(symbolRaw) || /^(account\s+total|total|subtotal)\b/i.test(desc)) {
      continue;
    }

    const val = valCol >= 0 ? parseCurrencyNumber(r[valCol]) : null;
    const qty = qtyCol >= 0 ? parseCurrencyNumber(r[qtyCol]) : null;
    const price = priceCol >= 0 ? parseCurrencyNumber(r[priceCol]) : null;
    if (qty === null && val === null) continue;

    const resolvedMeta = resolveSecurityMetadata({
      tickerSymbol: symbolRaw || null,
      cusip: cusipRaw || null,
      name: desc || symbolRaw,
    });
    const isCash = resolvedMeta.type === 'cash' && (qty === null || price === null || price === 1);

    const acctLabel = acctNumCol >= 0 && r[acctNumCol] ? normalizeText(r[acctNumCol]!) : (options.accountName ?? 'Investment Account');
    const acctId = acctNumCol >= 0 && r[acctNumCol]
      ? deterministicId('csv_inv_acct', options.institutionName ?? 'Brokerage', acctLabel)
      : defaultAcctId;

    if (!accountsById.has(acctId)) {
      accountsById.set(acctId, {
        externalId: acctId,
        name: acctLabel,
        officialName: acctLabel,
        mask: extractMask(acctLabel) ?? options.accountMask ?? null,
        type: 'investment',
        subtype: options.accountSubtype ?? (/401\s*\(?k\)?/i.test(acctLabel) ? '401k' : /\broth\b/i.test(acctLabel) ? 'roth' : /\bira\b/i.test(acctLabel) ? 'ira' : 'brokerage'),
        currentBalance: 0,
        currency: 'USD',
      });
    }

    const secKey = resolvedMeta.tickerSymbol || cusipRaw || symbolRaw || deterministicId('sec', desc);
    const secId = `sec:${secKey}`;
    if (!securitiesById.has(secId)) {
      securitiesById.set(secId, {
        externalId: secId,
        tickerSymbol: resolvedMeta.tickerSymbol,
        cusip: cusipRaw || null,
        name: desc || resolvedMeta.tickerSymbol || symbolRaw,
        type: resolvedMeta.type,
        closePrice: price ?? (isCash ? 1 : null),
      });
    }

    const effectiveQty = qty ?? (isCash && val !== null ? val : 0);
    const effectiveVal = val ?? (qty !== null && price !== null ? Math.round(qty * price * 100) / 100 : null);
    if (effectiveVal !== null) {
      totalsByAcct.set(acctId, Math.round(((totalsByAcct.get(acctId) ?? 0) + effectiveVal) * 100) / 100);
    }

    let costBasis = basisCol >= 0 ? parseCurrencyNumber(r[basisCol]) : null;
    if (costBasis === null && avgCostCol >= 0 && effectiveQty > 0) {
      const avgCost = parseCurrencyNumber(r[avgCostCol]);
      if (avgCost !== null) costBasis = Math.round(effectiveQty * avgCost * 100) / 100;
    }
    if (costBasis === null && gainLossCol >= 0 && effectiveVal !== null) {
      const gainLoss = parseCurrencyNumber(r[gainLossCol]);
      if (gainLoss !== null) costBasis = Math.round((effectiveVal - gainLoss) * 100) / 100;
    }
    if (costBasis === null && isCash && effectiveVal !== null) {
      costBasis = effectiveVal;
    }

    const vestedQuantity = vestedQtyCol >= 0 ? parseCurrencyNumber(r[vestedQtyCol]) : null;
    const vestedValue =
      vestedValCol >= 0
        ? parseCurrencyNumber(r[vestedValCol])
        : vestedQuantity !== null && price !== null
          ? Math.round(vestedQuantity * price * 100) / 100
          : null;

    holdings.push({
      accountExternalId: acctId,
      securityExternalId: secId,
      quantity: effectiveQty,
      institutionPrice: price ?? (isCash ? 1 : null),
      institutionValue: effectiveVal,
      costBasis,
      vestedQuantity,
      vestedValue,
    });
  }

  for (const [acctId, total] of totalsByAcct) {
    const acct = accountsById.get(acctId);
    if (acct) acct.currentBalance = options.currentBalance ?? total;
  }

  return {
    provider,
    institution: options.institutionName ? { name: options.institutionName } : undefined,
    accounts: [...accountsById.values()],
    transactions: [],
    securities: [...securitiesById.values()],
    holdings,
    investmentTransactions: [],
    liabilities: [],
    statementChecks: [],
  };
}

/**
 * Parses brokerage & 401(k) trade, dividend, reinvestment, RSU vest, and cash-flow activity exports
 * (Fidelity, Charles Schwab, Vanguard, E*TRADE, Robinhood, Merrill Edge, Empower, Wealthfront) into
 * `CanonicalInvestmentTransaction` rows with exact Meld/Plaid `type`, `subtype`, and signed quantities.
 */
function parseInvestmentActivityCsvRows(
  headers: string[],
  dataRows: string[][],
  options: ParseCsvOptions,
  provider: ConnectorKind,
): SyncEnvelope {
  const findCol = (re: RegExp) => headers.findIndex((h) => re.test(h));
  const dateCol = findCol(/^(run\s*date|trade\s*date|activity\s*date|transaction\s*date|date|settlement\s*date)$/);
  const fallbackDateCol = dateCol >= 0 ? dateCol : findCol(/\bdate\b/);
  const acctCol = findCol(/^(account(?:\s*number|\s*name)?)$/);
  const actionCol = findCol(/^(action|trans\s*code|transaction\s*type|activity\s*type|trade\s*type|type)$/);
  const symbolCol = findCol(/^(symbol|ticker|instrument)$/);
  const cusipCol = findCol(/\bcusip\b/);
  const descCol = findCol(/(description|security\s*name|investment(?:\s*name)?|details|memo|name)/);
  const qtyCol = findCol(/\b(quantity|shares|units)\b/);
  const priceCol = findCol(/(share\s*price|unit\s*price|execution\s*price|\bprice\b)/);
  const commCol = findCol(/commission/);
  const feeCol = findCol(/fees?(?:\s*&\s*comm)?/);
  const amtCol = findCol(/(net\s*amount|amount(?:\s*\(?\$?\)?)?|principal(?:\s*amount)?|proceeds|total|value)/);

  const defaultAcctId =
    options.accountExternalId ??
    deterministicId('csv_inv_acct', options.institutionName ?? 'Brokerage', options.accountName ?? 'Investment Account');

  const accountsById = new Map<string, CanonicalAccount>();
  const securitiesById = new Map<string, CanonicalSecurity>();
  const investmentTransactions: CanonicalInvestmentTransaction[] = [];
  const occurrenceCounts = new Map<string, number>();

  for (const r of dataRows) {
    if (r.length < 3) continue;
    const rawDate = String(r[fallbackDateCol] ?? '');
    const dt = normalizeDateString(rawDate);
    if (!dt) continue;

    const actionRaw = actionCol >= 0 ? normalizeText(r[actionCol] ?? '') : '';
    const symbolRaw = symbolCol >= 0 ? (r[symbolCol] ?? '').replace(/[*]+$/g, '').trim() : '';
    const cusipRaw = cusipCol >= 0 ? (r[cusipCol] ?? '').trim() : '';
    const descRaw = descCol >= 0 ? normalizeText(r[descCol] ?? '') : '';
    const fullLabel = normalizeText([actionRaw, symbolRaw, descRaw].filter(Boolean).join(' ')) || 'Investment Activity';

    const rawQty = qtyCol >= 0 ? parseCurrencyNumber(r[qtyCol]) : null;
    const rawPrice = priceCol >= 0 ? parseCurrencyNumber(r[priceCol]) : null;
    const rawAmt = amtCol >= 0 ? parseCurrencyNumber(r[amtCol]) : null;
    if (rawQty === null && rawAmt === null) continue;

    const comm = commCol >= 0 ? Math.abs(parseCurrencyNumber(r[commCol]) ?? 0) : 0;
    const fee = feeCol >= 0 && feeCol !== commCol ? Math.abs(parseCurrencyNumber(r[feeCol]) ?? 0) : 0;
    const totalFees = Math.round((comm + fee) * 100) / 100;

    const acctLabel = acctCol >= 0 && r[acctCol] ? normalizeText(r[acctCol]!) : (options.accountName ?? 'Investment Account');
    const acctId = acctCol >= 0 && r[acctCol]
      ? deterministicId('csv_inv_acct', options.institutionName ?? 'Brokerage', acctLabel)
      : defaultAcctId;

    if (!accountsById.has(acctId)) {
      accountsById.set(acctId, {
        externalId: acctId,
        name: acctLabel,
        officialName: acctLabel,
        mask: extractMask(acctLabel) ?? options.accountMask ?? null,
        type: 'investment',
        subtype: options.accountSubtype ?? (/401\s*\(?k\)?/i.test(acctLabel) ? '401k' : /\broth\b/i.test(acctLabel) ? 'roth' : /\bira\b/i.test(acctLabel) ? 'ira' : 'brokerage'),
        currentBalance: options.currentBalance ?? null,
        currency: 'USD',
      });
    }

    let secId: string | null = null;
    if (symbolRaw || cusipRaw || (rawQty !== null && descRaw)) {
      const resolvedMeta = resolveSecurityMetadata({
        tickerSymbol: symbolRaw || null,
        cusip: cusipRaw || null,
        name: descRaw || symbolRaw,
      });
      const secKey = resolvedMeta.tickerSymbol || cusipRaw || symbolRaw || deterministicId('sec', descRaw);
      secId = `sec:${secKey}`;
      if (!securitiesById.has(secId)) {
        securitiesById.set(secId, {
          externalId: secId,
          tickerSymbol: resolvedMeta.tickerSymbol,
          cusip: cusipRaw || null,
          name: descRaw || resolvedMeta.tickerSymbol || symbolRaw,
          type: resolvedMeta.type,
          closePrice: rawPrice,
          closePriceAsOf: dt,
        });
      }
    }

    const classified = classifyInvestmentAction(actionRaw, descRaw);
    const normalized = normalizeInvestmentSigns(classified, rawQty, rawPrice, rawAmt);

    const occKey = `${acctId}|${dt}|${classified.subtype}|${secId ?? ''}|${normalized.amount.toFixed(2)}|${normalized.quantity ?? 0}`;
    const seq = (occurrenceCounts.get(occKey) ?? 0) + 1;
    occurrenceCounts.set(occKey, seq);

    investmentTransactions.push({
      externalId: deterministicId('csv_invtxn', occKey, seq),
      accountExternalId: acctId,
      securityExternalId: secId,
      date: dt,
      name: fullLabel,
      type: classified.type,
      subtype: classified.subtype,
      quantity: normalized.quantity,
      price: normalized.price,
      amount: normalized.amount,
      fees: totalFees > 0 ? totalFees : null,
    });
  }

  return {
    provider,
    institution: options.institutionName ? { name: options.institutionName } : undefined,
    accounts: [...accountsById.values()],
    transactions: [],
    securities: [...securitiesById.values()],
    holdings: [],
    investmentTransactions,
    liabilities: [],
    statementChecks: [],
  };
}

function mapBankCsvCategory(cat: string, amount: number): { primary: string; detailed: string } | null {
  const c = cat.toLowerCase();
  if (/grocer/.test(c)) return { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES' };
  if (/food|drink|dining|restaurant/.test(c)) return { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_RESTAURANT' };
  if (/gas|automotive|fuel/.test(c)) return { primary: 'TRANSPORTATION', detailed: 'TRANSPORTATION_GAS' };
  if (/travel|air|hotel|lodging/.test(c)) return { primary: 'TRAVEL', detailed: 'TRAVEL_LODGING' };
  if (/shopping|merchandise/.test(c)) return { primary: 'GENERAL_MERCHANDISE', detailed: 'GENERAL_MERCHANDISE_OTHER_GENERAL_MERCHANDISE' };
  if (/bills|utilit/.test(c)) return { primary: 'RENT_AND_UTILITIES', detailed: 'RENT_AND_UTILITIES_GAS_AND_ELECTRICITY' };
  if (/health|medical|wellness/.test(c)) return { primary: 'MEDICAL', detailed: 'MEDICAL_PRIMARY_CARE' };
  if (/entertain/.test(c)) return { primary: 'ENTERTAINMENT', detailed: 'ENTERTAINMENT_TV_AND_MOVIES' };
  if (/payment|credit\s*card/.test(c) && amount < 0) return { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' };
  return null;
}
