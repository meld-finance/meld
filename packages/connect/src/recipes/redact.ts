import type { NetworkTapSpec, TableExtractorSpec } from './schema';

export type StructuralToken =
  | '<iso_date>'
  | '<us_date>'
  | '<currency_string>'
  | '<number>'
  | '<boolean>'
  | '<masked_account>'
  | '<ticker_like>'
  | '<text>'
  | '<null>';

export type CapturedTableSnapshot = {
  headers: string[];
  rows: string[][];
  /** Optional last-4 mask or heading from the page where this table was captured (never included in structural skeletons). */
  accountMaskHint?: string | null;
  accountNameHint?: string | null;
};

/**
 * Classifies a scalar value purely into an abstract structural token, discarding 100% of raw
 * numbers, account masks, dates, names, and PII.
 */
export function classifyScalarShape(value: unknown): StructuralToken {
  if (value === null || value === undefined) return '<null>';
  if (typeof value === 'boolean') return '<boolean>';
  if (typeof value === 'number') return '<number>';
  if (typeof value !== 'string') return '<text>';

  const s = value.trim();
  if (!s) return '<null>';
  if (/^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}.*)?$/.test(s)) return '<iso_date>';
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s)) return '<us_date>';
  if (/^(?:[*•xX.]{2,}|\(\.\.\.)\d{3,6}\)?$/.test(s)) return '<masked_account>';
  if (/^[+-]?\$?\s*\(?[0-9,]+\.\d{2}\)?$/.test(s)) return '<currency_string>';
  if (/^[+-]?\d+(?:\.\d+)?$/.test(s)) return '<number>';
  if (/^[A-Z]{1,5}$/.test(s)) return '<ticker_like>';
  return '<text>';
}

/**
 * Redacts a JSON payload to its pure structural skeleton: object keys (sanitized if any key itself
 * contains 3+ digits!) and abstract leaf type tokens. Arrays are collapsed to a single representative
 * structural element with an `_arrayLengthBucket` marker.
 *
 * Guarantees that ZERO user numbers, account digits, merchant names, or dates remain.
 */
export function redactJsonToStructure(payload: unknown, depth = 0): unknown {
  if (depth > 16) return '<text>';
  if (payload === null || payload === undefined || typeof payload !== 'object') {
    return classifyScalarShape(payload);
  }
  if (Array.isArray(payload)) {
    if (payload.length === 0) return [];
    // Merge keys across first few items to capture optional fields without leaking values
    const sample = payload[0];
    if (sample && typeof sample === 'object' && !Array.isArray(sample)) {
      const merged: Record<string, unknown> = {};
      for (const item of payload.slice(0, 5)) {
        if (!item || typeof item !== 'object') continue;
        for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
          const safeKey = sanitizeObjectKey(k);
          if (!(safeKey in merged) || merged[safeKey] === '<null>') {
            merged[safeKey] = redactJsonToStructure(v, depth + 1);
          }
        }
      }
      return [merged];
    }
    return [redactJsonToStructure(sample, depth + 1)];
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    out[sanitizeObjectKey(k)] = redactJsonToStructure(v, depth + 1);
  }
  return out;
}

function sanitizeObjectKey(key: string): string {
  // Some APIs key objects by account number (e.g. { "4821990012": {...} }), embed 3+ digit runs
  // in keys (e.g. "status200", "last180Days", "401kPlan", "item_001"), or include control chars
  // that JSON.stringify escapes as \u0000. Strip all 3+ digit runs so structural skeletons never
  // retain numeric identifiers.
  const clean = key.replace(/[\u0000-\u001f]/g, '');
  if (/^\d{3,}$/.test(clean)) return '<dynamic_numeric_id>';
  if (/\d{3,}/.test(clean)) return clean.replace(/\d{3,}/g, '#');
  return clean;
}

/**
 * Redacts a DOM/accessibility table snapshot so only sanitized header labels and structural cell
 * shapes remain—never cell text or amounts.
 */
export function redactTableToStructure(table: CapturedTableSnapshot): {
  headers: string[];
  columnShapes: StructuralToken[];
} {
  const safeHeaders = table.headers.map((h) => h.replace(/\d+/g, '#').trim().slice(0, 48));
  const columnShapes: StructuralToken[] = safeHeaders.map((_, colIdx) => {
    for (const row of table.rows.slice(0, 8)) {
      const token = classifyScalarShape(row[colIdx]);
      if (token !== '<null>') return token;
    }
    return '<null>';
  });
  return { headers: safeHeaders, columnShapes };
}

/** Asserts at runtime that a redacted structural payload contains zero digit sequences (3+ digits). */
export function assertZeroPiiInStructure(redacted: unknown): void {
  const serialized = JSON.stringify(redacted);
  if (/\d{3,}/.test(serialized)) {
    throw new Error('Redaction invariant failed: digit sequence detected in structural skeleton.');
  }
}

type CandidateArray = { path: string; shape: Record<string, unknown> };

function collectObjectArrays(structure: unknown, prefix = '', out: CandidateArray[] = [], depth = 0): CandidateArray[] {
  if (!structure || typeof structure !== 'object' || depth > 14) return out;
  if (Array.isArray(structure)) {
    if (structure.length > 0 && structure[0] && typeof structure[0] === 'object' && !Array.isArray(structure[0])) {
      const itemObj = structure[0] as Record<string, unknown>;
      out.push({ path: prefix, shape: itemObj });
      // Recurse into nested child arrays (e.g. `accounts[].holdings`, `accountGroups[].accounts[].positions`)
      const arrayPrefix = prefix ? `${prefix}[]` : '[]';
      for (const [k, v] of Object.entries(itemObj)) {
        if (k === '<dynamic_numeric_id>') {
          collectObjectArrays(v, `${arrayPrefix}.*`, out, depth + 1);
          continue;
        }
        collectObjectArrays(v, `${arrayPrefix}.${k}`, out, depth + 1);
      }
    }
    return out;
  }

  const entries = Object.entries(structure as Record<string, unknown>);
  // Support brokerage responses keyed by dynamic numeric ID (e.g. `{ "88123456": { positions: [...] } }`)
  const dynamicChild = entries.find(([k, v]) => k === '<dynamic_numeric_id>' && v && typeof v === 'object' && !Array.isArray(v));
  if (dynamicChild) {
    const dynObj = dynamicChild[1] as Record<string, unknown>;
    const starPath = prefix ? `${prefix}.*` : '*';
    out.push({ path: starPath, shape: dynObj });
    for (const [k, v] of Object.entries(dynObj)) {
      if (k === '<dynamic_numeric_id>') continue;
      collectObjectArrays(v, `${starPath}.${k}`, out, depth + 1);
    }
  }

  for (const [k, v] of entries) {
    if (k === '<dynamic_numeric_id>') continue;
    const nextPath = prefix ? `${prefix}.${k}` : k;
    collectObjectArrays(v, nextPath, out, depth + 1);
  }
  return out;
}

function findMatchingKey(keys: string[], regex: RegExp): string | undefined {
  return keys.find((k) => !k.includes('#') && k !== '<dynamic_numeric_id>' && regex.test(k));
}

/**
 * Matches a field directly on `shape` OR nested up to 2 levels deep inside any sub-object
 * (e.g., `security.ticker`, `fundProfile.shortName`, `valuation.marketValue`, `costBasisInfo.totalCost`).
 */
function findMatchingPath(shape: Record<string, unknown>, regex: RegExp, maxDepth = 2): string | undefined {
  const keys = Object.keys(shape);
  const direct = findMatchingKey(keys, regex);
  if (direct) return direct;
  if (maxDepth <= 0) return undefined;

  for (const k of keys) {
    if (k.includes('#') || k === '<dynamic_numeric_id>') continue;
    const child = shape[k];
    if (!child || typeof child !== 'object' || Array.isArray(child)) continue;
    const nested = findMatchingPath(child as Record<string, unknown>, regex, maxDepth - 1);
    if (nested) return `${k}.${nested}`;
  }
  return undefined;
}

/**
 * Deterministically synthesizes reusable `NetworkTapSpec` recipes purely from a redacted JSON
 * structural skeleton—zero raw financial data inspected, zero external AI required.
 */
export function synthesizeNetworkTapsFromStructure(urlPattern: string, rawOrRedactedJson: unknown, alreadyRedacted = false): NetworkTapSpec[] {
  const redacted = alreadyRedacted ? rawOrRedactedJson : redactJsonToStructure(rawOrRedactedJson);
  assertZeroPiiInStructure(redacted);

  const arrays = collectObjectArrays(redacted);
  const taps: NetworkTapSpec[] = [];

  for (const arr of arrays) {
    const keys = Object.keys(arr.shape);

    // Check for Investment Transactions / Brokerage Trade & Dividend array signature FIRST
    // (before generic bank transactions, since trade arrays also have date + amount + description)
    const invDateKey = findMatchingPath(
      arr.shape,
      /^(?:trade_?date|run_?date|activity_?date|settlement_?date|transaction_?date|date|executedAt|postedDate)$/i,
    );
    const invSymKey = findMatchingPath(
      arr.shape,
      /^(?:symbol|ticker|tickerSymbol|fundTicker|cusip|instrumentSymbol|securitySymbol)$/i,
    );
    const invQtyKey = findMatchingPath(
      arr.shape,
      /^(?:quantity|shares|units|filledQuantity|tradeQuantity|shareQuantity)$/i,
    );
    const invPriceKey = findMatchingPath(
      arr.shape,
      /^(?:price|tradePrice|executionPrice|unitPrice|sharePrice)$/i,
    );
    const invActionKey = findMatchingPath(
      arr.shape,
      /^(?:action|tradeType|activityType|transCode|transactionType|side|buySell|orderSide)$/i,
    );
    const invAmtKey = findMatchingPath(
      arr.shape,
      /^(?:netAmount|amount|principalAmount|totalAmount|settlementAmount|grossAmount|value)$/i,
    );
    if (invDateKey && (invSymKey || invQtyKey) && (invActionKey || invPriceKey) && (invAmtKey || invPriceKey)) {
      const invIdKey = findMatchingPath(arr.shape, /^(?:id|activityId|tradeId|transactionId|referenceId)$/i);
      const invDescKey = findMatchingPath(
        arr.shape,
        /^(?:description|securityName|fundName|shortName|longName|memo|narrative|name)$/i,
      );
      const invFeeKey = findMatchingPath(arr.shape, /^(?:fees|commission|totalFees|feesAndCommissions)$/i);
      const acctIdKey = findMatchingPath(arr.shape, /^(?:accountId|acctId|accountNumber)$/i);
      const fields: Record<string, string> = { date: invDateKey };
      if (invSymKey) fields.symbol = invSymKey;
      if (invQtyKey) fields.quantity = invQtyKey;
      if (invPriceKey) fields.price = invPriceKey;
      if (invActionKey) fields.action = invActionKey;
      if (invAmtKey) fields.amount = invAmtKey;
      if (invIdKey) fields.externalId = invIdKey;
      if (invDescKey) fields.name = invDescKey;
      if (invFeeKey) fields.fees = invFeeKey;
      if (acctIdKey) fields.accountExternalId = acctIdKey;
      taps.push({
        id: `auto_inv_tx_${arr.path || 'root'}`,
        urlPattern,
        entity: 'investment_transactions',
        itemsPath: arr.path,
        fields,
        amountPolarity: 'negative_outflow',
      });
      continue;
    }

    // Check for Transaction array signature
    const txDateKey = findMatchingKey(
      keys,
      /^(?:post(?:ed|ing)?_?date|trans(?:action)?_?date|date|activityDate|postedAt|effectiveDate|settlementDate|displayDate|chargeDate|tradeDate)$/i,
    );
    const txAmtKey = findMatchingKey(
      keys,
      /^(?:amount|transactionAmount|amt|signedAmount|value|displayAmount|formattedAmount|netAmount|dollarAmount)$/i,
    );
    const txDescKey = findMatchingKey(
      keys,
      /^(?:description|merchant(?:Name)?|name|payee|narrative|memo|displayDescription|cleanDescription|shortDescription|counterpartyName|transactionDescription)$/i,
    );
    if (txDateKey && txAmtKey && txDescKey) {
      const txIdKey = findMatchingKey(keys, /^(?:id|transactionId|txnId|activityId|referenceId|fitId)$/i);
      const acctIdKey = findMatchingKey(keys, /^(?:accountId|acctId|accountNumber|cardId)$/i);
      const pendingKey = findMatchingKey(keys, /^(?:pending|isPending|status)$/i);
      const fields: Record<string, string> = {
        date: txDateKey,
        amount: txAmtKey,
        name: txDescKey,
      };
      if (txIdKey) fields.externalId = txIdKey;
      if (acctIdKey) fields.accountExternalId = acctIdKey;
      if (pendingKey) fields.pending = pendingKey;
      taps.push({
        id: `auto_tx_${arr.path || 'root'}`,
        urlPattern,
        entity: 'transactions',
        itemsPath: arr.path,
        fields,
        amountPolarity: 'negative_outflow',
      });
      continue;
    }

    // Check for Holdings array signature (supports Vanguard/Fidelity/Schwab nested `security.ticker` & `accounts[].holdings`)
    const symKey = findMatchingPath(
      arr.shape,
      /^(?:symbol|ticker|tickerSymbol|fundTicker|cusip|securitySymbol|instrumentSymbol|investmentSymbol)$/i,
    );
    const fundNameKey = findMatchingPath(
      arr.shape,
      /^(?:securityName|investmentName|fundName|holdingName|shortName|longName|fundShortName|securityDescription|investmentDescription|holdingDescription|instrumentName)$/i,
    );
    const qtyKey = findMatchingPath(
      arr.shape,
      /^(?:quantity|shares|units|positionQuantity|shareQuantity|currentShares|totalShares|shareBalance)$/i,
    );
    const mktValKey = findMatchingPath(
      arr.shape,
      /^(?:marketValue|currentValue|institutionValue|value|totalValue|positionValue|currentBalance|currentMarketValue|endingMarketValue|totalMarketValue|balance|totalBalance)$/i,
    );
    if (!txDateKey && ((symKey && (qtyKey || mktValKey)) || (fundNameKey && qtyKey && mktValKey))) {
      const priceKey = findMatchingPath(
        arr.shape,
        /^(?:price|lastPrice|unitPrice|currentPrice|closePrice|markPrice|sharePrice|closingPrice|nav|latestPrice|marketPrice)$/i,
      );
      const basisKey = findMatchingPath(
        arr.shape,
        /^(?:costBasis|totalCost|costBasisTotal|costBasisAmount|totalCostBasis|basis|taxCost)$/i,
      );
      const avgCostKey = findMatchingPath(
        arr.shape,
        /^(?:averageCost|avgCost|averagePrice|unitCost|costPerShare|avgUnitCost)$/i,
      );
      const gainLossKey = findMatchingPath(
        arr.shape,
        /^(?:unrealizedGainLoss|totalGainLoss|unrealizedGain|gainLossAmount|dollarGainLoss|totalGainLossAmount)$/i,
      );
      const vestedQtyKey = findMatchingPath(arr.shape, /^(?:vestedQuantity|vestedShares|vestedUnits)$/i);
      const vestedValKey = findMatchingPath(arr.shape, /^(?:vestedValue|vestedBalance)$/i);
      const cusipKey = findMatchingPath(arr.shape, /^(?:cusip)$/i);
      const nameKey = fundNameKey ?? findMatchingPath(arr.shape, /^(?:description|name)$/i);
      const acctIdKey = findMatchingPath(arr.shape, /^(?:accountId|acctId|accountNumber)$/i);
      const fields: Record<string, string> = {};
      if (symKey) fields.symbol = symKey;
      if (cusipKey) fields.cusip = cusipKey;
      if (qtyKey) fields.quantity = qtyKey;
      if (mktValKey) fields.value = mktValKey;
      if (priceKey) fields.price = priceKey;
      if (basisKey) fields.costBasis = basisKey;
      if (avgCostKey) fields.averageCost = avgCostKey;
      if (gainLossKey) fields.unrealizedGainLoss = gainLossKey;
      if (vestedQtyKey) fields.vestedQuantity = vestedQtyKey;
      if (vestedValKey) fields.vestedValue = vestedValKey;
      if (nameKey) fields.name = nameKey;
      if (acctIdKey) fields.accountExternalId = acctIdKey;
      taps.push({
        id: `auto_holdings_${arr.path || 'root'}`,
        urlPattern,
        entity: 'holdings',
        itemsPath: arr.path,
        fields,
        amountPolarity: 'negative_outflow',
      });
      continue;
    }

    // Check for Accounts array signature
    const acctIdKey = findMatchingKey(
      keys,
      /^(?:accountId|id|acctId|accountKey|adxAccountId|accountUid|encodedAccountId|accountHash|referenceId|accountNumber|accountNumberDisplay|displayAccountNumber)$/i,
    );
    const balKey = findMatchingKey(
      keys,
      /^(?:currentBalance|balance|ledgerBalance|totalValue|accountValue|principalBalance|balanceAmount|endingBalance|displayBalance|formattedBalance|netValue|totalMarketValue|currentMarketValue|totalBalance|marketValue)$/i,
    );
    const acctNameKey = findMatchingKey(
      keys,
      /^(?:nickname|accountName|accountDisplayName|displayName|name|productName|description|label|acctName|accountTitle|registrationName)$/i,
    );
    if (balKey && acctNameKey) {
      const maskKey = findMatchingKey(
        keys,
        /^(?:mask|last4|accountNumberDisplay|displayAccountNumber|lastFour|maskedAccountNumber|accountLast4)$/i,
      );
      const typeKey = findMatchingKey(keys, /^(?:accountType|type|category|productType|subType|accountSubType)$/i);
      const availKey = findMatchingKey(keys, /^(?:availableBalance|availableCredit|availableCash)$/i);
      const limitKey = findMatchingKey(keys, /^(?:creditLimit|creditLine|totalCreditLimit)$/i);
      const aprKey = findMatchingKey(keys, /^(?:apr|purchaseApr|purchasesApr|interestRate|rate)$/i);
      const minPayKey = findMatchingKey(keys, /^(?:minimumPayment|minimumPaymentAmount|minPaymentDue)$/i);
      const dueKey = findMatchingKey(keys, /^(?:nextPaymentDueDate|paymentDueDate|dueDate)$/i);
      const fields: Record<string, string> = {
        name: acctNameKey,
        currentBalance: balKey,
      };
      if (acctIdKey) fields.externalId = acctIdKey;
      if (maskKey) fields.mask = maskKey;
      if (typeKey) fields.type = typeKey;
      if (availKey) fields.availableBalance = availKey;
      if (limitKey) fields.creditLimit = limitKey;
      if (aprKey) fields.interestRatePct = aprKey;
      if (minPayKey) fields.minimumPayment = minPayKey;
      if (dueKey) fields.nextPaymentDueDate = dueKey;
      taps.push({
        id: `auto_accounts_${arr.path || 'root'}`,
        urlPattern,
        entity: 'accounts',
        itemsPath: arr.path,
        fields,
        amountPolarity: 'negative_outflow',
      });
    }
  }

  return taps;
}

/**
 * Deterministically synthesizes a `TableExtractorSpec` from a redacted table header/shape structure.
 */
export function synthesizeTableExtractorFromStructure(table: CapturedTableSnapshot): TableExtractorSpec | null {
  const redacted = redactTableToStructure(table);
  assertZeroPiiInStructure(redacted);

  const h = redacted.headers;
  const hasCol = (re: RegExp) => h.find((col) => re.test(col));

  const dt = hasCol(/\bdate\b/i);
  const sym = hasCol(/(?:^symbol\b|\bticker\b|^instrument\b|symbol\s*\/\s*name)/i);
  const fundCol = hasCol(/(?:investment(?:\s*name)?|\bfund(?:\s*name)?\b|security(?:\s*name)?|\bholding\b)/i);
  const qty = hasCol(/(?:quantity|shares|units)/i);
  const val = hasCol(/(?:market\s*value|current\s*value|ending\s*value|total\s*value|current\s*balance|total\s*balance|\bvalue\b|\bbalance\b)/i);
  const priceCol = hasCol(/(?:price|share\s*price|unit\s*price|nav)/i);
  const invAct = hasCol(/^(?:action|trans\s*code|activity\s*type|transaction\s*type|trade\s*type)$/i);

  if (dt && (sym || qty) && (invAct || priceCol)) {
    const columns: Record<string, string> = { date: '\\bdate\\b' };
    if (sym) columns.symbol = '(?:symbol|ticker|instrument)';
    if (qty) columns.quantity = '(?:quantity|shares|units)';
    if (priceCol) columns.price = 'price|nav';
    if (invAct) columns.action = '^(?:action|trans\\s*code|activity\\s*type|transaction\\s*type|trade\\s*type)$';
    return { entity: 'investment_transactions', columns, amountPolarity: 'auto' };
  }

  if (!dt && ((sym && (qty || val)) || (fundCol && qty && val))) {
    const columns: Record<string, string> = {};
    if (sym) columns.symbol = '(?:symbol|ticker|instrument)';
    if (fundCol) columns.name = '(?:investment|fund|security|holding)';
    if (qty) columns.quantity = '(?:quantity|shares|units)';
    if (val) columns.value = '(?:market\\s*value|current\\s*value|ending\\s*value|total\\s*value|current\\s*balance|total\\s*balance|\\bvalue\\b|\\bbalance\\b)';
    if (priceCol) columns.price = 'price|nav';
    if (hasCol(/cost\s*basis/i)) columns.costBasis = 'cost\\s*basis';
    if (!sym && hasCol(/(?:description|name|security)/i)) columns.name = '(?:description|name|security)';
    return { entity: 'holdings', columns, amountPolarity: 'auto' };
  }
  const desc = hasCol(/(?:description|merchant|payee|details|activity|name)/i);
  const amt = hasCol(/(?:amount|charge|debit|withdrawal)/i);
  if (dt && desc && amt) {
    const columns: Record<string, string> = {
      date: '\\bdate\\b',
      name: '(?:description|merchant|payee|details|activity|name)',
    };
    if (hasCol(/^(?:debit|withdrawal|charges?)$/i) && hasCol(/^(?:credit|deposit|payments?)$/i)) {
      columns.debit = '^(?:debit|withdrawal|charges?)$';
      columns.credit = '^(?:credit|deposit|payments?)$';
    } else {
      columns.amount = '(?:amount|charge|value)';
    }
    return { entity: 'transactions', columns, amountPolarity: 'auto' };
  }

  return null;
}
