import {
  addDays,
  daysBetween,
  EMPTY_TAX_SETTINGS,
  federalTables,
  formatRealizedAccountsSummary,
  householdSelfEmploymentIncome,
  householdW2Income,
  is457bSubtype,
  isK401PretaxSubtype,
  isK401RothSubtype,
  isPretaxRetirementSubtype,
  isTraditionalIraSubtype,
  needsInvestmentSubtypeReview,
  partnerName,
  shiftYears,
  stateName,
  stateTables,
  summarizeRealizedSalesByAccount,
  tableStatus,
  taxTreatment,
  TaxSettings,
  type BrokerCsvFormat,
  type HarvestCandidate,
  type HarvestedSale,
  type HarvestSummary,
  type RealizedGainImportSummary,
  type RealizedGainsImportRequest,
  type RealizedGainsImportResult,
  type RealizedGainsPreview,
  type RealizedGainsPreviewAccount,
  type RealizedGainsPreviewRequest,
  type RealizedSaleItem,
  type SelfEmploymentSource,
  type TaxPlan,
  type WagesSource,
} from '@meld/shared';
import { and, desc, eq, gte, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import {
  accounts,
  holdings,
  institutions,
  investmentTransactions,
  realizedGainImports,
  realizedGainLots,
  securities,
  taxSettings,
  transactions,
} from '../db/schema';
import { chunk } from '../db/upsert';
import { round2 } from '../lib/format';
import { HttpError } from '../lib/http';
import { localDate } from '../lib/networth';
import {
  CsvParseError,
  parseRealizedGainsCsv,
  sanitizeImportFilename,
  tickerMatchKey,
  type ParsedRealizedLot,
} from '../lib/realized-gains-csv';
import {
  annualizeYtd,
  buildChecklist,
  buildSuggestions,
  checklistWithoutEstimate,
  estimateGrossFromTakeHome,
  estimateTax,
  groupVerifiedLots,
  marginalRate,
  matchVerifiedSalesToPlaid,
  projectYear,
  qualifiedShare,
  replayPositions,
  type LotTransaction,
  type SuggestionContext,
  type TaxInputs,
  type VerifiedLotInput,
} from '../lib/tax';
import { getRsuVestEventsForWashSale, getTaxYearEquity } from './equity';
import { effectiveAccountSubtype } from './accounts';
import { EARNINGS, isCash, loadInvestmentTransactions } from './performance';
import { getProfile } from './profile';
import { effectiveSubcategory } from './transactions';

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const EPS = 1e-6;
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
// --- Loading -----------------------------------------------------------------------

const INVESTMENT_INCOME = ['dividend', 'qualified dividend', 'non-qualified dividend', 'short-term capital gain', 'long-term capital gain', 'interest'];
const PAYCHECK = ['INCOME_WAGES', 'INCOME_SALARY'];
const CONTRACTOR = ['INCOME_CONTRACTOR'];
const INTEREST = 'INCOME_INTEREST_EARNED';
/** A deposit bigger than a year's IRA limit is a rollover or transfer, not a contribution. */
const ROLLOVER_OVER = 10_000;

export async function getTaxSettings(db: Db, year: number): Promise<TaxSettings> {
  const row = await db.query.taxSettings.findFirst({ where: eq(taxSettings.year, year) });
  return TaxSettings.parse({ ...EMPTY_TAX_SETTINGS, ...(row?.settings ?? {}) });
}

/** Checklist ticks live beside the settings in the same row, apart from the TaxSettings schema. */
type StoredSettings = TaxSettings & { checklistDone?: string[] };

async function storedSettings(db: Db, year: number): Promise<StoredSettings | null> {
  const row = await db.query.taxSettings.findFirst({ where: eq(taxSettings.year, year) });
  return (row?.settings as StoredSettings | undefined) ?? null;
}

async function writeSettings(db: Db, year: number, settings: StoredSettings) {
  await db
    .insert(taxSettings)
    .values({ year, settings })
    .onConflictDoUpdate({ target: taxSettings.year, set: { settings, updatedAt: new Date() } });
}

export async function saveTaxSettings(db: Db, year: number, settings: TaxSettings): Promise<TaxSettings> {
  const existing = await storedSettings(db, year);
  await writeSettings(db, year, { ...settings, ...(existing?.checklistDone ? { checklistDone: existing.checklistDone } : {}) });
  return getTaxSettings(db, year);
}

export async function getChecklistDone(db: Db, year: number): Promise<string[]> {
  const done = (await storedSettings(db, year))?.checklistDone;
  return Array.isArray(done) ? done.filter((d) => typeof d === 'string') : [];
}

/** Ticks or unticks a checklist item for the year. */
export async function setChecklistDone(db: Db, year: number, id: string, done: boolean): Promise<string[]> {
  const existing = await storedSettings(db, year);
  const ids = new Set(Array.isArray(existing?.checklistDone) ? existing.checklistDone : []);
  if (done) ids.add(id);
  else ids.delete(id);
  const checklistDone = [...ids].sort();
  await writeSettings(db, year, { ...EMPTY_TAX_SETTINGS, ...(existing ?? {}), checklistDone });
  return checklistDone;
}

const BROKER_LABELS: Record<BrokerCsvFormat, string> = {
  fidelity: 'Fidelity',
  schwab: 'Schwab',
  vanguard: 'Vanguard',
  etrade: 'E*TRADE',
  generic: 'Broker',
};

const normMask = (mask: string | null | undefined) => {
  if (!mask) return null;
  const clean = mask.replace(/[^a-zA-Z0-9]/g, '');
  return clean.length >= 4 ? clean.slice(-4).toUpperCase() : null;
};

type InvestmentAccountOption = {
  id: string;
  name: string;
  officialName: string | null;
  institutionName: string | null;
  mask: string | null;
  subtype: string | null;
};

async function loadInvestmentAccountOptions(db: Db): Promise<InvestmentAccountOption[]> {
  const rows = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      officialName: accounts.officialName,
      institutionName: institutions.name,
      mask: accounts.mask,
      subtype: effectiveAccountSubtype,
    })
    .from(accounts)
    .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(and(eq(accounts.hidden, false), eq(accounts.type, 'investment')));
  return rows.filter((a) => taxTreatment(a.subtype) === 'taxable');
}

function parseCsvOrBadRequest(csv: string, filename?: string) {
  try {
    return parseRealizedGainsCsv(csv, { filename });
  } catch (err) {
    if (err instanceof CsvParseError) throw new HttpError(400, err.message);
    throw err;
  }
}

async function loadPlaidSellsForYear(db: Db, accountIds: string[], year: number) {
  if (!accountIds.length) return { txns: [] as LotTransaction[], securityById: new Map<string, { id: string; ticker: string | null; name: string | null; type: string | null }>() };
  const from = addDays(`${year}-01-01`, -7);
  const to = addDays(`${year}-12-31`, 7);
  const txns = await loadInvestmentTransactions(
    db,
    accountIds,
    and(eq(investmentTransactions.type, 'sell'), gte(investmentTransactions.date, from), lte(investmentTransactions.date, to))!,
  );
  const secIds = [...new Set(txns.flatMap((t) => (t.securityId ? [t.securityId] : [])))];
  const secRows = secIds.length
    ? await db
        .select({ id: securities.id, ticker: securities.tickerSymbol, name: securities.name, type: securities.type })
        .from(securities)
        .where(inArray(securities.id, secIds))
    : [];
  const securityById = new Map(secRows.map((s) => [s.id, s]));
  const lotTxns: LotTransaction[] = txns.flatMap((t) => {
    const s = t.securityId ? securityById.get(t.securityId) : undefined;
    return s && !isCash(s) ? [{ ...t, securityId: s.id }] : [];
  });
  return { txns: lotTxns, securityById };
}

function toVerifiedLotInputs(lots: ParsedRealizedLot[], broker: BrokerCsvFormat, accountId: string | null): VerifiedLotInput[] {
  return lots.map((l) => ({
    accountId,
    accountMask: l.accountMask,
    symbol: l.symbol,
    securityName: l.securityName,
    quantity: l.quantity,
    dateSold: l.dateSold,
    proceeds: l.proceeds,
    costBasis: l.costBasis,
    shortTermGain: l.shortTermGain,
    longTermGain: l.longTermGain,
    washSaleDisallowed: l.washSaleDisallowed,
    broker,
  }));
}

/** Parses and previews a broker realized-gain/loss CSV, suggesting account mappings and Plaid sale matches. */
export async function previewRealizedGainsCsv(db: Db, year: number, req: RealizedGainsPreviewRequest): Promise<RealizedGainsPreview> {
  const parsed = parseCsvOrBadRequest(req.csv, req.filename);
  const yearLots = parsed.lots.filter((l) => l.dateSold.startsWith(`${year}-`));
  const skippedOtherYearCount = parsed.lots.length - yearLots.length;
  const availableAccounts = await loadInvestmentAccountOptions(db);
  const accountIds = availableAccounts.map((a) => a.id);

  const [existingLots, { txns: plaidSellTxns, securityById }] = await Promise.all([
    db
      .select({
        accountId: realizedGainLots.accountId,
        accountMask: realizedGainLots.accountMask,
        broker: realizedGainImports.broker,
      })
      .from(realizedGainLots)
      .innerJoin(realizedGainImports, eq(realizedGainImports.id, realizedGainLots.importId))
      .where(eq(realizedGainLots.year, year)),
    loadPlaidSellsForYear(db, accountIds, year),
  ]);

  const txnsByAccount = new Map<string, LotTransaction[]>();
  for (const t of plaidSellTxns) {
    const list = txnsByAccount.get(t.accountId);
    if (list) list.push(t);
    else txnsByAccount.set(t.accountId, [t]);
  }

  const byKey = new Map<string, ParsedRealizedLot[]>();
  for (const lot of yearLots) {
    const list = byKey.get(lot.accountKey);
    if (list) list.push(lot);
    else byKey.set(lot.accountKey, [lot]);
  }

  const usedSuggestedIds = new Set<string>();
  const csvGroups = [...byKey.entries()].map(([accountKey, groupLots]) => ({
    accountKey,
    accountMask: groupLots[0]!.accountMask,
    lots: groupLots,
  }));

  // First pass: suggest accounts by exact last-4 mask; second pass: Plaid sale overlap or single matching broker account.
  const suggestions = new Map<string, { accountId: string | null; reason: string | null }>();
  const brokerHint = parsed.broker === 'generic' ? null : parsed.broker;

  for (const g of csvGroups) {
    if (!g.accountMask) continue;
    const candidates = availableAccounts
      .filter((a) => !usedSuggestedIds.has(a.id) && normMask(a.mask) === g.accountMask)
      .sort((a, b) => {
        const aBroker = brokerHint && a.institutionName?.toLowerCase().includes(brokerHint) ? 1 : 0;
        const bBroker = brokerHint && b.institutionName?.toLowerCase().includes(brokerHint) ? 1 : 0;
        const aTax = taxTreatment(a.subtype) === 'taxable' ? 1 : 0;
        const bTax = taxTreatment(b.subtype) === 'taxable' ? 1 : 0;
        return bBroker - aBroker || bTax - aTax;
      });
    if (candidates[0]) {
      usedSuggestedIds.add(candidates[0].id);
      suggestions.set(g.accountKey, { accountId: candidates[0].id, reason: `Matched mask ••••${g.accountMask}` });
    }
  }

  for (const g of csvGroups) {
    if (suggestions.has(g.accountKey)) continue;
    let best: { id: string; matches: number; score: number } | null = null;
    for (const a of availableAccounts) {
      if (usedSuggestedIds.has(a.id)) continue;
      const acctTxns = txnsByAccount.get(a.id) ?? [];
      const groups = groupVerifiedLots(toVerifiedLotInputs(g.lots, parsed.broker, a.id));
      const matched = acctTxns.length ? matchVerifiedSalesToPlaid(acctTxns, securityById, groups).matchedGroupKeys.size : 0;
      const brokerHit = brokerHint && a.institutionName?.toLowerCase().includes(brokerHint) ? 1 : 0;
      const taxableHit = taxTreatment(a.subtype) === 'taxable' ? 1 : 0;
      const score = matched * 50 + brokerHit * 20 + taxableHit * 5;
      if (matched > 0 && (!best || score > best.score)) best = { id: a.id, matches: matched, score };
    }
    if (best) {
      usedSuggestedIds.add(best.id);
      suggestions.set(g.accountKey, {
        accountId: best.id,
        reason: `Matched ${best.matches} Plaid sale${best.matches === 1 ? '' : 's'}`,
      });
      continue;
    }

    if (brokerHint && csvGroups.length === 1) {
      const brokerTaxable = availableAccounts.filter(
        (a) =>
          !usedSuggestedIds.has(a.id) &&
          taxTreatment(a.subtype) === 'taxable' &&
          a.institutionName?.toLowerCase().includes(brokerHint),
      );
      if (brokerTaxable.length === 1) {
        usedSuggestedIds.add(brokerTaxable[0]!.id);
        suggestions.set(g.accountKey, {
          accountId: brokerTaxable[0]!.id,
          reason: `Only ${BROKER_LABELS[parsed.broker]} taxable account`,
        });
      }
    }
  }

  const previewAccounts: RealizedGainsPreviewAccount[] = csvGroups.map((g) => {
    const sug = suggestions.get(g.accountKey) ?? { accountId: null, reason: null };
    const verifiedGroups = groupVerifiedLots(toVerifiedLotInputs(g.lots, parsed.broker, sug.accountId));
    const acctTxns = sug.accountId ? (txnsByAccount.get(sug.accountId) ?? []) : [];
    const matchedPlaidSales = sug.accountId
      ? matchVerifiedSalesToPlaid(acctTxns, securityById, verifiedGroups).matchedGroupKeys.size
      : 0;
    const replacesExistingLots = existingLots.filter((e) =>
      sug.accountId ? e.accountId === sug.accountId : e.accountId === null && e.broker === parsed.broker && e.accountMask === g.accountMask,
    ).length;

    return {
      accountKey: g.accountKey,
      accountMask: g.accountMask,
      suggestedAccountId: sug.accountId,
      matchReason: sug.reason,
      lotCount: g.lots.length,
      saleCount: verifiedGroups.length,
      matchedPlaidSales,
      proceeds: round2(g.lots.reduce((s, l) => s + l.proceeds, 0)),
      costBasis: round2(g.lots.reduce((s, l) => s + l.costBasis, 0)),
      shortTermGain: round2(g.lots.reduce((s, l) => s + l.shortTermGain, 0)),
      longTermGain: round2(g.lots.reduce((s, l) => s + l.longTermGain, 0)),
      replacesExistingLots,
    };
  });

  const totalWash = round2(yearLots.reduce((s, l) => s + l.washSaleDisallowed, 0));
  const warnings = [...parsed.warnings];
  if (yearLots.length === 0) {
    warnings.push(
      `No closed sales in ${year} were found in this file (found ${parsed.detectedYears.join(', ')}). Switch the tax year on the Tax page or upload a ${year} report.`,
    );
  } else if (skippedOtherYearCount > 0) {
    const others = parsed.detectedYears.filter((y) => y !== year).join(', ');
    warnings.push(`Skipped ${skippedOtherYearCount} row${skippedOtherYearCount === 1 ? '' : 's'} from other tax years (${others}).`);
  }
  if (totalWash > 0) {
    warnings.push(`Includes ${money(totalWash)} of wash-sale disallowed losses (already reflected in the broker's gain/loss figures).`);
  }

  return {
    broker: parsed.broker,
    targetYear: year,
    detectedYears: parsed.detectedYears,
    rowCount: parsed.lots.length,
    skippedOtherYearCount,
    accounts: previewAccounts,
    availableAccounts,
    totals: {
      lotCount: yearLots.length,
      saleCount: previewAccounts.reduce((s, a) => s + a.saleCount, 0),
      proceeds: round2(yearLots.reduce((s, l) => s + l.proceeds, 0)),
      costBasis: round2(yearLots.reduce((s, l) => s + l.costBasis, 0)),
      shortTermGain: round2(yearLots.reduce((s, l) => s + l.shortTermGain, 0)),
      longTermGain: round2(yearLots.reduce((s, l) => s + l.longTermGain, 0)),
      washSaleDisallowed: totalWash,
    },
    warnings,
  };
}

/** Imports a parsed broker realized-gains CSV idempotently, replacing prior lots for the same year + account. */
export async function importRealizedGainsCsv(db: Db, year: number, req: RealizedGainsImportRequest): Promise<RealizedGainsImportResult> {
  const parsed = parseCsvOrBadRequest(req.csv, req.filename);
  const yearLots = parsed.lots.filter((l) => l.dateSold.startsWith(`${year}-`));
  if (yearLots.length === 0) {
    throw new HttpError(400, `No closed sales in ${year} were found in this CSV (found ${parsed.detectedYears.join(', ')}).`);
  }

  const mappedIds = [...new Set(Object.values(req.accountMap).filter((id): id is string => id !== null))];
  if (mappedIds.length > 0) {
    const existingAccounts = await db.select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, mappedIds));
    if (existingAccounts.length !== mappedIds.length) {
      throw new HttpError(400, 'One or more mapped accounts no longer exist.');
    }
  }

  const sanitizedFilename = sanitizeImportFilename(req.filename);
  const resolvedAccountIds = new Set<string>();
  const resolvedUnlinkedMasks = new Set<string | null>();
  for (const lot of yearLots) {
    const mappedId = req.accountMap[lot.accountKey] ?? null;
    if (mappedId) resolvedAccountIds.add(mappedId);
    else resolvedUnlinkedMasks.add(lot.accountMask);
  }

  const importRow = await db.transaction(async (tx) => {
    if (resolvedAccountIds.size > 0) {
      await tx
        .delete(realizedGainLots)
        .where(and(eq(realizedGainLots.year, year), inArray(realizedGainLots.accountId, [...resolvedAccountIds])));
    }
    if (resolvedUnlinkedMasks.size > 0) {
      const brokerImports = await tx
        .select({ id: realizedGainImports.id })
        .from(realizedGainImports)
        .where(and(eq(realizedGainImports.year, year), eq(realizedGainImports.broker, parsed.broker)));
      const brokerImportIds = brokerImports.map((i) => i.id);
      if (brokerImportIds.length > 0) {
        const maskFilters = [...resolvedUnlinkedMasks].map((mask) =>
          mask === null ? isNull(realizedGainLots.accountMask) : eq(realizedGainLots.accountMask, mask),
        );
        await tx
          .delete(realizedGainLots)
          .where(
            and(
              eq(realizedGainLots.year, year),
              isNull(realizedGainLots.accountId),
              inArray(realizedGainLots.importId, brokerImportIds),
              or(...maskFilters),
            ),
          );
      }
    }

    // Drop any previous import batch whose lots were entirely replaced.
    const remainingImportIds = tx
      .selectDistinct({ id: realizedGainLots.importId })
      .from(realizedGainLots)
      .where(eq(realizedGainLots.year, year));
    await tx
      .delete(realizedGainImports)
      .where(and(eq(realizedGainImports.year, year), notInArray(realizedGainImports.id, remainingImportIds)));

    const [created] = await tx
      .insert(realizedGainImports)
      .values({ year, broker: parsed.broker, filename: sanitizedFilename })
      .returning({ id: realizedGainImports.id });

    const lotValues = yearLots.map((l) => {
      const accountId = req.accountMap[l.accountKey] ?? null;
      return {
        importId: created!.id,
        year,
        accountId,
        accountMask: l.accountMask,
        accountLabel: l.accountMask ? `••••${l.accountMask}` : null,
        symbol: l.symbol,
        securityName: l.securityName,
        quantity: l.quantity,
        dateAcquired: l.dateAcquired,
        dateSold: l.dateSold,
        proceeds: l.proceeds,
        costBasis: l.costBasis,
        shortTermGain: l.shortTermGain,
        longTermGain: l.longTermGain,
        washSaleDisallowed: l.washSaleDisallowed,
      };
    });
    for (const batch of chunk(lotValues, 500)) {
      await tx.insert(realizedGainLots).values(batch);
    }
    return created!;
  });

  const verifiedInputs: VerifiedLotInput[] = yearLots.map((l) => ({
    accountId: req.accountMap[l.accountKey] ?? null,
    accountMask: l.accountMask,
    symbol: l.symbol,
    securityName: l.securityName,
    quantity: l.quantity,
    dateSold: l.dateSold,
    proceeds: l.proceeds,
    costBasis: l.costBasis,
    shortTermGain: l.shortTermGain,
    longTermGain: l.longTermGain,
    washSaleDisallowed: l.washSaleDisallowed,
    broker: parsed.broker,
  }));
  const verifiedGroups = groupVerifiedLots(verifiedInputs);
  const linkedAccountIds = [...resolvedAccountIds];
  const { txns: plaidSellTxns, securityById } = await loadPlaidSellsForYear(db, linkedAccountIds, year);
  const matchedPlaidSales = linkedAccountIds.length
    ? matchVerifiedSalesToPlaid(plaidSellTxns, securityById, verifiedGroups).matchedGroupKeys.size
    : 0;

  return {
    importId: importRow.id,
    broker: parsed.broker,
    year,
    lotCount: yearLots.length,
    saleCount: verifiedGroups.length,
    matchedPlaidSales,
    shortTermGain: round2(yearLots.reduce((s, l) => s + l.shortTermGain, 0)),
    longTermGain: round2(yearLots.reduce((s, l) => s + l.longTermGain, 0)),
  };
}

/** Deletes a previously uploaded realized-gains CSV batch and all of its lots. */
export async function deleteRealizedGainsImport(db: Db, importId: string): Promise<void> {
  const deleted = await db
    .delete(realizedGainImports)
    .where(eq(realizedGainImports.id, importId))
    .returning({ id: realizedGainImports.id });
  if (deleted.length === 0) throw new HttpError(404, 'Import not found');
}

function elapsedShare(year: number, today: string): number {
  const now = Number(today.slice(0, 4));
  if (year < now) return 1;
  if (year > now) return 0;
  return clamp01((daysBetween(`${year - 1}-12-31`, today)) / daysBetween(`${year - 1}-12-31`, `${year}-12-31`));
}

export async function getTaxPlan(db: Db, year: number, today = localDate()): Promise<TaxPlan> {
  const elapsed = elapsedShare(year, today);
  const end = `${year}-12-31` < today ? `${year}-12-31` : today;
  const lastYearToDate = shiftYears(end, -1);
  const lastYearStart = `${year - 1}-01-01`;

  const [profile, settings, checklistDone, accountRows] = await Promise.all([
    getProfile(db),
    getTaxSettings(db, year),
    getChecklistDone(db, year),
    db
      .select({
        id: accounts.id,
        name: accounts.name,
        officialName: accounts.officialName,
        institutionName: institutions.name,
        mask: accounts.mask,
        type: accounts.type,
        subtype: effectiveAccountSubtype,
        subtypeOverride: accounts.subtypeOverride,
        balance: accounts.currentBalance,
        share: sql<number>`coalesce(${accounts.ownershipPercent}, 100)::float8 / 100`,
      })
      .from(accounts)
      .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
      .where(eq(accounts.hidden, false)),
  ]);
  const accountById = new Map(accountRows.map((a) => [a.id, a]));
  const unclearAccounts = accountRows
    .filter((a) => a.type === 'investment' && needsInvestmentSubtypeReview(a.subtype, a.subtypeOverride))
    .map((a) => ({
      id: a.id,
      name: a.name,
      officialName: a.officialName,
      institutionName: a.institutionName,
      mask: a.mask,
    }));
  const investmentIds = accountRows.filter((a) => a.type === 'investment').map((a) => a.id);
  const isTaxable = (id: string) => taxTreatment(accountById.get(id)?.subtype ?? null) === 'taxable';

  const [txnRows, holdingRows, bankRows, equity, rsuWashEvents, importRows, verifiedLotRows] = await Promise.all([
    investmentIds.length ? loadInvestmentTransactions(db, investmentIds, lte(investmentTransactions.date, today)) : [],
    investmentIds.length
      ? db
          .select({
            accountId: holdings.accountId,
            securityId: holdings.securityId,
            quantity: holdings.quantity,
            price: holdings.institutionPrice,
            value: holdings.institutionValue,
            costBasis: holdings.costBasis,
            vestedValue: holdings.vestedValue,
          })
          .from(holdings)
          .where(inArray(holdings.accountId, investmentIds))
      : [],
    db
      .select({
        accountId: transactions.accountId,
        date: transactions.date,
        detailed: effectiveSubcategory,
        amount: transactions.amount,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(accounts.hidden, false),
          eq(accounts.type, 'depository'),
          eq(transactions.pending, false),
          gte(transactions.date, lastYearStart),
          lte(transactions.date, end),
          inArray(effectiveSubcategory, [...PAYCHECK, ...CONTRACTOR, INTEREST]),
          // A transaction the user moved out of income doesn't count.
          or(isNull(transactions.category), eq(transactions.category, 'INCOME')),
        ),
      ),
    getTaxYearEquity(db, year, today, profile.state),
    getRsuVestEventsForWashSale(db, today),
    db
      .select({
        id: realizedGainImports.id,
        year: realizedGainImports.year,
        broker: realizedGainImports.broker,
        filename: realizedGainImports.filename,
        createdAt: realizedGainImports.createdAt,
      })
      .from(realizedGainImports)
      .where(eq(realizedGainImports.year, year))
      .orderBy(desc(realizedGainImports.createdAt)),
    db
      .select({
        id: realizedGainLots.id,
        importId: realizedGainLots.importId,
        year: realizedGainLots.year,
        accountId: realizedGainLots.accountId,
        accountMask: realizedGainLots.accountMask,
        symbol: realizedGainLots.symbol,
        securityName: realizedGainLots.securityName,
        quantity: realizedGainLots.quantity,
        dateSold: realizedGainLots.dateSold,
        proceeds: realizedGainLots.proceeds,
        costBasis: realizedGainLots.costBasis,
        shortTermGain: realizedGainLots.shortTermGain,
        longTermGain: realizedGainLots.longTermGain,
        washSaleDisallowed: realizedGainLots.washSaleDisallowed,
        broker: realizedGainImports.broker,
      })
      .from(realizedGainLots)
      .innerJoin(realizedGainImports, eq(realizedGainImports.id, realizedGainLots.importId))
      .where(or(lte(realizedGainLots.dateSold, end), eq(realizedGainLots.year, year))),
  ]);

  const securityIds = [...new Set([...holdingRows.map((h) => h.securityId), ...txnRows.flatMap((t) => (t.securityId ? [t.securityId] : []))])];
  const securityRows = securityIds.length
    ? await db
        .select({ id: securities.id, ticker: securities.tickerSymbol, name: securities.name, type: securities.type, profile: securities.profile })
        .from(securities)
        .where(inArray(securities.id, securityIds))
    : [];
  const securityById = new Map(securityRows.map((s) => [s.id, s]));
  const share = (accountId: string) => accountById.get(accountId)?.share ?? 1;
  const inYear = (d: string) => d.startsWith(String(year)) && d <= end;
  const lastYear = (d: string) => d >= lastYearStart && d < `${year}-01-01`;
  const lastYearSoFar = (d: string) => d >= lastYearStart && d <= lastYearToDate;

  // Income in taxable accounts and bank interest: this year so far, last year to the same day, last year in all.
  const buckets = { interest: [0, 0, 0], ordinary: [0, 0, 0], qualified: [0, 0, 0], longTerm: [0, 0, 0] };
  const add = (bucket: number[], date: string, amount: number) => {
    if (inYear(date)) bucket[0]! += amount;
    if (lastYearSoFar(date)) bucket[1]! += amount;
    if (lastYear(date)) bucket[2]! += amount;
  };
  let hasLastYear = false;
  for (const t of txnRows) {
    if (lastYear(t.date)) hasLastYear = true;
    if (!isTaxable(t.accountId) || !INVESTMENT_INCOME.includes(t.subtype ?? '')) continue;
    const amount = -t.amount * share(t.accountId);
    const s = t.securityId ? securityById.get(t.securityId) : undefined;
    if (t.subtype === 'interest') add(buckets.interest, t.date, amount);
    else if (t.subtype === 'long-term capital gain') add(buckets.longTerm, t.date, amount);
    else if (t.subtype === 'qualified dividend') add(buckets.qualified, t.date, amount);
    else if (t.subtype === 'dividend') {
      const q = qualifiedShare(s?.type ?? null, s?.profile ?? null);
      add(buckets.qualified, t.date, amount * q);
      add(buckets.ordinary, t.date, amount * (1 - q));
    } else add(buckets.ordinary, t.date, amount);
  }
  let paychecks = 0;
  let contractorDeposits = 0;
  for (const r of bankRows) {
    const amount = -r.amount * share(r.accountId);
    if (r.detailed === INTEREST) {
      add(buckets.interest, r.date, amount);
      if (lastYear(r.date)) hasLastYear = true;
    } else if (inYear(r.date)) {
      if (PAYCHECK.includes(r.detailed ?? '')) paychecks += amount;
      else contractorDeposits += amount;
    }
  }
  const project = ([ytd, soFar, total]: number[]) => projectYear(ytd!, soFar!, total!, elapsed, hasLastYear);

  // Realized gains in taxable accounts: broker CSV verified lots matched to Plaid sells, with average-cost fallback.
  const taxableTxns: LotTransaction[] = txnRows.flatMap((t) => {
    const s = t.securityId ? securityById.get(t.securityId) : undefined;
    return isTaxable(t.accountId) && s && !isCash(s) ? [{ ...t, securityId: s.id }] : [];
  });
  const taxableHoldings = holdingRows.filter((h) => isTaxable(h.accountId) && !isCash(securityById.get(h.securityId)));
  const verifiedLotsForReplay = verifiedLotRows.filter(
    (l) => l.dateSold <= end && (l.accountId === null || isTaxable(l.accountId)),
  );
  const verifiedGroups = groupVerifiedLots(verifiedLotsForReplay);
  const { annotatedTxns, unmatchedVerifiedGroups } = matchVerifiedSalesToPlaid(taxableTxns, securityById, verifiedGroups);
  const replays = replayPositions(annotatedTxns, taxableHoldings);

  let realizedShort = 0;
  let realizedLong = 0;
  let realizedRough = false;
  let basisMismatch = false;
  const realizedByKey = new Map<string, RealizedSaleItem>();
  const harvestedByBucket = new Map<
    string,
    {
      accountId: string | null;
      accountName: string;
      accountOfficialName: string | null;
      institutionName: string | null;
      accountMask: string | null;
      ticker: string | null;
      name: string | null;
      date: string;
      proceeds: number;
      cost: number;
      shortTerm: number;
      longTerm: number;
      source: 'verified' | 'estimated';
      rough: boolean;
    }
  >();

  for (const r of replays) {
    const yearSales = r.sales.filter((s) => inYear(s.date));
    if (!yearSales.length) continue;
    // A fund that only ever trades at $1 has no gains to speak of (unless explicitly present in a broker CSV).
    if (yearSales.every((s) => !s.verified && Math.abs(s.proceeds - s.cost) < 0.01)) continue;
    const hasEstimated = yearSales.some((s) => !s.verified);
    if (hasEstimated) {
      realizedRough ||= r.rough;
      basisMismatch ||= r.basisMismatch;
    }
    const acct = accountById.get(r.accountId);
    const sec = securityById.get(r.securityId);
    const k = share(r.accountId);

    for (const s of yearSales) {
      realizedShort += s.shortTerm * k;
      realizedLong += s.longTerm * k;

      const saleKey = `${r.accountId}|${r.securityId}|${s.date}|${s.verified ? 'v' : 'e'}`;
      const existing = realizedByKey.get(saleKey);
      const qtyOwned = Math.round(s.quantity * k * 1e6) / 1e6;
      const proceedsOwned = round2(s.proceeds * k);
      const costOwned = round2(s.cost * k);
      const stOwned = round2(s.shortTerm * k);
      const ltOwned = round2(s.longTerm * k);
      if (existing) {
        existing.quantity = existing.quantity !== null ? Math.round((existing.quantity + qtyOwned) * 1e6) / 1e6 : null;
        existing.proceeds = round2(existing.proceeds + proceedsOwned);
        existing.costBasis = round2(existing.costBasis + costOwned);
        existing.shortTerm = round2(existing.shortTerm + stOwned);
        existing.longTerm = round2(existing.longTerm + ltOwned);
        existing.gain = round2(existing.shortTerm + existing.longTerm);
        existing.lotCount += s.lotCount;
        existing.rough ||= !s.verified && r.rough;
      } else {
        realizedByKey.set(saleKey, {
          accountId: r.accountId,
          accountName: acct?.name ?? 'Account',
          accountOfficialName: acct?.officialName ?? null,
          institutionName: acct?.institutionName ?? null,
          accountMask: acct?.mask ?? null,
          ticker: sec?.ticker ?? null,
          name: sec?.name ?? null,
          date: s.date,
          quantity: qtyOwned > 0 ? qtyOwned : null,
          proceeds: proceedsOwned,
          costBasis: costOwned,
          shortTerm: stOwned,
          longTerm: ltOwned,
          gain: round2(stOwned + ltOwned),
          source: s.verified ? 'verified' : 'estimated',
          matchedPlaid: true,
          broker: s.broker,
          lotCount: s.lotCount,
          rough: !s.verified && r.rough,
        });
      }

      if (s.shortTerm + s.longTerm < -0.01) {
        const key = `${r.accountId}|${r.securityId}|${s.date}|${s.verified ? 'v' : 'e'}`;
        const bucket = harvestedByBucket.get(key) ?? {
          accountId: r.accountId,
          accountName: acct?.name ?? 'Account',
          accountOfficialName: acct?.officialName ?? null,
          institutionName: acct?.institutionName ?? null,
          accountMask: acct?.mask ?? null,
          ticker: sec?.ticker ?? null,
          name: sec?.name ?? null,
          date: s.date,
          proceeds: 0,
          cost: 0,
          shortTerm: 0,
          longTerm: 0,
          source: s.verified ? ('verified' as const) : ('estimated' as const),
          rough: false,
        };
        bucket.proceeds += s.proceeds * k;
        bucket.cost += s.cost * k;
        bucket.shortTerm += s.shortTerm * k;
        bucket.longTerm += s.longTerm * k;
        bucket.rough ||= !s.verified && r.rough;
        harvestedByBucket.set(key, bucket);
      }
    }
  }

  for (const vg of unmatchedVerifiedGroups) {
    if (!inYear(vg.date)) continue;
    const acct = vg.accountId ? accountById.get(vg.accountId) : undefined;
    const k = vg.accountId ? share(vg.accountId) : 1;
    realizedShort += vg.shortTerm * k;
    realizedLong += vg.longTerm * k;

    const accountName =
      acct?.name ?? (vg.accountMask ? `Broker ••••${vg.accountMask}` : `${BROKER_LABELS[vg.broker]} account`);
    const qtyOwned = Math.round(vg.quantity * k * 1e6) / 1e6;
    const proceedsOwned = round2(vg.proceeds * k);
    const costOwned = round2(vg.costBasis * k);
    const stOwned = round2(vg.shortTerm * k);
    const ltOwned = round2(vg.longTerm * k);
    realizedByKey.set(`unmatched|${vg.key}`, {
      accountId: vg.accountId,
      accountName,
      accountOfficialName: acct?.officialName ?? null,
      institutionName: acct?.institutionName ?? null,
      accountMask: acct?.mask ?? vg.accountMask,
      ticker: vg.symbol,
      name: vg.securityName,
      date: vg.date,
      quantity: qtyOwned > 0 ? qtyOwned : null,
      proceeds: proceedsOwned,
      costBasis: costOwned,
      shortTerm: stOwned,
      longTerm: ltOwned,
      gain: round2(stOwned + ltOwned),
      source: 'verified',
      matchedPlaid: false,
      broker: vg.broker,
      lotCount: vg.lotCount,
      rough: false,
    });

    if (vg.shortTerm + vg.longTerm < -0.01) {
      harvestedByBucket.set(`unmatched|${vg.key}`, {
        accountId: vg.accountId,
        accountName,
        accountOfficialName: acct?.officialName ?? null,
        institutionName: acct?.institutionName ?? null,
        accountMask: acct?.mask ?? vg.accountMask,
        ticker: vg.symbol,
        name: vg.securityName,
        date: vg.date,
        proceeds: vg.proceeds * k,
        cost: vg.costBasis * k,
        shortTerm: vg.shortTerm * k,
        longTerm: vg.longTerm * k,
        source: 'verified',
        rough: false,
      });
    }
  }

  const realizedSales: RealizedSaleItem[] = [...realizedByKey.values()].sort(
    (a, b) => b.date.localeCompare(a.date) || Math.abs(b.gain) - Math.abs(a.gain),
  );
  const verifiedSales = realizedSales.filter((s) => s.source === 'verified').length;
  const estimatedSales = realizedSales.filter((s) => s.source === 'estimated').length;
  const sales = realizedSales.length;

  const harvestedSales: HarvestedSale[] = [...harvestedByBucket.values()]
    .map((entry) => {
      const totalGain = entry.shortTerm + entry.longTerm;
      const daysSinceSale = daysBetween(entry.date, today);
      return {
        accountName: entry.accountName,
        accountOfficialName: entry.accountOfficialName,
        institutionName: entry.institutionName,
        accountMask: entry.accountMask,
        ticker: entry.ticker,
        name: entry.name,
        date: entry.date,
        proceeds: round2(entry.proceeds),
        costBasis: round2(entry.cost),
        gain: round2(totalGain),
        shortTermShare: Math.abs(totalGain) > EPS ? round2(Math.abs(entry.shortTerm) / Math.abs(totalGain)) : 0,
        source: entry.source,
        rough: entry.rough,
        rebuyClearDate: daysSinceSale >= 0 && daysSinceSale <= 30 ? addDays(entry.date, 31) : null,
      };
    })
    .filter((s) => s.gain < 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.gain - b.gain);

  const realizedImports: RealizedGainImportSummary[] = importRows.map((imp) => {
    const lotsForImp = verifiedLotRows.filter((l) => l.importId === imp.id);
    const groups = groupVerifiedLots(lotsForImp);
    const byAcct = new Map<string, { accountId: string | null; accountName: string; accountMask: string | null; lotCount: number }>();
    for (const l of lotsForImp) {
      const acct = l.accountId ? accountById.get(l.accountId) : undefined;
      const key = l.accountId ?? `mask:${l.accountMask ?? 'none'}`;
      const accountName =
        acct?.name ?? (l.accountMask ? `Unlinked ••••${l.accountMask}` : `Unlinked ${BROKER_LABELS[imp.broker]} account`);
      const existing = byAcct.get(key);
      if (existing) existing.lotCount += 1;
      else {
        byAcct.set(key, {
          accountId: l.accountId,
          accountName,
          accountMask: acct?.mask ?? l.accountMask,
          lotCount: 1,
        });
      }
    }
    return {
      id: imp.id,
      broker: imp.broker,
      filename: imp.filename,
      createdAt: imp.createdAt.toISOString(),
      lotCount: lotsForImp.length,
      saleCount: groups.length,
      shortTermGain: round2(lotsForImp.reduce((s, l) => s + l.shortTermGain, 0)),
      longTermGain: round2(lotsForImp.reduce((s, l) => s + l.longTermGain, 0)),
      accounts: [...byAcct.values()],
    };
  });

  // Contributions so far this year, by kind of account.
  let k401Contributions = 0;
  let roth401kContributions = 0;
  let k457bContributions = 0;
  let hsaContributions = 0;
  let iraContributions = 0;
  let rothContributions = 0;
  for (const t of txnRows) {
    if (!inYear(t.date) || t.type !== 'cash' || t.amount >= 0) continue;
    const contribution = t.subtype === 'contribution' || (t.subtype === 'deposit' && !EARNINGS.test(t.name));
    if (!contribution) continue;
    const amount = -t.amount * share(t.accountId);
    const subtype = accountById.get(t.accountId)?.subtype?.toLowerCase() ?? '';
    if (isK401PretaxSubtype(subtype)) k401Contributions += amount;
    else if (isK401RothSubtype(subtype)) roth401kContributions += amount;
    else if (is457bSubtype(subtype)) k457bContributions += amount;
    else if (subtype === 'hsa') hsaContributions += amount;
    else if (amount <= ROLLOVER_OVER && isTraditionalIraSubtype(subtype)) iraContributions += amount;
    else if (amount <= ROLLOVER_OVER && subtype === 'roth') rothContributions += amount;
  }
  const subtypes = accountRows.map((a) => ({ ...a, subtype: a.subtype?.toLowerCase() ?? '' }));
  const traditionalIraBalance = subtypes
    .filter((a) => a.subtype === 'ira' || a.subtype === 'sep ira' || a.subtype === 'simple ira')
    .reduce((s, a) => s + (a.balance ?? 0) * a.share, 0);
  const pretaxRetirementBalance = subtypes
    .filter((a) => isPretaxRetirementSubtype(a.subtype))
    .reduce((s, a) => s + (a.balance ?? 0) * a.share, 0);

  // Taxable holdings worth less than they cost.
  const recentBuys = new Map<string, string>();
  for (const t of txnRows) {
    if (t.type !== 'buy' || !t.securityId || daysBetween(t.date, today) > 30) continue;
    const latest = recentBuys.get(t.securityId);
    if (!latest || t.date > latest) recentBuys.set(t.securityId, t.date);
  }
  const rsuRecentVestByTicker = new Map<string, string>();
  const rsuUpcomingVestByTicker = new Map<string, string>();
  for (const ev of rsuWashEvents) {
    if (ev.kind === 'rsu_past') {
      const prev = rsuRecentVestByTicker.get(ev.ticker);
      if (!prev || ev.date > prev) rsuRecentVestByTicker.set(ev.ticker, ev.date);
    } else {
      const prev = rsuUpcomingVestByTicker.get(ev.ticker);
      if (!prev || ev.date < prev) rsuUpcomingVestByTicker.set(ev.ticker, ev.date);
    }
  }
  const rsuZeroBasisTickers = [
    ...new Set(
      taxableHoldings.flatMap((h) => {
        const s = securityById.get(h.securityId);
        const ticker = s?.ticker?.trim().toUpperCase();
        if (!ticker || !equity.tickers.has(ticker)) return [];
        const acctSubtype = accountById.get(h.accountId)?.subtype?.toLowerCase();
        if (h.vestedValue === 0 && acctSubtype === 'stock plan') return [];
        const val = h.vestedValue ?? h.value ?? 0;
        return val > 0 && (h.costBasis === null || h.costBasis <= 0) ? [ticker] : [];
      }),
    ),
  ].sort();

  const lotsByKey = new Map(replays.map((r) => [`${r.accountId}|${r.securityId}`, r.lots]));
  const yearAgo = shiftYears(today, -1);
  const harvest: HarvestCandidate[] = taxableHoldings
    .filter((h) => {
      if (h.quantity <= EPS || h.value === null || h.value <= 0 || h.costBasis === null || h.costBasis <= 0) return false;
      const acctSubtype = accountById.get(h.accountId)?.subtype?.toLowerCase();
      return !(h.vestedValue === 0 && acctSubtype === 'stock plan');
    })
    .map((h) => {
      const s = securityById.get(h.securityId);
      const tickerUpper = s?.ticker?.trim().toUpperCase() ?? null;
      const lots = lotsByKey.get(`${h.accountId}|${h.securityId}`) ?? [];
      const held = lots.reduce((sum, l) => sum + l.qty, 0);
      const recent = lots.filter((l) => l.date !== null && l.date > yearAgo).reduce((sum, l) => sum + l.qty, 0);
      const k = share(h.accountId);
      const acct = accountById.get(h.accountId);
      return {
        accountName: acct?.name ?? 'Account',
        accountOfficialName: acct?.officialName ?? null,
        institutionName: acct?.institutionName ?? null,
        accountMask: acct?.mask ?? null,
        ticker: s?.ticker ?? null,
        name: s?.name ?? null,
        value: round2(h.value! * k),
        costBasis: round2(h.costBasis! * k),
        gain: round2((h.value! - h.costBasis!) * k),
        shortTermShare: held > EPS ? round2(recent / held) : 0,
        recentPurchase: recentBuys.get(h.securityId) ?? null,
        recentVest: tickerUpper ? (rsuRecentVestByTicker.get(tickerUpper) ?? null) : null,
        upcomingVest: tickerUpper ? (rsuUpcomingVestByTicker.get(tickerUpper) ?? null) : null,
      };
    })
    .sort((a, b) => a.gain - b.gain);

  const fed = federalTables(year);
  const k401Accounts = subtypes.filter((a) => isK401PretaxSubtype(a.subtype) || isK401RothSubtype(a.subtype)).length;
  const k457bAccounts = subtypes.filter((a) => is457bSubtype(a.subtype)).length;
  const pace = elapsed >= 1 ? 1 : Math.max(elapsed, 1 / 12);
  const k401Cap = fed.limits.k401 * Math.max(1, k401Accounts) + fed.limits.k401CatchUp60to63;
  const k401Projected = Math.min(k401Contributions / pace, k401Cap);
  const roth401kProjected = Math.min(roth401kContributions / pace, Math.max(0, k401Cap - k401Projected));
  const k457bCap = fed.limits.k401 * Math.max(1, k457bAccounts) + fed.limits.k401CatchUp60to63;
  const k457bProjected = k457bAccounts > 0 ? Math.min(k457bContributions / pace, k457bCap) : 0;

  const projectedPaychecks = annualizeYtd(Math.max(0, paychecks), elapsed);
  const projectedContractorDeposits = annualizeYtd(Math.max(0, contractorDeposits), elapsed);
  const effectivePretax401k = settings.pretax401k ?? k401Projected;
  const effectivePretaxBenefits = settings.pretaxBenefits ?? 0;
  const effectiveHsa = settings.hsaContributions ?? hsaContributions;
  const estimatedGrossWages =
    projectedPaychecks > 0
      ? estimateGrossFromTakeHome({
          annualTakeHome: projectedPaychecks,
          year,
          filingStatus: profile.filingStatus ?? 'single',
          state: profile.state,
          stateFlatRate: settings.stateFlatRate,
          dependents: profile.dependents ?? profile.children.length,
          pretax401k: effectivePretax401k,
          pretaxBenefits: effectivePretaxBenefits,
          hsa: effectiveHsa,
          afterTaxPayroll: roth401kProjected + k457bProjected,
        })
      : 0;

  const detected: TaxPlan['detected'] = {
    paychecks: round2(paychecks),
    projectedPaychecks,
    estimatedGrossWages,
    contractorDeposits: round2(contractorDeposits),
    projectedContractorDeposits,
    interest: round2(buckets.interest[0]!),
    ordinaryDividends: round2(buckets.ordinary[0]!),
    qualifiedDividends: round2(buckets.qualified[0]!),
    capitalGainDistributions: round2(buckets.longTerm[0]!),
    realizedShortTerm: round2(realizedShort),
    realizedLongTerm: round2(realizedLong),
    realizedRough,
    sales,
    verifiedSales,
    estimatedSales,
    basisMismatch,
    k401Contributions: round2(k401Contributions),
    k401Accounts,
    roth401kContributions: round2(roth401kContributions),
    k457bContributions: round2(k457bContributions),
    k457bAccounts,
    hsaContributions: round2(hsaContributions),
    hsaAccount: subtypes.some((a) => a.subtype === 'hsa'),
    iraContributions: round2(iraContributions),
    rothContributions: round2(rothContributions),
    traditionalIraBalance: round2(traditionalIraBalance),
    pretaxRetirementBalance: round2(pretaxRetirementBalance),
    has529: subtypes.some((a) => a.subtype === '529'),
    rsuVestedYtd: equity.vestedYtd,
    rsuScheduledRemaining: equity.scheduledRemaining,
    rsuWithheldYtd: equity.withheldIncomeTaxYtd,
    rsuProjectedWithholdingRemaining: equity.projectedIncomeTaxWithholdingRemaining,
    rsuWithholdingGap: 0,
    rsuZeroBasisTickers,
  };

  const hasPartner = profile.partner !== null;
  const includePartner = hasPartner && profile.filingStatus !== 'married_separate';
  const profileWages = includePartner ? householdW2Income(profile) : profile.annualGrossIncome;
  const profileSelfEmployment = includePartner
    ? householdSelfEmploymentIncome(profile)
    : (profile.annualSelfEmploymentIncome ?? null);

  const hasPerPartnerWages =
    includePartner && (settings.yourWagesOverride !== null || settings.partnerWagesOverride !== null);
  const yourEffectiveWagesOverride = !includePartner ? (settings.yourWagesOverride ?? settings.wagesOverride) : null;

  let wagesSource: WagesSource;
  let resolvedWagesGross: number;
  if (hasPerPartnerWages) {
    const yourWages = settings.yourWagesOverride ?? profile.annualGrossIncome ?? 0;
    const partnerWages = settings.partnerWagesOverride ?? profile.partner!.annualGrossIncome ?? 0;
    resolvedWagesGross = round2(yourWages + partnerWages);
    wagesSource = 'override';
  } else if (includePartner && settings.wagesOverride !== null) {
    resolvedWagesGross = settings.wagesOverride;
    wagesSource = 'override';
  } else if (!includePartner && yourEffectiveWagesOverride !== null) {
    resolvedWagesGross = yourEffectiveWagesOverride;
    wagesSource = 'override';
  } else if (profileWages !== null) {
    resolvedWagesGross = profileWages;
    wagesSource = 'profile';
  } else if (estimatedGrossWages > 0) {
    resolvedWagesGross = estimatedGrossWages;
    wagesSource = 'estimated';
  } else {
    resolvedWagesGross = 0;
    wagesSource = 'none';
  }

  const hasPerPartnerSe =
    includePartner && (settings.yourSelfEmploymentIncome !== null || settings.partnerSelfEmploymentIncome !== null);
  const yourEffectiveSeOverride = !includePartner ? (settings.yourSelfEmploymentIncome ?? settings.selfEmploymentIncome) : null;

  let selfEmploymentSource: SelfEmploymentSource;
  let resolvedSelfEmployment: number;
  if (hasPerPartnerSe) {
    const yourSe = settings.yourSelfEmploymentIncome ?? profile.annualSelfEmploymentIncome ?? 0;
    const partnerSe = settings.partnerSelfEmploymentIncome ?? profile.partner!.annualSelfEmploymentIncome ?? 0;
    resolvedSelfEmployment = round2(yourSe + partnerSe);
    selfEmploymentSource = 'override';
  } else if (includePartner && settings.selfEmploymentIncome !== null) {
    resolvedSelfEmployment = settings.selfEmploymentIncome;
    selfEmploymentSource = 'override';
  } else if (!includePartner && yourEffectiveSeOverride !== null) {
    resolvedSelfEmployment = yourEffectiveSeOverride;
    selfEmploymentSource = 'override';
  } else if (profileSelfEmployment !== null) {
    resolvedSelfEmployment = profileSelfEmployment;
    selfEmploymentSource = 'profile';
  } else {
    resolvedSelfEmployment = 0;
    selfEmploymentSource = 'none';
  }

  const equityRsuTotal = round2(equity.vestedYtd + equity.scheduledRemaining);
  const additionalRsu = settings.additionalRsuIncome ?? 0;
  const rsuTotal = round2(equityRsuTotal + additionalRsu);
  const hasIncome =
    wagesSource !== 'none' ||
    selfEmploymentSource !== 'none' ||
    rsuTotal > 0 ||
    (settings.otherIncome ?? 0) > 0;
  const missing: TaxPlan['missing'] = [];
  if (!profile.filingStatus) missing.push('filingStatus');
  if (!hasIncome) missing.push('income');

  const incomeSources: TaxPlan['incomeSources'] = {
    wages: wagesSource,
    selfEmployment: selfEmploymentSource,
    profileWages,
    profileSelfEmployment,
    includePartner,
    hasPartner,
    partnerName: profile.partner ? partnerName(profile.partner) : null,
    yourProfileWages: profile.annualGrossIncome,
    partnerProfileWages: profile.partner?.annualGrossIncome ?? null,
    yourProfileSelfEmployment: profile.annualSelfEmploymentIncome ?? null,
    partnerProfileSelfEmployment: profile.partner?.annualSelfEmploymentIncome ?? null,
    resolvedWagesGross,
  };

  const annualDeductionLimit = profile.filingStatus && tableStatus(profile.filingStatus) === 'married_separate' ? 1_500 : 3_000;
  const harvestedLossesYtd = round2(harvestedSales.reduce((sum, s) => sum + Math.max(0, -s.gain), 0));
  const effectiveShortTerm = settings.realizedGainsOverride?.shortTerm ?? realizedShort;
  const effectiveLongTerm = (settings.realizedGainsOverride?.longTerm ?? realizedLong) + project(buckets.longTerm);
  const netRealizedGainsYtd = round2(effectiveShortTerm + effectiveLongTerm);
  const priorCarryforward = round2(
    (settings.capitalLossCarryforward?.shortTerm ?? 0) + (settings.capitalLossCarryforward?.longTerm ?? 0),
  );
  const netCapitalPosition = round2(netRealizedGainsYtd - priorCarryforward);
  const harvestSummary: HarvestSummary = {
    annualDeductionLimit,
    harvestedLossesYtd,
    netRealizedGainsYtd,
    priorCarryforward,
    netCapitalPosition,
    remainingForThisYear: Math.max(0, round2(netCapitalPosition + annualDeductionLimit)),
    ordinaryDeductionUsed: round2(Math.min(annualDeductionLimit, Math.max(0, -netCapitalPosition))),
    carryforwardToNextYear: Math.max(0, round2(-netCapitalPosition - annualDeductionLimit)),
    usingBrokerOverride: settings.realizedGainsOverride !== null,
    verifiedByCsv: verifiedSales > 0 && estimatedSales === 0 && settings.realizedGainsOverride === null,
  };

  const plan: TaxPlan = {
    year,
    asOf: today,
    elapsed: round2(elapsed),
    federalTablesYear: fed.year === year ? null : fed.year,
    filingStatus: profile.filingStatus,
    missing,
    settings,
    detected,
    incomeSources,
    unclearAccounts,
    income: null,
    federal: null,
    state: null,
    totalTax: null,
    effectiveRate: null,
    marginalRate: null,
    balanceDue: null,
    harvest: harvest.filter((h) => h.gain < 0),
    harvestedSales,
    harvestSummary,
    realizedSales,
    realizedImports,
    suggestions: [],
    checklist: [],
    notes: [],
    calcInputs: null,
  };
  const ageAtYearEnd = profile.birthYear ? year - profile.birthYear : null;
  if (!profile.filingStatus || !hasIncome) {
    return {
      ...plan,
      checklist: checklistWithoutEstimate(
        year,
        today,
        ageAtYearEnd,
        detected.pretaxRetirementBalance || detected.traditionalIraBalance,
        profile.employerBenefits,
        new Set(checklistDone),
        profile.birthYear,
      ),
    };
  }

  const inputs: TaxInputs = {
    year,
    filingStatus: profile.filingStatus,
    state: profile.state,
    childrenUnder17: profile.children.filter((c) => year - c.birthYear < 17).length,
    dependents: profile.dependents ?? profile.children.length,
    wagesGross: resolvedWagesGross,
    rsuVesting: rsuTotal,
    selfEmployment: resolvedSelfEmployment,
    otherIncome: settings.otherIncome ?? 0,
    pretax401k: effectivePretax401k,
    pretaxBenefits: effectivePretaxBenefits,
    hsa: effectiveHsa,
    iraDeduction: 0,
    selfEmployedRetirement: 0,
    interest: project(buckets.interest),
    ordinaryDividends: project(buckets.ordinary),
    qualifiedDividends: project(buckets.qualified),
    shortTermGains: (settings.realizedGainsOverride?.shortTerm ?? realizedShort),
    longTermGains: (settings.realizedGainsOverride?.longTerm ?? realizedLong) + project(buckets.longTerm),
    shortTermLossCarryforward: settings.capitalLossCarryforward?.shortTerm ?? 0,
    longTermLossCarryforward: settings.capitalLossCarryforward?.longTerm ?? 0,
    propertyTax: settings.propertyTax ?? 0,
    otherItemized: settings.otherItemized ?? 0,
    stateFlatRate: settings.stateFlatRate,
  };
  const base = estimateTax(inputs);
  const marginal = marginalRate(inputs, base);

  if (equityRsuTotal > 0) {
    const taxWithoutEquityRsus = estimateTax({
      ...inputs,
      rsuVesting: additionalRsu,
    }).total;
    const rsuTaxOwed = Math.max(0, base.total - taxWithoutEquityRsus);
    const rsuWithheldTotal = equity.withheldIncomeTaxYtd + equity.projectedIncomeTaxWithholdingRemaining;
    detected.rsuWithholdingGap = round2(Math.max(0, rsuTaxOwed - rsuWithheldTotal));
  }

  // Withholding: either projected to year-end at the current pace (adjusting for lumpy Equity RSU vests)
  // or taken directly as a full-year / final figure (e.g., after leaving a job mid-year).
  const hasWithholding = settings.federalWithheld !== null || settings.stateWithheld !== null;
  const enteredWithheld = (settings.federalWithheld ?? 0) + (settings.stateWithheld ?? 0);
  const withheld = !hasWithholding
    ? null
    : settings.withholdingMode === 'full_year' || elapsed >= 1
      ? enteredWithheld
      : equityRsuTotal > 0
        ? (() => {
            const steadyYtd = Math.max(0, enteredWithheld - equity.withheldIncomeTaxYtd);
            return steadyYtd / Math.max(elapsed, 0.01) + equity.withheldIncomeTaxYtd + equity.projectedIncomeTaxWithholdingRemaining;
          })()
        : enteredWithheld / Math.max(elapsed, 0.01);
  const balanceDue =
    withheld === null ? null : round2(base.total - withheld - (settings.federalEstimatedPayments ?? 0) - (settings.stateEstimatedPayments ?? 0));

  const notes: string[] = [];
  if (fed.year !== year) notes.push(`Federal figures use ${fed.year} brackets and limits; Meld doesn't have ${year}'s yet.`);
  if (base.state?.tablesYear) notes.push(`${base.state.state} figures use ${base.state.tablesYear} brackets; ${year}'s haven't been published.`);
  if (!profile.state) notes.push('Add your US state in Plan → Profile to include state income tax.');
  else if (!base.state) notes.push(`Meld has no tables for ${profile.state}; enter a custom state rate in Tax inputs to include it.`);
  else if (settings.stateFlatRate === null) {
    if (profile.state === 'WA') {
      notes.push(
        'Washington has no tax on wages, though long-term capital gains above $290,000 ($278,000 in 2025) face a 7%–9.9% state capital gains tax (not modeled here).',
      );
    } else if (stateTables(profile.state, year)?.localTaxNote) {
      notes.push(
        'State estimate excludes local or city income taxes (such as NYC, county, or municipal taxes). Enter a custom combined rate in Tax inputs if they apply to you.',
      );
    }
    if (stateTables(profile.state, year)?.hsaTaxable && inputs.hsa > 0) {
      notes.push(`${stateName(profile.state) ?? profile.state} does not deduct HSA contributions, so they are added back to state taxable income.`);
    }
    if (base.state.capitalLossAddedBack > 0) {
      notes.push(
        `${stateName(profile.state) ?? profile.state} does not allow net capital losses to offset ordinary income or prior-year capital loss carryforwards, so ${money(base.state.capitalLossAddedBack)} is added back to state taxable income.`,
      );
    }
  }
  if (wagesSource === 'estimated') {
    notes.push(
      `W-2 wages (${money(resolvedWagesGross)}) are estimated from ${money(detected.paychecks)} in net paycheck deposits so far${
        elapsed < 1 ? ` (${money(detected.projectedPaychecks)}/yr pace)` : ''
      }, plus estimated taxes${inputs.pretax401k > 0 ? ', 401(k)' : ''}${
        (inputs.pretaxBenefits ?? 0) > 0 ? ', pre-tax benefits' : ''
      }${
        inputs.hsa > 0 ? ', HSA' : ''
      } — health premiums and other payroll deductions aren't visible, so enter your gross pay in Cash Flow → Income or Tax inputs for an exact figure.`,
    );
  }
  if (equityRsuTotal > 0 && additionalRsu > 0) {
    notes.push(
      `RSU vesting (${money(rsuTotal)}: ${money(equityRsuTotal)} from Equity + ${money(additionalRsu)} entered in Tax inputs) is added on top of your W-2 cash pay.`,
    );
  } else if (equityRsuTotal > 0) {
    notes.push(`RSU vesting (${money(equityRsuTotal)}) from Equity is added on top of your W-2 cash pay.`);
  } else if (additionalRsu > 0) {
    notes.push(`Other vested RSUs (${money(additionalRsu)}) from Tax inputs are added on top of your W-2 cash pay.`);
  }
  if (hasWithholding && settings.withholdingMode === 'full_year' && elapsed < 1) {
    notes.push('Entered federal and state withholding is treated as your full-year total (not projected from YTD pace).');
  }
  if (detected.contractorDeposits > 0 && resolvedSelfEmployment === 0) {
    notes.push(
      `${money(detected.contractorDeposits)} in contractor deposits (${money(
        detected.projectedContractorDeposits,
      )}/yr pace) weren't added automatically because Schedule C business expenses aren't visible — click "Use detected" or enter net profit in Cash Flow → Income or Tax inputs.`,
    );
  }
  if (elapsed < 1) notes.push('Dividends, interest and fund distributions are this year so far plus what came in over the rest of last year.');
  if (!settings.realizedGainsOverride && sales) {
    const estAccounts = summarizeRealizedSalesByAccount(realizedSales.filter((s) => s.source === 'estimated'));
    const estAccountsText = estAccounts.length === 1 ? estAccounts[0]!.label : formatRealizedAccountsSummary(estAccounts);
    const estWhere = estAccountsText ? ` in ${estAccountsText}` : '';
    if (estimatedSales === 0) {
      notes.push(
        `Realized gains come from ${verifiedSales} broker-verified sale${verifiedSales === 1 ? '' : 's'} imported via CSV.`,
      );
    } else if (verifiedSales > 0) {
      notes.push(
        `${verifiedSales} sale${verifiedSales === 1 ? '' : 's'} verified from broker CSV; ${estimatedSales} remaining sale${estimatedSales === 1 ? '' : 's'}${estWhere} estimated with average cost${
          realizedRough || basisMismatch ? ' (cost basis mismatch or incomplete history)' : ''
        }. Upload an updated CSV or enter broker totals in Tax inputs for exact figures.`,
      );
    } else {
      notes.push(
        `Realized gains are rebuilt from ${sales} sale${sales === 1 ? '' : 's'}${estWhere} using average cost${
          basisMismatch
            ? ', and your broker’s current holding cost basis does not match average cost (specific lots were likely sold)'
            : realizedRough
              ? ', and some transactions didn’t add up, so treat them as rough'
              : ''
        }. Upload a broker realized-gains CSV or enter their figures in Tax inputs to replace Meld's estimate.`,
      );
    }
  }
  if (base.income.capitalLossCarryforward > 0) {
    const lossLimit = tableStatus(profile.filingStatus) === 'married_separate' ? 1_500 : 3_000;
    const parts = [
      base.income.shortTermLossCarryforwardOut > 0 ? `${money(base.income.shortTermLossCarryforwardOut)} short-term` : null,
      base.income.longTermLossCarryforwardOut > 0 ? `${money(base.income.longTermLossCarryforwardOut)} long-term` : null,
    ].filter(Boolean);
    notes.push(
      `Net capital losses exceed the ${money(lossLimit)} annual deduction against ordinary income; ${money(base.income.capitalLossCarryforward)}${parts.length ? ` (${parts.join(', ')})` : ''} carries forward to ${year + 1}.`,
    );
  }
  if (settings.pretax401k === null && k401Contributions > 0) {
    notes.push('401(k) deferrals are projected from contributions reported so far, which may include employer money.');
  }
  if (inputs.selfEmployment > 0) notes.push('Self-employment tax assumes the earner has no other wages above the Social Security limit.');

  const suggestionContext: SuggestionContext = {
    inputs,
    base,
    marginal,
    settings,
    detected,
    harvest: plan.harvest,
    age: ageAtYearEnd,
    birthYear: profile.birthYear,
    balanceDue,
  };
  const suggestions = buildSuggestions(suggestionContext);
  return {
    ...plan,
    income: base.income,
    federal: base.federal,
    state: base.state,
    totalTax: base.total,
    effectiveRate: round2(base.effectiveRate * 10_000) / 10_000,
    marginalRate: round2(marginal * 10_000) / 10_000,
    balanceDue,
    suggestions,
    checklist: buildChecklist({
      ...suggestionContext,
      suggestions,
      today,
      done: new Set(checklistDone),
      employerBenefits: profile.employerBenefits,
    }),
    notes,
    calcInputs: {
      ...inputs,
      rsuVesting: rsuTotal,
      pretaxBenefits: effectivePretaxBenefits,
      shortTermLossCarryforward: inputs.shortTermLossCarryforward ?? 0,
      longTermLossCarryforward: inputs.longTermLossCarryforward ?? 0,
    },
  };
}

