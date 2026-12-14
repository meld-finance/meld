import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  claimSimpleFinSetupToken,
  classifyTransaction,
  exchangeSchwabToken,
  isLikelyTransactionOrGhostAccount,
  parseCsv,
  parseFdxPayload,
  parseOfx,
  reconcileTransactions,
  resolveSecurityMetadata,
  syncDirectOfx,
  syncIbkrFlex,
  syncSchwab,
  syncSimpleFin,
  verifyStatementBalance,
  type ConnectorKind,
  type DirectOfxConfig,
  type IbkrFlexConfig,
  type SchwabConfig,
  type SyncEnvelope,
} from '@meld/connect';
import {
  addDays,
  addMonths,
  netCashValue,
  ownedBalance,
  ownedValue,
  type ConnectionSummary,
  type DirectSyncResult,
  type SecurityProfile,
  type StatementImportRequest,
} from '@meld/shared';
import { and, count, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ChatTool } from '../ai/chat-tools';
import type { AIProvider } from '../ai/provider';
import type { Db } from '../db/client';
import {
  accounts,
  balanceSnapshots,
  connections,
  connectSettings,
  holdings,
  institutions,
  investmentTransactions,
  liabilities,
  securities,
  transactions,
  type ConnectionMetadata,
} from '../db/schema';
import { chunk, excluded } from '../db/upsert';
import { decrypt, encrypt } from '../lib/crypto';
import { HttpError } from '../lib/http';
import { computeNetWorth, insuranceCashValues, localDate } from '../lib/networth';
import { evaluateAlerts } from './alerts';
import { categorizeNewRows, loadRules } from './category-rules';
import { loadNetWorth, recordSnapshot } from './overview';

const UNATTENDED_KINDS = new Set<ConnectorKind>(['direct_ofx', 'ibkr_flex', 'schwab', 'simplefin']);

export function canConnectorSyncUnattended(kind: ConnectorKind): boolean {
  return UNATTENDED_KINDS.has(kind);
}

const maskToken = (tok: string) => (tok.length >= 8 ? `••••${tok.slice(-4)}` : '••••');

function constantTimeTokenMatch(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  const a = createHash('sha256').update(candidate).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function getOrCreateConnectTokens(
  db: Db,
  encryptionKey: string,
): Promise<{ webhookToken: string; extensionToken: string; webhookTokenMasked: string; extensionTokenMasked: string }> {
  const existing = await db.query.connectSettings.findFirst({ where: eq(connectSettings.id, 1) });
  if (existing) {
    const webhookToken = decrypt(existing.webhookTokenEnc, encryptionKey);
    const extensionToken = decrypt(existing.extensionTokenEnc, encryptionKey);
    return {
      webhookToken,
      extensionToken,
      webhookTokenMasked: maskToken(webhookToken),
      extensionTokenMasked: maskToken(extensionToken),
    };
  }
  const webhookToken = `meld_wh_${randomBytes(24).toString('base64url')}`;
  const extensionToken = `meld_ext_${randomBytes(24).toString('base64url')}`;
  await db
    .insert(connectSettings)
    .values({
      id: 1,
      webhookTokenEnc: encrypt(webhookToken, encryptionKey),
      extensionTokenEnc: encrypt(extensionToken, encryptionKey),
    })
    .onConflictDoNothing();
  const row = await db.query.connectSettings.findFirst({ where: eq(connectSettings.id, 1) });
  const wh = decrypt(row!.webhookTokenEnc, encryptionKey);
  const ext = decrypt(row!.extensionTokenEnc, encryptionKey);
  return {
    webhookToken: wh,
    extensionToken: ext,
    webhookTokenMasked: maskToken(wh),
    extensionTokenMasked: maskToken(ext),
  };
}

export async function rotateConnectToken(
  db: Db,
  encryptionKey: string,
  kind: 'webhook' | 'extension',
): Promise<string> {
  await getOrCreateConnectTokens(db, encryptionKey);
  const next = `meld_${kind === 'webhook' ? 'wh' : 'ext'}_${randomBytes(24).toString('base64url')}`;
  await db
    .update(connectSettings)
    .set(
      kind === 'webhook'
        ? { webhookTokenEnc: encrypt(next, encryptionKey) }
        : { extensionTokenEnc: encrypt(next, encryptionKey) },
    )
    .where(eq(connectSettings.id, 1));
  return next;
}

export async function verifyScopedConnectToken(
  db: Db,
  encryptionKey: string,
  kind: 'webhook' | 'extension',
  authHeader: string | undefined,
): Promise<boolean> {
  if (!authHeader?.startsWith('Bearer ')) return false;
  const candidate = authHeader.slice('Bearer '.length).trim();
  const tokens = await getOrCreateConnectTokens(db, encryptionKey);
  const expected = kind === 'webhook' ? tokens.webhookToken : tokens.extensionToken;
  return constantTimeTokenMatch(candidate, expected);
}

/** Lists all Meld Direct connections alongside account counts and verification metadata. */
export async function listConnections(db: Db): Promise<ConnectionSummary[]> {
  const rows = await db
    .select({
      id: connections.id,
      kind: connections.kind,
      label: connections.label,
      institutionName: institutions.name,
      status: connections.status,
      lastError: connections.lastError,
      lastSyncedAt: connections.lastSyncedAt,
      metadata: connections.metadata,
      accountCount: count(accounts.id),
    })
    .from(connections)
    .leftJoin(institutions, eq(institutions.id, connections.institutionId))
    .leftJoin(accounts, eq(accounts.connectionId, connections.id))
    .groupBy(connections.id, institutions.name)
    .orderBy(connections.label);

  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    label: r.label,
    institutionName: r.institutionName,
    status: r.status,
    lastError: r.lastError,
    lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
    accountCount: r.accountCount,
    canSyncUnattended: canConnectorSyncUnattended(r.kind),
    statementVerified: r.metadata?.statementVerified ?? null,
    recipeId: r.metadata?.recipeId ?? null,
    loginUrl: r.metadata?.loginUrl ?? null,
  }));
}

async function resolveOrCreateInstitution(
  tx: Db,
  inst: SyncEnvelope['institution'],
): Promise<string | null> {
  if (!inst?.name) return null;
  if (inst.externalId) {
    const byExt = await tx.query.institutions.findFirst({ where: eq(institutions.externalId, inst.externalId) });
    if (byExt) return byExt.id;
  }
  const byName = await tx.query.institutions.findFirst({ where: ilike(institutions.name, inst.name.trim()) });
  if (byName) {
    if (inst.externalId && !byName.externalId) {
      await tx.update(institutions).set({ externalId: inst.externalId }).where(eq(institutions.id, byName.id));
    }
    return byName.id;
  }
  const [inserted] = await tx
    .insert(institutions)
    .values({ externalId: inst.externalId ?? null, name: inst.name.trim() })
    .returning({ id: institutions.id });
  return inserted!.id;
}

export type IngestEnvelopeOptions = {
  connectionId?: string;
  label?: string;
  metadata?: ConnectionMetadata;
  recheckAlerts?: (db: Db) => void;
};

/**
 * Core Universal Ingestion & Multi-Source Reconciliation Pipeline.
 *
 * Converges accounts across channels (e.g., matching an instant Apple Pay or Email Alert swipe for
 * `Chase ••9012` onto an existing `Chase ••9012` Vault/Extension/Statement account), reconciles
 * pending -> posted promotions while carrying user categories & notes, applies user `categoryRules`,
 * updates holdings/securities/liabilities, verifies statement balances, records a Net Worth snapshot,
 * and evaluates alerts.
 */
export async function ingestSyncEnvelope(
  db: Db,
  envelope: SyncEnvelope,
  options: IngestEnvelopeOptions = {},
): Promise<DirectSyncResult> {
  const result = await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Db;
    const institutionId = await resolveOrCreateInstitution(tx, envelope.institution);

    let connectionId = options.connectionId;
    let existingMeta: ConnectionMetadata = {};
    if (connectionId) {
      const conn = await tx.query.connections.findFirst({ where: eq(connections.id, connectionId) });
      if (!conn) throw new HttpError(404, 'Connection not found');
      existingMeta = conn.metadata ?? {};
    } else {
      // Find existing connection for (provider, institutionId) or create a dedicated channel connection
      const existingConn = await tx.query.connections.findFirst({
        where: institutionId
          ? and(eq(connections.kind, envelope.provider), eq(connections.institutionId, institutionId))
          : eq(connections.kind, envelope.provider),
      });
      if (existingConn) {
        connectionId = existingConn.id;
        existingMeta = existingConn.metadata ?? {};
      } else {
        const defaultLabel =
          options.label ??
          `${envelope.institution?.name ?? 'Direct'} (${formatConnectorLabel(envelope.provider)})`;
        const [created] = await tx
          .insert(connections)
          .values({
            kind: envelope.provider,
            institutionId,
            label: defaultLabel,
            status: 'active',
            metadata: options.metadata ?? null,
          })
          .returning({ id: connections.id });
        connectionId = created!.id;
      }
    }

    // 1. Auto-prune previously scraped transaction-row ghost accounts or $0 debit-card artifacts
    // under this institution when re-syncing via Vault or Browser Companion.
    const isAlertOnlyChannel = envelope.provider === 'apple_pay' || envelope.provider === 'email_alert';
    if (!isAlertOnlyChannel && institutionId && (envelope.provider === 'vault' || envelope.provider === 'extension')) {
      const existingInstAccts = await tx
        .select({ id: accounts.id, name: accounts.name, currentBalance: accounts.currentBalance })
        .from(accounts)
        .where(and(eq(accounts.institutionId, institutionId), eq(accounts.source, 'direct')));
      const ghostIds = existingInstAccts
        .filter((a) => isLikelyTransactionOrGhostAccount(a.name, a.currentBalance))
        .map((a) => a.id);
      if (ghostIds.length > 0) {
        await tx.delete(accounts).where(inArray(accounts.id, ghostIds));
      }
    }

    // Resolve or upsert Accounts (matching across channels on institution + mask + type when applicable)
    const accountIdByExternalId = new Map<string, { id: string; type: (typeof envelope.accounts)[number]['type'] }>();

    for (const incomingAcct of envelope.accounts) {
      if (isLikelyTransactionOrGhostAccount(incomingAcct.name, incomingAcct.currentBalance)) continue;
      let existingAcct = await tx.query.accounts.findFirst({
        where: eq(accounts.externalId, incomingAcct.externalId),
      });

      if (!existingAcct && institutionId && incomingAcct.mask) {
        existingAcct = await tx.query.accounts.findFirst({
          where: and(
            eq(accounts.institutionId, institutionId),
            eq(accounts.mask, incomingAcct.mask),
            eq(accounts.type, incomingAcct.type),
          ),
        });
      }

      if (existingAcct) {
        const updates: Record<string, unknown> = {};
        if (incomingAcct.currentBalance !== null && incomingAcct.currentBalance !== undefined) {
          updates.currentBalance = incomingAcct.currentBalance;
        }
        if (incomingAcct.availableBalance !== null && incomingAcct.availableBalance !== undefined) {
          updates.availableBalance = incomingAcct.availableBalance;
        }
        if (incomingAcct.creditLimit !== null && incomingAcct.creditLimit !== undefined) {
          updates.creditLimit = incomingAcct.creditLimit;
        }
        if (!isAlertOnlyChannel) {
          updates.name = incomingAcct.name;
          if (incomingAcct.officialName) updates.officialName = incomingAcct.officialName;
          if (incomingAcct.subtype) updates.subtype = incomingAcct.subtype;
        }
        if (Object.keys(updates).length > 0) {
          await tx.update(accounts).set(updates).where(eq(accounts.id, existingAcct.id));
        }
        accountIdByExternalId.set(incomingAcct.externalId, { id: existingAcct.id, type: existingAcct.type });
      } else {
        const [inserted] = await tx
          .insert(accounts)
          .values({
            source: 'direct',
            connectionId,
            externalId: incomingAcct.externalId,
            institutionId,
            name: incomingAcct.name,
            officialName: incomingAcct.officialName ?? null,
            mask: incomingAcct.mask ?? null,
            type: incomingAcct.type,
            subtype: incomingAcct.subtype ?? null,
            currentBalance: incomingAcct.currentBalance ?? null,
            availableBalance: incomingAcct.availableBalance ?? null,
            creditLimit: incomingAcct.creditLimit ?? null,
            currency: incomingAcct.currency ?? 'USD',
          })
          .returning({ id: accounts.id, type: accounts.type });
        accountIdByExternalId.set(incomingAcct.externalId, { id: inserted!.id, type: inserted!.type });
      }
    }

    // 2. Reconcile & Upsert Transactions per account
    const rules = await loadRules(tx);
    let totalAddedOrUpdated = 0;
    let totalPromoted = 0;
    let totalSkippedAlerts = 0;

    const txnsByAccountExtId = new Map<string, SyncEnvelope['transactions']>();
    for (const t of envelope.transactions) {
      const list = txnsByAccountExtId.get(t.accountExternalId) ?? [];
      list.push(t);
      txnsByAccountExtId.set(t.accountExternalId, list);
    }

    for (const [acctExtId, acctTxns] of txnsByAccountExtId) {
      const resolvedAcct = accountIdByExternalId.get(acctExtId);
      if (!resolvedAcct || acctTxns.length === 0) continue;

      const dates = acctTxns.map((t) => t.date).sort();
      const windowFrom = addDays(dates[0]!, -10);
      const windowTo = addDays(dates[dates.length - 1]!, 10);
      const incomingExtIds = acctTxns.map((t) => t.externalId);

      const existingRows = await tx
        .select({
          id: transactions.id,
          externalId: transactions.externalId,
          fitid: transactions.fitid,
          amount: transactions.amount,
          date: transactions.date,
          authorizedDate: transactions.authorizedDate,
          name: transactions.name,
          merchantName: transactions.merchantName,
          pending: transactions.pending,
          categoryPrimary: transactions.plaidCategoryPrimary,
          category: transactions.category,
          subcategory: transactions.subcategory,
          categoryRuleId: transactions.categoryRuleId,
          categoryVerified: transactions.categoryVerified,
          notes: transactions.notes,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, resolvedAcct.id),
            or(
              and(gte(transactions.date, windowFrom), lte(transactions.date, windowTo)),
              inArray(transactions.externalId, incomingExtIds),
            ),
          ),
        );

      const plan = reconcileTransactions(existingRows, acctTxns);
      totalPromoted += plan.promotions.length;
      totalSkippedAlerts += plan.skippedDuplicateAlerts.length;

      const existingById = new Map(existingRows.map((r) => [r.id, r]));
      const promotionByIncomingExt = new Map(plan.promotions.map((p) => [p.incomingExternalId, p]));

      const rawRows = plan.toUpsert.map((t) => {
        const fallbackClassified =
          !t.categoryPrimary ? classifyTransaction(t.name, t.amount, t.merchantName) : null;
        const row: typeof transactions.$inferInsert = {
          accountId: resolvedAcct.id,
          externalId: t.externalId,
          fitid: t.fitid ?? null,
          amount: t.amount,
          currency: t.currency ?? 'USD',
          date: t.date,
          authorizedDate: t.authorizedDate ?? null,
          name: t.name,
          merchantName: t.merchantName ?? fallbackClassified?.merchantName ?? null,
          plaidCategoryPrimary: t.categoryPrimary ?? fallbackClassified?.categoryPrimary ?? null,
          plaidCategoryDetailed: t.categoryDetailed ?? fallbackClassified?.categoryDetailed ?? null,
          pending: t.pending ?? false,
        };

        const promo = promotionByIncomingExt.get(t.externalId);
        if (promo) {
          const prior = existingById.get(promo.supersededPendingId);
          if (prior) {
            row.category = prior.category;
            row.subcategory = prior.subcategory;
            row.categoryRuleId = prior.categoryRuleId;
            row.categoryVerified = prior.categoryVerified;
            row.notes = prior.notes;
          }
        }
        return row;
      });

      const categorized = categorizeNewRows(rules, rawRows);
      for (const batch of chunk(categorized, 500)) {
        await tx
          .insert(transactions)
          .values(batch)
          .onConflictDoUpdate({
            target: transactions.externalId,
            set: excluded(transactions, [
              'accountId',
              'fitid',
              'amount',
              'currency',
              'date',
              'authorizedDate',
              'name',
              'merchantName',
              'plaidCategoryPrimary',
              'plaidCategoryDetailed',
              'pending',
            ]),
          });
      }
      totalAddedOrUpdated += categorized.length;

      const supersededIds = plan.promotions.map((p) => p.supersededPendingId);
      if (supersededIds.length > 0) {
        await tx.delete(transactions).where(inArray(transactions.id, supersededIds));
      }
    }

    // 3. Securities, Holdings, and Investment Transactions
    const securityIdByExternalId = new Map<string, string>();
    for (const sec of envelope.securities) {
      const resolvedMeta = resolveSecurityMetadata({
        tickerSymbol: sec.tickerSymbol,
        cusip: sec.cusip,
        name: sec.name,
      });
      const effectiveTicker = sec.tickerSymbol ?? resolvedMeta.tickerSymbol;
      const effectiveType = sec.type ?? resolvedMeta.type;
      const offlineProfile = (resolvedMeta.profile as SecurityProfile | null) ?? null;

      let existingSec = await tx.query.securities.findFirst({ where: eq(securities.externalId, sec.externalId) });
      if (!existingSec && effectiveTicker) {
        existingSec = await tx.query.securities.findFirst({ where: eq(securities.tickerSymbol, effectiveTicker) });
      }
      if (existingSec) {
        const shouldSeedProfile = !existingSec.profile && offlineProfile !== null;
        await tx
          .update(securities)
          .set({
            externalId: existingSec.externalId ?? sec.externalId,
            cusip: sec.cusip ?? existingSec.cusip,
            tickerSymbol: effectiveTicker ?? existingSec.tickerSymbol,
            name: sec.name || existingSec.name,
            type: effectiveType ?? existingSec.type,
            closePrice: sec.closePrice ?? existingSec.closePrice,
            closePriceAsOf: sec.closePriceAsOf ?? existingSec.closePriceAsOf,
            ...(shouldSeedProfile ? { profile: offlineProfile, profiledAt: new Date() } : {}),
          })
          .where(eq(securities.id, existingSec.id));
        securityIdByExternalId.set(sec.externalId, existingSec.id);
      } else {
        const [inserted] = await tx
          .insert(securities)
          .values({
            externalId: sec.externalId,
            cusip: sec.cusip ?? null,
            tickerSymbol: effectiveTicker ?? null,
            name: sec.name,
            type: effectiveType ?? null,
            subtype: sec.subtype ?? null,
            closePrice: sec.closePrice ?? null,
            closePriceAsOf: sec.closePriceAsOf ?? null,
            profile: offlineProfile,
            profiledAt: offlineProfile ? new Date() : null,
          })
          .returning({ id: securities.id });
        securityIdByExternalId.set(sec.externalId, inserted!.id);
      }
    }

    let holdingsInserted = 0;
    if (envelope.holdings.length > 0) {
      const affectedInvAcctIds = [
        ...new Set(
          envelope.holdings
            .map((h) => accountIdByExternalId.get(h.accountExternalId)?.id)
            .filter((id): id is string => !!id),
        ),
      ];
      if (affectedInvAcctIds.length > 0) {
        await tx.delete(holdings).where(inArray(holdings.accountId, affectedInvAcctIds));
      }
      const holdingRows = envelope.holdings.flatMap((h) => {
        if (Math.abs(h.quantity) <= 1e-6 && Math.abs(h.institutionValue ?? 0) <= 0.005) return [];
        const acctId = accountIdByExternalId.get(h.accountExternalId)?.id;
        const secId = securityIdByExternalId.get(h.securityExternalId);
        if (!acctId || !secId) return [];
        return [
          {
            accountId: acctId,
            securityId: secId,
            quantity: h.quantity,
            institutionPrice: h.institutionPrice ?? null,
            institutionValue: h.institutionValue ?? null,
            costBasis: h.costBasis ?? null,
            vestedQuantity: h.vestedQuantity ?? null,
            vestedValue: h.vestedValue ?? null,
          },
        ];
      });
      for (const batch of chunk(holdingRows, 500)) {
        await tx.insert(holdings).values(batch);
      }
      holdingsInserted = holdingRows.length;
    }

    let invTxnsCount = 0;
    const invTxnRows = envelope.investmentTransactions.flatMap((it) => {
      const acctId = accountIdByExternalId.get(it.accountExternalId)?.id;
      if (!acctId) return [];
      const secId = it.securityExternalId ? (securityIdByExternalId.get(it.securityExternalId) ?? null) : null;
      return [
        {
          accountId: acctId,
          securityId: secId,
          externalId: it.externalId,
          date: it.date,
          name: it.name,
          type: it.type,
          subtype: it.subtype ?? null,
          quantity: it.quantity ?? null,
          price: it.price ?? null,
          amount: it.amount,
          fees: it.fees ?? null,
        },
      ];
    });
    for (const batch of chunk(invTxnRows, 500)) {
      await tx
        .insert(investmentTransactions)
        .values(batch)
        .onConflictDoUpdate({
          target: investmentTransactions.externalId,
          set: excluded(investmentTransactions, [
            'date',
            'name',
            'type',
            'subtype',
            'quantity',
            'price',
            'amount',
            'fees',
            'securityId',
          ]),
        });
    }
    invTxnsCount = invTxnRows.length;

    // 4. Liabilities
    const liabRows = envelope.liabilities.flatMap((l) => {
      const acctId = accountIdByExternalId.get(l.accountExternalId)?.id;
      if (!acctId) return [];
      return [
        {
          accountId: acctId,
          kind: l.kind,
          interestRatePct: l.interestRatePct ?? null,
          minimumPayment: l.minimumPayment ?? null,
          nextPaymentDueDate: l.nextPaymentDueDate ?? null,
          originationDate: l.originationDate ?? null,
          originationPrincipal: l.originationPrincipal ?? null,
          maturityDate: l.maturityDate ?? null,
          escrowBalance: l.escrowBalance ?? null,
          details: l.lastStatementBalance !== null && l.lastStatementBalance !== undefined
            ? ({ kind: 'credit', aprs: [], lastStatementBalance: l.lastStatementBalance, lastStatementIssueDate: null, lastPaymentAmount: null, lastPaymentDate: null, isOverdue: false } as const)
            : null,
        },
      ];
    });
    if (liabRows.length > 0) {
      await tx
        .insert(liabilities)
        .values(liabRows)
        .onConflictDoUpdate({
          target: liabilities.accountId,
          set: excluded(liabilities, [
            'kind',
            'interestRatePct',
            'minimumPayment',
            'nextPaymentDueDate',
            'originationDate',
            'originationPrincipal',
            'maturityDate',
            'escrowBalance',
          ]),
        });
    }

    // 5. Statement Ground-Truth Balance Verification
    let statementVerified: boolean | null = existingMeta.statementVerified ?? null;
    let statementDiscrepancy: number | null = existingMeta.statementDiscrepancy ?? null;

    for (const check of envelope.statementChecks) {
      const resolvedAcct = accountIdByExternalId.get(check.accountExternalId);
      if (!resolvedAcct) continue;
      const periodTxns = await tx
        .select({
          date: transactions.date,
          amount: transactions.amount,
          pending: transactions.pending,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, resolvedAcct.id),
            gte(transactions.date, check.startDate),
            lte(transactions.date, check.endDate),
          ),
        );
      const ver = verifyStatementBalance(check, resolvedAcct.type, periodTxns);
      if (ver.openingBalance !== null) {
        statementVerified = ver.verified;
        statementDiscrepancy = ver.discrepancy;
      }
    }

    const mergedMeta: ConnectionMetadata = {
      ...existingMeta,
      ...options.metadata,
      statementVerified,
      statementDiscrepancy,
    };

    await tx
      .update(connections)
      .set({
        institutionId: institutionId ?? undefined,
        cursor: envelope.cursor ?? undefined,
        status: 'active',
        lastError: null,
        lastSyncedAt: new Date(),
        metadata: mergedMeta,
      })
      .where(eq(connections.id, connectionId!));

    return {
      connectionId: connectionId!,
      accounts: accountIdByExternalId.size,
      added: totalAddedOrUpdated,
      promoted: totalPromoted,
      skippedAlerts: totalSkippedAlerts,
      holdings: holdingsInserted,
      investmentTransactions: invTxnsCount,
      liabilities: liabRows.length,
      statementVerified,
      statementDiscrepancy,
    };
  });

  await recordSnapshot(db);
  if (result.added > 0 || result.investmentTransactions > 0) {
    await backfillHistoricalSnapshots(db).catch((err) =>
      console.warn(`[snapshots] historical backfill skipped: ${(err as Error).message}`),
    );
  }
  if (options.recheckAlerts) {
    options.recheckAlerts(db);
  } else {
    await evaluateAlerts(db).catch((err) => console.warn(`[alerts] check failed: ${(err as Error).message}`));
  }

  return result;
}

/**
 * Reconstructs historical weekly & milestone (`-30d`, `-6m`, `-12m`) `balanceSnapshots` up to 24
 * months back from today's balances and ingested 2-year transaction/contribution history so Net Worth
 * trajectories and 30-day / 6-month account change badges light up immediately on Day 1.
 *
 * Uses `.onConflictDoNothing()` so snapshots recorded live on prior days are never overwritten.
 */
export async function backfillHistoricalSnapshots(db: Db, today = localDate()): Promise<number> {
  const floorDate = addDays(today, -730);
  const minBackfillCutoff = addDays(today, -7);
  const { accountRows, manualRows, policyRows } = await loadNetWorth(db, { subtractUnvested: true });
  if (accountRows.length === 0) return 0;

  const accountIds = accountRows.map((a) => a.id);
  const [txRows, invFlowRows] = await Promise.all([
    db
      .select({
        accountId: transactions.accountId,
        date: transactions.date,
        amount: transactions.amount,
      })
      .from(transactions)
      .where(
        and(
          inArray(transactions.accountId, accountIds),
          eq(transactions.pending, false),
          gte(transactions.date, floorDate),
          lte(transactions.date, today),
        ),
      ),
    db
      .select({
        accountId: investmentTransactions.accountId,
        date: investmentTransactions.date,
        amount: investmentTransactions.amount,
      })
      .from(investmentTransactions)
      .where(
        and(
          inArray(investmentTransactions.accountId, accountIds),
          eq(investmentTransactions.type, 'cash'),
          inArray(investmentTransactions.subtype, ['contribution', 'withdrawal']),
          gte(investmentTransactions.date, floorDate),
          lte(investmentTransactions.date, today),
        ),
      ),
  ]);

  let earliestDate = today;
  for (const r of txRows) if (r.date < earliestDate) earliestDate = r.date;
  for (const r of invFlowRows) if (r.date < earliestDate) earliestDate = r.date;
  if (earliestDate > minBackfillCutoff) return 0;

  const txByAcct = new Map<string, { date: string; amount: number }[]>();
  for (const r of txRows) {
    const arr = txByAcct.get(r.accountId) ?? [];
    arr.push(r);
    txByAcct.set(r.accountId, arr);
  }
  const invByAcct = new Map<string, { date: string; amount: number }[]>();
  for (const r of invFlowRows) {
    const arr = invByAcct.get(r.accountId) ?? [];
    arr.push({ date: r.date, amount: r.amount ?? 0 });
    invByAcct.set(r.accountId, arr);
  }

  const candidateDates = new Set<string>();
  const milestones = [
    addDays(today, -30),
    addMonths(today, -3),
    addMonths(today, -6),
    addMonths(today, -12),
    addMonths(today, -18),
    addMonths(today, -24),
  ];
  for (const m of milestones) {
    if (m >= floorDate && m <= minBackfillCutoff && m >= addDays(earliestDate, -30)) {
      candidateDates.add(m);
    }
  }
  for (let d = minBackfillCutoff; d >= earliestDate && d >= floorDate; d = addDays(d, -7)) {
    candidateDates.add(d);
  }
  if (candidateDates.size === 0) return 0;

  const cashValues = insuranceCashValues(policyRows);
  const staticManualBalances: [string, number][] = manualRows.map((m) => [m.id, ownedValue(m)]);
  const staticPolicyBalances: [string, number][] = policyRows.flatMap((p) => {
    const v = netCashValue(p);
    return v === null ? [] : [[p.id, v]];
  });

  const rowsToInsert: (typeof balanceSnapshots.$inferInsert)[] = [];
  for (const snapDate of [...candidateDates].sort()) {
    const histAccounts = accountRows.map((a) => {
      if (a.currentBalance === null) return a;
      if (a.type === 'investment') {
        let delta = 0;
        for (const it of invByAcct.get(a.id) ?? []) {
          if (it.date > snapDate) delta += it.amount;
        }
        return { ...a, currentBalance: Math.max(0, Math.round((a.currentBalance + delta) * 100) / 100) };
      }
      let delta = 0;
      for (const t of txByAcct.get(a.id) ?? []) {
        if (t.date > snapDate) delta += t.amount;
      }
      const isDebt = a.type === 'credit' || a.type === 'loan' || a.type === 'mortgage';
      const reconstructed = isDebt
        ? Math.max(0, Math.round((a.currentBalance - delta) * 100) / 100)
        : Math.round((a.currentBalance + delta) * 100) / 100;
      return { ...a, currentBalance: reconstructed };
    });

    const summary = computeNetWorth(histAccounts, manualRows, cashValues);
    const balances: Record<string, number> = Object.fromEntries([
      ...histAccounts.map((a) => [a.id, ownedBalance(a)]),
      ...staticManualBalances,
      ...staticPolicyBalances,
    ]);

    rowsToInsert.push({
      date: snapDate,
      totalAssets: summary.assets,
      totalLiabilities: summary.liabilities,
      netWorth: summary.netWorth,
      breakdown: summary.byType,
      balances,
    });
  }

  for (const batch of chunk(rowsToInsert, 200)) {
    await db.insert(balanceSnapshots).values(batch).onConflictDoNothing({ target: balanceSnapshots.date });
  }
  return rowsToInsert.length;
}

export function formatConnectorLabel(kind: ConnectorKind): string {
  switch (kind) {
    case 'vault':
      return 'Meld Vault';
    case 'extension':
      return 'Browser Companion';
    case 'statement':
      return 'Statement';
    case 'email_alert':
      return 'Email Alerts';
    case 'apple_pay':
      return 'Apple Pay';
    case 'financekit':
      return 'Apple FinanceKit';
    case 'direct_ofx':
      return 'Direct OFX';
    case 'ibkr_flex':
      return 'IBKR Flex';
    case 'schwab':
      return 'Schwab API';
    case 'simplefin':
      return 'SimpleFIN';
    case 'fdx':
      return 'FDX Open Banking';
    case 'plaid':
      return 'Plaid';
  }
}

/** Parses an uploaded or dropped `.ofx`, `.qfx`, `.csv`, or `.fdx` text statement into a `SyncEnvelope`. */
export function parseStatementText(input: StatementImportRequest): SyncEnvelope {
  const ext = input.filename.toLowerCase().split('.').pop() ?? '';
  const trimmed = input.content.trim();
  const format =
    input.format && input.format !== 'auto'
      ? input.format
      : ext === 'ofx' || ext === 'qfx' || /<OFX[\s>]/i.test(trimmed) || /OFXHEADER:/i.test(trimmed)
        ? 'ofx'
        : ext === 'fdx' || ext === 'json' || trimmed.startsWith('{')
          ? 'fdx'
          : 'csv';

  let envelope: SyncEnvelope;
  if (format === 'ofx' || format === 'qfx') {
    envelope = parseOfx(input.content, {
      provider: 'statement',
      institutionName: input.institutionName,
      accountNameHint: input.accountName,
    });
  } else if (format === 'fdx') {
    envelope = parseFdxPayload(JSON.parse(input.content) as Record<string, unknown>, {
      provider: 'statement',
      institutionName: input.institutionName,
    });
  } else {
    envelope = parseCsv(input.content, {
      provider: 'statement',
      institutionName: input.institutionName,
      accountName: input.accountName,
      accountMask: input.accountMask,
      accountType: input.accountType,
      accountSubtype: input.accountSubtype,
      currentBalance: input.closingBalance,
    });
  }

  // Attach user-provided opening/closing statement ground-truth balance check if supplied
  if (
    envelope.accounts.length === 1 &&
    input.openingBalance !== undefined &&
    input.openingBalance !== null &&
    (input.closingBalance !== undefined && input.closingBalance !== null || envelope.statementChecks.length > 0)
  ) {
    const acct = envelope.accounts[0]!;
    if (envelope.statementChecks.length > 0) {
      envelope.statementChecks[0]!.openingBalance = input.openingBalance;
      if (input.closingBalance !== null && input.closingBalance !== undefined) {
        envelope.statementChecks[0]!.closingBalance = input.closingBalance;
      }
    } else if (envelope.transactions.length > 0 && input.closingBalance !== null && input.closingBalance !== undefined) {
      const sortedDates = envelope.transactions.map((t) => t.date).sort();
      envelope.statementChecks.push({
        accountExternalId: acct.externalId,
        startDate: sortedDates[0]!,
        endDate: sortedDates[sortedDates.length - 1]!,
        openingBalance: input.openingBalance,
        closingBalance: input.closingBalance,
      });
    }
  }

  return envelope;
}

/**
 * Extracts structured account balance, transactions, holdings, and loan terms from a bank/card/brokerage
 * PDF statement using the user's configured AIProvider via tool calling.
 */
export async function extractPdfStatementEnvelope(
  ai: AIProvider,
  pdfBuffer: Buffer,
  filename: string,
): Promise<SyncEnvelope> {
  const models = await ai.listChatModels();
  const model = models[0]?.model;
  if (!model) throw new HttpError(503, 'No AI model is available to read statement PDFs.');

  let extracted: SyncEnvelope | null = null;
  await ai.chat({
    model,
    system:
      'Extract all accounts, statement opening/closing balances, posted transactions, investment holdings, and loan APR/minimum payment details from the attached bank, credit card, or brokerage statement PDF. Never return full account numbers—only the last 4 digits in `mask`. Call `record_statement` once with the extracted data. Positive transaction amounts mean money out (purchases/fees/withdrawals); negative amounts mean money in (deposits/payments/refunds).',
    snapshot: '',
    history: [],
    userText: `Extract this statement PDF (${filename}) and call record_statement.`,
    attachments: [
      {
        id: '00000000-0000-0000-0000-000000000001',
        filename,
        mimeType: 'application/pdf',
        sizeBytes: pdfBuffer.byteLength,
        data: pdfBuffer,
      },
    ],
    tools: [
      {
        name: 'record_statement',
        label: () => 'Extracting statement transactions & balances',
        description: 'Records the extracted financial statement data.',
        input: z.object({
          institutionName: z.string(),
          accountName: z.string(),
          mask: z.string().optional().describe('Last 4 digits only'),
          accountType: z.enum(['depository', 'credit', 'investment', 'loan', 'mortgage']),
          accountSubtype: z.string().optional(),
          openingBalance: z.number().optional(),
          closingBalance: z.number(),
          startDate: z.string().optional().describe('YYYY-MM-DD'),
          endDate: z.string().optional().describe('YYYY-MM-DD'),
          interestRatePct: z.number().optional(),
          minimumPayment: z.number().optional(),
          nextPaymentDueDate: z.string().optional().describe('YYYY-MM-DD'),
          transactions: z
            .array(
              z.object({
                date: z.string().describe('YYYY-MM-DD'),
                description: z.string(),
                amount: z.number().describe('Positive = outflow/purchase, Negative = inflow/deposit/payment'),
              }),
            )
            .optional(),
          holdings: z
            .array(
              z.object({
                symbol: z.string().optional(),
                name: z.string(),
                quantity: z.number(),
                price: z.number().optional(),
                value: z.number().optional(),
                costBasis: z.number().optional(),
              }),
            )
            .optional(),
        }),
        run: async (rawInput: unknown) => {
          const d = rawInput as Record<string, unknown>;
          const instName = String(d.institutionName ?? 'Statement Institution').trim();
          const acctName = String(d.accountName ?? 'Statement Account').trim();
          const mask = typeof d.mask === 'string' ? d.mask.replace(/\D/g, '').slice(-4) || null : null;
          const acctType = (['depository', 'credit', 'investment', 'loan', 'mortgage'].includes(String(d.accountType))
            ? String(d.accountType)
            : 'depository') as SyncEnvelope['accounts'][number]['type'];
          const acctExtId = `pdf_acct:${instName.toLowerCase().replace(/\s+/g, '_')}:${mask ?? acctName.toLowerCase().replace(/\s+/g, '_')}`;
          const closingBalance = Number(d.closingBalance ?? 0);
          const openingBalance = typeof d.openingBalance === 'number' ? d.openingBalance : null;

          const rawTxns = Array.isArray(d.transactions) ? (d.transactions as Record<string, unknown>[]) : [];
          const txns = rawTxns.flatMap((t, idx) => {
            const dt = String(t.date ?? '').slice(0, 10);
            const amt = Number(t.amount ?? NaN);
            const desc = String(t.description ?? '').trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || !Number.isFinite(amt) || !desc) return [];
            const classified = classifyTransaction(desc, amt);
            return [
              {
                externalId: `pdf_txn:${acctExtId}:${dt}:${amt.toFixed(2)}:${idx}`,
                accountExternalId: acctExtId,
                amount: Math.round(amt * 100) / 100,
                currency: 'USD',
                date: dt,
                name: desc,
                merchantName: classified.merchantName,
                categoryPrimary: classified.categoryPrimary,
                categoryDetailed: classified.categoryDetailed,
                pending: false,
                rawConfidence: 'exact' as const,
              },
            ];
          });

          const rawHoldings = Array.isArray(d.holdings) ? (d.holdings as Record<string, unknown>[]) : [];
          const secs: SyncEnvelope['securities'] = [];
          const hlds: SyncEnvelope['holdings'] = [];
          for (const h of rawHoldings) {
            const sym = typeof h.symbol === 'string' && h.symbol.trim() ? h.symbol.trim().toUpperCase() : null;
            const nm = String(h.name ?? sym ?? 'Holding').trim();
            const qty = Number(h.quantity ?? 0);
            const secId = `pdf_sec:${sym ?? nm.toLowerCase().replace(/\s+/g, '_')}`;
            secs.push({
              externalId: secId,
              tickerSymbol: sym,
              name: nm,
              type: 'equity',
              closePrice: typeof h.price === 'number' ? h.price : null,
            });
            hlds.push({
              accountExternalId: acctExtId,
              securityExternalId: secId,
              quantity: qty,
              institutionPrice: typeof h.price === 'number' ? h.price : null,
              institutionValue: typeof h.value === 'number' ? h.value : null,
              costBasis: typeof h.costBasis === 'number' ? h.costBasis : null,
            });
          }

          const liabs: SyncEnvelope['liabilities'] = [];
          if ((acctType === 'credit' || acctType === 'loan' || acctType === 'mortgage') && (typeof d.interestRatePct === 'number' || typeof d.minimumPayment === 'number')) {
            liabs.push({
              accountExternalId: acctExtId,
              kind: acctType === 'mortgage' ? 'mortgage' : 'credit',
              interestRatePct: typeof d.interestRatePct === 'number' ? d.interestRatePct : null,
              minimumPayment: typeof d.minimumPayment === 'number' ? d.minimumPayment : null,
              nextPaymentDueDate:
                typeof d.nextPaymentDueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.nextPaymentDueDate)
                  ? d.nextPaymentDueDate
                  : null,
              lastStatementBalance: closingBalance,
            });
          }

          const checks: SyncEnvelope['statementChecks'] = [];
          const startDate = typeof d.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.startDate) ? d.startDate : null;
          const endDate = typeof d.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.endDate) ? d.endDate : null;
          if (startDate && endDate) {
            checks.push({
              accountExternalId: acctExtId,
              startDate,
              endDate,
              openingBalance,
              closingBalance,
            });
          }

          extracted = {
            provider: 'statement',
            institution: { name: instName },
            accounts: [
              {
                externalId: acctExtId,
                name: acctName,
                officialName: acctName,
                mask,
                type: acctType,
                subtype: typeof d.accountSubtype === 'string' ? d.accountSubtype : null,
                currentBalance: closingBalance,
                currency: 'USD',
              },
            ],
            transactions: txns,
            securities: secs,
            holdings: hlds,
            investmentTransactions: [],
            liabilities: liabs,
            statementChecks: checks,
          };
          return { ok: true };
        },
      } as unknown as ChatTool,
    ],
    onEvent: () => {},
  });

  if (!extracted) {
    throw new HttpError(422, 'Could not extract accounts or transactions from that statement PDF.');
  }
  return extracted;
}

const inFlightDirect = new Map<string, Promise<DirectSyncResult>>();

/** Syncs an unattended Direct Connector (`direct_ofx`, `ibkr_flex`, `schwab`, `simplefin`). */
export function syncDirectConnection(
  deps: { db: Db; encryptionKey: string; fetchImpl?: typeof fetch; recheckAlerts?: (db: Db) => void },
  connectionId: string,
): Promise<DirectSyncResult> {
  const existing = inFlightDirect.get(connectionId);
  if (existing) return existing;
  const run = runDirectSync(deps, connectionId).finally(() => inFlightDirect.delete(connectionId));
  inFlightDirect.set(connectionId, run);
  return run;
}

async function runDirectSync(
  {
    db,
    encryptionKey,
    fetchImpl = fetch,
    recheckAlerts,
  }: { db: Db; encryptionKey: string; fetchImpl?: typeof fetch; recheckAlerts?: (db: Db) => void },
  connectionId: string,
): Promise<DirectSyncResult> {
  const conn = await db.query.connections.findFirst({ where: eq(connections.id, connectionId) });
  if (!conn) throw new HttpError(404, 'Connection not found');
  if (!conn.configEnc || !canConnectorSyncUnattended(conn.kind)) {
    throw new HttpError(
      400,
      conn.kind === 'vault'
        ? 'Open this Meld Vault connection to sign in and sync.'
        : 'This connection receives data via statements, push alerts, or the browser companion rather than background polling.',
    );
  }

  const rawConfig = JSON.parse(decrypt(conn.configEnc, encryptionKey)) as Record<string, unknown>;

  try {
    if (conn.kind === 'direct_ofx') {
      const envelope = await syncDirectOfx(rawConfig as unknown as DirectOfxConfig, fetchImpl);
      return await ingestSyncEnvelope(db, envelope, { connectionId: conn.id, recheckAlerts });
    }

    if (conn.kind === 'ibkr_flex') {
      const envelope = await syncIbkrFlex(rawConfig as unknown as IbkrFlexConfig, fetchImpl);
      return await ingestSyncEnvelope(db, envelope, { connectionId: conn.id, recheckAlerts });
    }

    if (conn.kind === 'schwab') {
      const { envelope, tokens } = await syncSchwab(rawConfig as unknown as SchwabConfig, fetchImpl);
      if (tokens) {
        const updatedConfig: SchwabConfig = {
          ...(rawConfig as unknown as SchwabConfig),
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          accessTokenExpiresAt: tokens.expiresAt,
        };
        await db
          .update(connections)
          .set({ configEnc: encrypt(JSON.stringify(updatedConfig), encryptionKey) })
          .where(eq(connections.id, conn.id));
      }
      return await ingestSyncEnvelope(db, envelope, { connectionId: conn.id, recheckAlerts });
    }

    if (conn.kind === 'simplefin') {
      const accessUrl = String(rawConfig.accessUrl ?? '');
      const envelopes = await syncSimpleFin(accessUrl, {}, fetchImpl);
      if (envelopes.length === 0) {
        await db
          .update(connections)
          .set({ status: 'active', lastError: null, lastSyncedAt: new Date() })
          .where(eq(connections.id, conn.id));
        return {
          connectionId: conn.id,
          accounts: 0,
          added: 0,
          promoted: 0,
          skippedAlerts: 0,
          holdings: 0,
          investmentTransactions: 0,
          liabilities: 0,
          statementVerified: null,
          statementDiscrepancy: null,
        };
      }
      // Merge multi-institution SimpleFIN accounts under this SimpleFIN connection
      let totals: DirectSyncResult | undefined;
      for (const env of envelopes) {
        const sub = await ingestSyncEnvelope(db, env, { connectionId: conn.id, recheckAlerts });
        if (totals) {
          totals = {
            ...totals,
            accounts: totals.accounts + sub.accounts,
            added: totals.added + sub.added,
            promoted: totals.promoted + sub.promoted,
            skippedAlerts: totals.skippedAlerts + sub.skippedAlerts,
            holdings: totals.holdings + sub.holdings,
            investmentTransactions: totals.investmentTransactions + sub.investmentTransactions,
            liabilities: totals.liabilities + sub.liabilities,
          };
        } else {
          totals = sub;
        }
      }
      return totals!;
    }

    throw new HttpError(400, `Unsupported unattended connector kind: ${conn.kind}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isAuthErr = /\b(401|403|sign-on rejected|oauth|unauthorized|invalid.*token)\b/i.test(message);
    await db
      .update(connections)
      .set({
        status: isAuthErr ? 'login_required' : 'error',
        lastError: message,
      })
      .where(eq(connections.id, conn.id));
    await evaluateAlerts(db).catch(() => {});
    throw new HttpError(502, message);
  }
}

export async function createDirectConnectionAndSync(
  deps: { db: Db; encryptionKey: string; fetchImpl?: typeof fetch; recheckAlerts?: (db: Db) => void },
  params: {
    kind: Extract<ConnectorKind, 'direct_ofx' | 'ibkr_flex' | 'schwab' | 'simplefin'>;
    label: string;
    institutionName?: string;
    config: Record<string, unknown>;
  },
): Promise<DirectSyncResult> {
  const { db, encryptionKey, fetchImpl = fetch } = deps;
  let finalConfig = { ...params.config };

  if (params.kind === 'simplefin') {
    const raw = String(params.config.tokenOrAccessUrl ?? '').trim();
    const accessUrl = /^https?:\/\//i.test(raw) ? raw : await claimSimpleFinSetupToken(raw, fetchImpl);
    finalConfig = { accessUrl };
  } else if (params.kind === 'schwab' && !params.config.refreshToken && params.config.code) {
    const tokens = await exchangeSchwabToken(
      {
        appKey: String(params.config.appKey),
        appSecret: String(params.config.appSecret),
        grantType: 'authorization_code',
        code: String(params.config.code),
        redirectUri: String(params.config.redirectUri),
      },
      fetchImpl,
    );
    finalConfig = {
      appKey: params.config.appKey,
      appSecret: params.config.appSecret,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessTokenExpiresAt: tokens.expiresAt,
    };
  }

  let institutionId: string | null = null;
  if (params.institutionName) {
    const existingInst = await db.query.institutions.findFirst({
      where: ilike(institutions.name, params.institutionName),
    });
    if (existingInst) {
      institutionId = existingInst.id;
    } else {
      const [inst] = await db
        .insert(institutions)
        .values({ name: params.institutionName })
        .returning({ id: institutions.id });
      institutionId = inst!.id;
    }
  }

  const [created] = await db
    .insert(connections)
    .values({
      kind: params.kind,
      institutionId,
      label: params.label,
      configEnc: encrypt(JSON.stringify(finalConfig), encryptionKey),
      status: 'active',
    })
    .returning({ id: connections.id });

  try {
    return await syncDirectConnection(deps, created!.id);
  } catch (err) {
    // Clean up newly created connection if the very first credential handshake fails so broken rows don't pile up
    await db.delete(connections).where(eq(connections.id, created!.id));
    throw err;
  }
}

/** Background periodic sync for all active unattended Meld Direct connections. */
export async function syncAllDirectConnections(
  deps: { db: Db; encryptionKey: string; fetchImpl?: typeof fetch },
  log: (msg: string) => void,
) {
  const rows = await deps.db
    .select({ id: connections.id, kind: connections.kind })
    .from(connections)
    .where(eq(connections.status, 'active'));

  for (const row of rows) {
    if (!canConnectorSyncUnattended(row.kind)) continue;
    try {
      await syncDirectConnection(deps, row.id);
    } catch (err) {
      log(`Scheduled Meld Direct sync failed for connection ${row.id} (${row.kind}): ${(err as Error).message}`);
    }
  }
}
