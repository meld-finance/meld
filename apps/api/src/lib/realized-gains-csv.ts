import { daysBetween, type BrokerCsvFormat } from '@meld/shared';

export type CsvParseErrorCode = 'empty' | 'activity_only_vanguard' | 'missing_columns' | 'no_lots';

export class CsvParseError extends Error {
  constructor(
    public readonly code: CsvParseErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CsvParseError';
  }
}

export type ParsedRealizedLot = {
  /** Opaque per-parse group id (`csv-0`, `csv-1`, ...); raw account numbers are never returned or stored. */
  accountKey: string;
  accountMask: string | null;
  symbol: string;
  securityName: string | null;
  quantity: number;
  dateAcquired: string | null;
  dateSold: string;
  proceeds: number;
  costBasis: number;
  shortTermGain: number;
  longTermGain: number;
  washSaleDisallowed: number;
};

export type ParsedRealizedGainsCsv = {
  broker: BrokerCsvFormat;
  lots: ParsedRealizedLot[];
  detectedYears: number[];
  warnings: string[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Masks runs of 6+ digits in uploaded filenames so account numbers are never persisted. */
export function sanitizeImportFilename(name: string): string {
  const base = name.split(/[/\\]/).pop()?.trim() || 'realized-gains.csv';
  return base.replace(/\d{6,}/g, (digits) => `••••${digits.slice(-4)}`).slice(0, 255);
}

/** Strips trailing parenthesized CUSIP/metadata (e.g. `MSFT(594918104)` -> `MSFT`), trims, and uppercases. */
export function normalizeTicker(raw: string): string {
  return raw
    .trim()
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim()
    .toUpperCase();
}

/** Alphanumeric-only ticker key so `BRK.B` and `BRK/B` match cleanly. */
export function tickerMatchKey(raw: string): string {
  return normalizeTicker(raw).replace(/[^A-Z0-9]/g, '');
}

/** RFC-4180 CSV parser handling UTF-8 BOM, CRLF/CR/LF, quoted fields, and trailing empty comma cells. */
export function parseCsvRows(csv: string): string[][] {
  const input = csv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++;
      row.push(field);
      rows.push(trimTrailingEmpty(row));
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(trimTrailingEmpty(row));
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(trimTrailingEmpty(row));
  }
  return rows;
}

function trimTrailingEmpty(cells: string[]): string[] {
  let end = cells.length;
  while (end > 0 && cells[end - 1]!.trim() === '') end--;
  return cells.slice(0, end);
}

const normHeader = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9/+$ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const normExactHeader = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

type ColumnMap = {
  account: number;
  symbol: number;
  name: number;
  quantity: number;
  dateAcquired: number;
  dateSold: number;
  proceeds: number;
  costBasis: number;
  shortTermGain: number;
  longTermGain: number;
  gainLoss: number;
  term: number;
  washSale: number;
  event: number;
};

type HeaderMatch = {
  rowIndex: number;
  broker: BrokerCsvFormat;
  cols: ColumnMap;
};

function findCol(headers: string[], exactHeaders: string[], patterns: RegExp[]): number {
  for (const target of exactHeaders) {
    const idx = headers.findIndex((h) => h === target);
    if (idx !== -1) return idx;
  }
  for (const pat of patterns) {
    const idx = headers.findIndex((h) => pat.test(h));
    if (idx !== -1) return idx;
  }
  return -1;
}

function mapColumns(rawHeaders: string[]): { cols: ColumnMap; exact: string[]; clean: string[] } {
  const exact = rawHeaders.map(normExactHeader);
  const clean = rawHeaders.map(normHeader);

  const account = findCol(
    clean,
    ['account', 'account number', 'account name', 'acct'],
    [/^account\b/],
  );
  const symbol = findCol(
    clean,
    ['symbol', 'ticker', 'ticker symbol'],
    [/^symbol\b/, /\bticker\b/],
  );
  const name = findCol(
    clean,
    ['security description', 'investment name', 'description', 'security name', 'name', 'security'],
    [/security description/, /investment name/, /description/],
  );
  const quantity = findCol(
    clean,
    ['quantity', 'shares', 'qty'],
    [/^quantity\b/, /^shares\b/, /^qty\b/],
  );
  const dateAcquired = findCol(
    clean,
    ['date acquired', 'acquisition date', 'opened date', 'open date', 'purchase date', 'acquired date', 'date purchased'],
    [/date acquired/, /acquisition date/, /open(?:ed)? date/, /acquired/],
  );
  const dateSold = findCol(
    clean,
    ['date sold', 'disposal date', 'sell date', 'closed date', 'close date', 'sale date', 'date closed', 'sold date'],
    [/date sold/, /disposal date/, /clos(?:ed|e) date/, /sell date/, /sale date/],
  );
  const proceeds = findCol(
    clean,
    ['proceeds', 'total proceeds', 'gross proceeds', 'sale proceeds', 'sales proceeds'],
    [/proceeds/],
  );
  const costBasis = findCol(
    clean,
    ['cost basis', 'adjusted cost basis', 'total cost', 'adjusted cost', 'cost', 'basis'],
    [/cost basis/, /adjusted cost/, /^total cost$/, /^cost$/],
  );
  const shortTermGain = findCol(
    clean,
    ['short term gain/loss', 'short-term gain/loss', 'short term realized gain/loss', 'st gain/loss'],
    [/short[\s-]*term.*(gain|loss)/, /^st\b.*(gain|loss)/],
  );
  const longTermGain = findCol(
    clean,
    ['long term gain/loss', 'long-term gain/loss', 'long term realized gain/loss', 'lt gain/loss'],
    [/long[\s-]*term.*(gain|loss)/, /^lt\b.*(gain|loss)/],
  );
  const gainLoss = findCol(
    clean,
    ['gain/loss', 'realized gain/loss', 'adjusted gain/loss', 'gain/loss $', 'total gain/loss', 'realized gain / loss'],
    [/^(?:realized |adjusted |total )?gain\s*\/?\s*loss\b/, /^gain\s*\(\s*\$\s*\)/],
  );
  const term = findCol(
    clean,
    ['term', 'term type', 'holding period', 'gain/loss term'],
    [/^term\b/, /holding period/],
  );
  const washSale = findCol(
    clean,
    [
      'wash sale loss disallowed',
      'wash loss disallowed',
      'wash sale disallowed',
      'disallowed loss',
      'wash sale',
      'deferred loss',
    ],
    [/wash\s*(?:sale)?\s*(?:loss)?\s*disallowed/, /disallowed loss/, /wash\s*sale/],
  );
  const event = findCol(
    clean,
    ['event', 'event description', 'transaction type', 'activity'],
    [/^event$/],
  );

  return {
    cols: {
      account,
      symbol,
      name,
      quantity,
      dateAcquired,
      dateSold,
      proceeds,
      costBasis,
      shortTermGain,
      longTermGain,
      gainLoss,
      term,
      washSale,
      event,
    },
    exact,
    clean,
  };
}

function inferBroker(exact: string[], clean: string[], preamble: string[]): BrokerCsvFormat {
  const joinedExact = exact.join('|');
  const joinedPreamble = preamble.join(' ').toLowerCase();

  // Explicit broker mention in CSV preamble (strongest signal when present).
  if (joinedPreamble.includes('vanguard')) return 'vanguard';
  if (joinedPreamble.includes('fidelity')) return 'fidelity';
  if (joinedPreamble.includes('schwab')) return 'schwab';
  if (joinedPreamble.includes('etrade') || joinedPreamble.includes('e*trade')) return 'etrade';

  // Vanguard Cost Basis Realized Summary & legacy column signatures (checked before Fidelity
  // because both share Account / Date acquired / Date sold / Short-term gain/loss headers).
  if (
    clean.includes('symbol/cusip') ||
    clean.includes('covered/noncovered') ||
    clean.includes('cost basis method') ||
    clean.includes('investment name') ||
    clean.includes('disposal date') ||
    clean.includes('acquisition date') ||
    clean.includes('term type')
  ) {
    return 'vanguard';
  }

  if (
    (exact.some((h) => h.includes('symbol(cusip)') || h === 'security description') &&
      clean.some((h) => h.includes('short term gain/loss'))) ||
    (exact.includes('account') &&
      exact.includes('date acquired') &&
      exact.includes('date sold') &&
      clean.some((h) => h.includes('short term gain/loss')))
  ) {
    return 'fidelity';
  }
  if (
    clean.includes('opened date') ||
    clean.includes('closed date') ||
    exact.some((h) => h.includes('(cb)') || h.includes('gain/loss ($)'))
  ) {
    return 'schwab';
  }
  if (
    clean.includes('total proceeds') ||
    clean.includes('adjusted cost') ||
    clean.includes('adjusted gain/loss') ||
    joinedExact.includes('qty.')
  ) {
    return 'etrade';
  }
  return 'generic';
}

function findHeaderRow(rows: string[][]): HeaderMatch | null {
  const scanLimit = Math.min(rows.length, 40);
  for (let i = 0; i < scanLimit; i++) {
    const row = rows[i]!;
    if (row.length < 4) continue;
    const { cols, exact, clean } = mapColumns(row);
    const hasSymbol = cols.symbol !== -1 || cols.name !== -1;
    const hasSold = cols.dateSold !== -1;
    const hasSplitGains = cols.shortTermGain !== -1 && cols.longTermGain !== -1;
    const hasGainAndTerm = cols.gainLoss !== -1 && (cols.term !== -1 || cols.dateAcquired !== -1);
    const hasProceedsAndBasis = cols.proceeds !== -1 && cols.costBasis !== -1 && (cols.term !== -1 || cols.dateAcquired !== -1 || hasSplitGains || cols.gainLoss !== -1);
    if (hasSymbol && hasSold && (hasSplitGains || hasGainAndTerm || hasProceedsAndBasis)) {
      const preamble = rows.slice(0, i).flat();
      return { rowIndex: i, broker: inferBroker(exact, clean, preamble), cols };
    }
  }
  return null;
}

function isVanguardActivityCsv(rows: string[][]): boolean {
  return rows.some((row) => {
    const set = new Set(row.map(normHeader));
    return set.has('trade date') && set.has('settlement date') && set.has('transaction type') && set.has('principal amount');
  });
}

function extractMask(raw: string): string | null {
  const compact = raw.replace(/[\t\s"'*.\-…]+/g, '');
  if (!compact || /^(-+|na|n\/a|none)$/i.test(compact)) return null;
  const alnum = compact.replace(/[^a-zA-Z0-9]/g, '');
  if (alnum.length < 4 || !/\d/.test(alnum)) return null;
  return alnum.slice(-4).toUpperCase();
}

function extractPreambleMask(rows: string[][]): string | null {
  for (const row of rows) {
    for (const cell of row) {
      const m =
        cell.match(/(?:\.\.\.|…|[xX*#]{2,})[\s-]*([A-Za-z0-9]{4})\b/) ??
        cell.match(/account(?:\s*(?:number|#))?\s*[:\-]?\s*[A-Za-z0-9*-]*?(\d{4})\b/i);
      if (m && /\d/.test(m[1]!)) return m[1]!.toUpperCase();
    }
  }
  return null;
}

/**
 * Extracts a 4-digit account mask from single-account CSV filenames (e.g. Fidelity's
 * `Realized_Gain_Loss_Account_X77763979_allTerm.csv`) while ignoring bare years, 4-digit IDs,
 * and 8-digit export dates.
 */
export function extractFilenameMask(filename: string | undefined): string | null {
  if (!filename) return null;
  const base = filename.split(/[/\\]/).pop()?.trim() ?? '';
  const stem = base.replace(/\.[^.]+$/, '');
  if (!stem) return null;

  const acctMatch = stem.match(
    /(?:^|[^a-z0-9])(?:account|acct)[_\-\s]*(?:[A-Za-z]?[•.*xX…]{2,}[_\-\s]*(\d{4})|[A-Za-z](\d{4,})|(\d{5,}))(?:$|[^a-z0-9])/i,
  );
  const acctDigits = acctMatch?.[1] ?? acctMatch?.[2] ?? acctMatch?.[3];
  if (acctDigits) return acctDigits.slice(-4).toUpperCase();

  const maskedMatch = stem.match(/(?:\.\.\.|…|•{2,}|[xX*]{2,})[_\-\s]*(\d{4})(?:$|[^a-z0-9])/);
  if (maskedMatch?.[1]) return maskedMatch[1].toUpperCase();

  const prefixedMatch = stem.match(/(?:^|[^a-z0-9])[A-Za-z](\d{6,})(?:$|[^a-z0-9])/);
  if (prefixedMatch?.[1]) return prefixedMatch[1].slice(-4).toUpperCase();

  return null;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function isoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseDateCell(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?$/i, '');
  if (!s || /^(--|-|n\/?a|various|multiple|unknown)$/i.test(s)) return null;

  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));

  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) return isoDate(Number(m[3]), Number(m[1]), Number(m[2]));

  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})$/);
  if (m) {
    const yy = Number(m[3]);
    return isoDate(yy >= 70 ? 1900 + yy : 2000 + yy, Number(m[1]), Number(m[2]));
  }

  m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const mon = MONTHS[m[1]!.slice(0, 3).toLowerCase()];
    if (mon) return isoDate(Number(m[3]), mon, Number(m[2]));
  }

  return null;
}

function parseNumberCell(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^(--|-|n\/?a)$/i.test(trimmed)) return null;

  let neg = false;
  let body = trimmed;
  if (body.startsWith('(') && body.endsWith(')')) {
    neg = true;
    body = body.slice(1, -1).trim();
  }
  if (body.endsWith('-')) {
    neg = true;
    body = body.slice(0, -1).trim();
  }
  body = body.replace(/[$,\s+]/g, '');
  if (body.startsWith('-')) {
    neg = !neg;
    body = body.slice(1);
  }
  if (!body || /^--?$/.test(body)) return null;
  const n = Number(body);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

function parseTerm(raw: string | undefined): 'short' | 'long' | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === '--' || s === '-') return null;
  if (s === 'st' || s.startsWith('short')) return 'short';
  if (s === 'lt' || s.startsWith('long')) return 'long';
  return null;
}

function isSummaryOrFooterRow(row: string[], cols: ColumnMap): boolean {
  if (!row.length) return true;
  const first = row[0]?.trim().toLowerCase() ?? '';
  const sym = cols.symbol !== -1 ? row[cols.symbol]?.trim().toLowerCase() ?? '' : '';
  if (/^(?:grand\s+)?(?:sub)?totals?\b/.test(first) || /^(?:grand\s+)?(?:sub)?totals?\b/.test(sym)) return true;
  if (first.startsWith('date downloaded') || first.startsWith('the data and information') || first.startsWith('brokerage services')) {
    return true;
  }
  return false;
}

function extractDateFromText(text: string): string | null {
  const m = text.match(/(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/);
  return m ? parseDateCell(m[1]) : null;
}

function getOrCreateAccountKey(
  rawAccount: string,
  mask: string | null,
  accountKeys: Map<string, string>,
): string {
  const rawGroupId = rawAccount || (mask ? `mask:${mask}` : 'default');
  let accountKey = accountKeys.get(rawGroupId);
  if (!accountKey) {
    accountKey = `csv-${accountKeys.size}`;
    accountKeys.set(rawGroupId, accountKey);
  }
  return accountKey;
}

/** Parses Fidelity, Schwab, Vanguard, E*TRADE, or generic realized-gain/loss CSVs into normalized closed lots. */
export function parseRealizedGainsCsv(csv: string, options?: { filename?: string }): ParsedRealizedGainsCsv {
  const rows = parseCsvRows(csv).filter((r) => r.length > 0);
  if (rows.length === 0) {
    throw new CsvParseError('empty', 'The uploaded CSV file is empty.');
  }

  const header = findHeaderRow(rows);
  if (!header) {
    if (isVanguardActivityCsv(rows)) {
      throw new CsvParseError(
        'activity_only_vanguard',
        "This file looks like a Vanguard Download center (Activity/OFX) export, which doesn't include cost basis or realized gains. In Vanguard, go to Portfolio → Cost Basis → Realized gains/losses, expand each account, and click Download above that account's table (not the top Download center button).",
      );
    }
    throw new CsvParseError(
      'missing_columns',
      "This CSV doesn't include realized gains or cost basis columns (such as Date Sold, Proceeds, Cost Basis, or Gain/Loss). Export your YTD Realized Gain/Loss report from your broker instead of a transaction history or holdings summary.",
    );
  }

  const { rowIndex, broker, cols } = header;
  const fallbackMask =
    cols.account === -1 ? (extractPreambleMask(rows.slice(0, rowIndex)) ?? extractFilenameMask(options?.filename)) : null;
  const accountKeys = new Map<string, string>();
  const lots: ParsedRealizedLot[] = [];
  const years = new Set<number>();
  const warnings: string[] = [];
  const lastLotDateByPair = new Map<string, string>();
  const firstLotDateByPair = new Map<string, string>();
  const datesByPair = new Map<string, Set<string>>();
  const deferredWashRows: Array<{
    pairKey: string;
    lot: Omit<ParsedRealizedLot, 'dateSold'>;
    prevDate: string | null;
    eventDate: string | null;
  }> = [];
  let skippedInvalidRows = 0;

  for (let i = rowIndex + 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (isSummaryOrFooterRow(row, cols)) continue;

    const rawSymbol = cols.symbol !== -1 ? row[cols.symbol] ?? '' : '';
    const rawName = cols.name !== -1 ? row[cols.name]?.trim() || null : null;
    const symbol = normalizeTicker(rawSymbol) || (rawName ? normalizeTicker(rawName) : '');
    const validSymbol = Boolean(symbol && !/^(--|n\/?a)$/i.test(symbol));

    const dateSold = parseDateCell(row[cols.dateSold]);
    if (!dateSold) {
      // Brokers such as Vanguard emit standalone wash-sale adjustment rows with "-" in Date sold
      // and the disallowed loss recovery/adjustment in Short-term/Long-term gain/loss.
      const eventText =
        cols.event !== -1
          ? (row[cols.event] ?? '').trim()
          : row.find((c) => /wash\s*sale/i.test(c))?.trim() ?? '';
      const isWashSaleAdj = /wash\s*sale/i.test(eventText);

      if (isWashSaleAdj && validSymbol) {
        const stRaw = cols.shortTermGain !== -1 ? parseNumberCell(row[cols.shortTermGain]) : null;
        const ltRaw = cols.longTermGain !== -1 ? parseNumberCell(row[cols.longTermGain]) : null;
        const gainRaw = cols.gainLoss !== -1 ? parseNumberCell(row[cols.gainLoss]) : null;
        const term = cols.term !== -1 ? parseTerm(row[cols.term]) : null;
        const washSaleRaw = cols.washSale !== -1 ? parseNumberCell(row[cols.washSale]) : null;

        let shortTermGain = 0;
        let longTermGain = 0;
        let hasAmount = false;
        if (stRaw !== null || ltRaw !== null) {
          shortTermGain = round2(stRaw ?? 0);
          longTermGain = round2(ltRaw ?? 0);
          hasAmount = true;
        } else if (gainRaw !== null) {
          if (term === 'long') longTermGain = round2(gainRaw);
          else shortTermGain = round2(gainRaw);
          hasAmount = true;
        } else if (washSaleRaw !== null) {
          const adj = Math.abs(round2(washSaleRaw));
          if (term === 'long') longTermGain = adj;
          else shortTermGain = adj;
          hasAmount = true;
        }

        if (hasAmount) {
          const rawAccount = cols.account !== -1 ? (row[cols.account] ?? '').replace(/[\t\r\n]+/g, ' ').trim() : '';
          const mask = cols.account !== -1 ? extractMask(rawAccount) : fallbackMask;
          const accountKey = getOrCreateAccountKey(rawAccount, mask, accountKeys);
          const pairKey = `${accountKey}\0${symbol}`;
          const washSaleDisallowed = round2(
            Math.max(Math.abs(washSaleRaw ?? 0), Math.abs(shortTermGain) + Math.abs(longTermGain)),
          );
          const baseLot: Omit<ParsedRealizedLot, 'dateSold'> = {
            accountKey,
            accountMask: mask,
            symbol,
            securityName: rawName,
            quantity: 0,
            dateAcquired: null,
            proceeds: 0,
            costBasis: 0,
            shortTermGain,
            longTermGain,
            washSaleDisallowed,
          };
          deferredWashRows.push({
            pairKey,
            lot: baseLot,
            prevDate: lastLotDateByPair.get(pairKey) ?? null,
            eventDate: extractDateFromText(eventText),
          });
          continue;
        }
      }

      // Once data rows have started, long single-column prose lines are broker footers.
      if (row.length > 2 && row.some((c) => c.trim().length > 0)) skippedInvalidRows++;
      continue;
    }

    if (!validSymbol) {
      skippedInvalidRows++;
      continue;
    }

    const rawAccount = cols.account !== -1 ? (row[cols.account] ?? '').replace(/[\t\r\n]+/g, ' ').trim() : '';
    const mask = cols.account !== -1 ? extractMask(rawAccount) : fallbackMask;
    const accountKey = getOrCreateAccountKey(rawAccount, mask, accountKeys);

    const qtyRaw = cols.quantity !== -1 ? parseNumberCell(row[cols.quantity]) : null;
    const quantity = qtyRaw === null ? 0 : Math.abs(qtyRaw);
    const dateAcquired = cols.dateAcquired !== -1 ? parseDateCell(row[cols.dateAcquired]) : null;

    const proceedsRaw = cols.proceeds !== -1 ? parseNumberCell(row[cols.proceeds]) : null;
    const basisRaw = cols.costBasis !== -1 ? parseNumberCell(row[cols.costBasis]) : null;
    const stRaw = cols.shortTermGain !== -1 ? parseNumberCell(row[cols.shortTermGain]) : null;
    const ltRaw = cols.longTermGain !== -1 ? parseNumberCell(row[cols.longTermGain]) : null;
    const gainRaw = cols.gainLoss !== -1 ? parseNumberCell(row[cols.gainLoss]) : null;
    const term = cols.term !== -1 ? parseTerm(row[cols.term]) : null;
    const washSaleRaw = cols.washSale !== -1 ? parseNumberCell(row[cols.washSale]) : null;
    const washSaleDisallowed = washSaleRaw === null ? 0 : Math.abs(round2(washSaleRaw));

    let shortTermGain = 0;
    let longTermGain = 0;
    if (stRaw !== null || ltRaw !== null) {
      shortTermGain = round2(stRaw ?? 0);
      longTermGain = round2(ltRaw ?? 0);
    } else {
      const totalGain = gainRaw ?? (proceedsRaw !== null && basisRaw !== null ? proceedsRaw - basisRaw + washSaleDisallowed : null);
      if (totalGain === null) {
        skippedInvalidRows++;
        continue;
      }
      const resolvedTerm =
        term ?? (dateAcquired !== null && daysBetween(dateAcquired, dateSold) > 365 ? 'long' : 'short');
      if (resolvedTerm === 'long') longTermGain = round2(totalGain);
      else shortTermGain = round2(totalGain);
    }

    const totalGain = round2(shortTermGain + longTermGain);
    const proceeds = round2(
      proceedsRaw ?? (basisRaw !== null ? basisRaw + totalGain - washSaleDisallowed : 0),
    );
    const costBasis = round2(
      basisRaw ?? (proceedsRaw !== null ? proceedsRaw - totalGain + washSaleDisallowed : 0),
    );

    const year = Number(dateSold.slice(0, 4));
    years.add(year);
    const pairKey = `${accountKey}\0${symbol}`;
    lastLotDateByPair.set(pairKey, dateSold);
    if (!firstLotDateByPair.has(pairKey)) firstLotDateByPair.set(pairKey, dateSold);
    let pairDates = datesByPair.get(pairKey);
    if (!pairDates) {
      pairDates = new Set<string>();
      datesByPair.set(pairKey, pairDates);
    }
    pairDates.add(dateSold);

    lots.push({
      accountKey,
      accountMask: mask,
      symbol,
      securityName: rawName,
      quantity,
      dateAcquired,
      dateSold,
      proceeds,
      costBasis,
      shortTermGain,
      longTermGain,
      washSaleDisallowed,
    });
  }

  for (const deferred of deferredWashRows) {
    const matchingEventDate =
      deferred.eventDate !== null && datesByPair.get(deferred.pairKey)?.has(deferred.eventDate)
        ? deferred.eventDate
        : null;
    const resolvedDate =
      matchingEventDate ??
      deferred.prevDate ??
      firstLotDateByPair.get(deferred.pairKey) ??
      deferred.eventDate;
    if (!resolvedDate) {
      skippedInvalidRows++;
      continue;
    }
    years.add(Number(resolvedDate.slice(0, 4)));
    lots.push({ ...deferred.lot, dateSold: resolvedDate });
  }

  if (lots.length === 0) {
    throw new CsvParseError(
      'no_lots',
      'Found realized-gains headers, but no closed sale lots could be parsed from this file.',
    );
  }
  if (skippedInvalidRows > 0) {
    warnings.push(`Skipped ${skippedInvalidRows} row${skippedInvalidRows === 1 ? '' : 's'} with missing sale date, symbol, or gain amounts.`);
  }

  return {
    broker,
    lots,
    detectedYears: [...years].sort((a, b) => b - a),
    warnings,
  };
}
