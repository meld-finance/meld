import {
  accountDisplayName,
  formatRealizedAccountsSummary,
  fromAccountRef,
  summarizeRealizedSalesByAccount,
  type BrokerCsvFormat,
  type RealizedSaleItem,
  type TaxPlan,
} from '@meld/shared';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Segmented } from '@/components/cashflow/segmented';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { formatDate, formatWholeCurrency, plural } from '@/lib/format';
import { useDeleteRealizedGainsImport } from '@/lib/queries';

const INITIAL_SALES_LIMIT = 8;

export const BROKER_LABELS: Record<BrokerCsvFormat, string> = {
  fidelity: 'Fidelity',
  schwab: 'Schwab',
  vanguard: 'Vanguard',
  etrade: 'E*TRADE',
  generic: 'Broker CSV',
};

const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}${formatWholeCurrency(Math.abs(n))}`;

function formatTermSplit(st: number, lt: number): string {
  const parts: string[] = [];
  if (Math.abs(st) >= 0.5) parts.push(`${signed(st)} ST`);
  if (Math.abs(lt) >= 0.5) parts.push(`${signed(lt)} LT`);
  return parts.length > 0 ? parts.join(' · ') : '$0';
}

function formatShares(q: number): string {
  return q.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function termLabel(s: RealizedSaleItem): string {
  const hasSt = Math.abs(s.shortTerm) >= 0.01;
  const hasLt = Math.abs(s.longTerm) >= 0.01;
  if (hasSt && hasLt) return 'Mixed ST/LT';
  if (hasLt) return 'Long-term';
  if (hasSt) return 'Short-term';
  return 'Even';
}

/** Displays this tax year's realized sales with Verified (CSV) vs. Estimated (avg. cost) status and uploaded CSV batches. */
export function RealizedSalesCard({
  plan,
  onUploadCsv,
}: {
  plan: TaxPlan;
  onUploadCsv: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const deleteImport = useDeleteRealizedGainsImport();
  const [showAll, setShowAll] = useState(false);
  const [filter, setFilter] = useState<'all' | 'estimated' | 'verified'>('all');

  if (plan.realizedSales.length === 0 && plan.realizedImports.length === 0) return null;

  const { verifiedSales, estimatedSales, realizedShortTerm, realizedLongTerm } = plan.detected;
  const override = plan.settings.realizedGainsOverride;
  const activeFilter = verifiedSales > 0 && estimatedSales > 0 ? filter : 'all';

  const verifiedItems = plan.realizedSales.filter((s) => s.source === 'verified');
  const estimatedItems = plan.realizedSales.filter((s) => s.source === 'estimated');
  const filteredSales =
    activeFilter === 'verified' ? verifiedItems : activeFilter === 'estimated' ? estimatedItems : plan.realizedSales;
  const visible = showAll ? filteredSales : filteredSales.slice(0, INITIAL_SALES_LIMIT);

  const verifiedTotal = verifiedItems.reduce((sum, s) => sum + s.gain, 0);
  const verifiedSt = verifiedItems.reduce((sum, s) => sum + s.shortTerm, 0);
  const verifiedLt = verifiedItems.reduce((sum, s) => sum + s.longTerm, 0);
  const estimatedTotal = estimatedItems.reduce((sum, s) => sum + s.gain, 0);
  const estimatedSt = estimatedItems.reduce((sum, s) => sum + s.shortTerm, 0);
  const estimatedLt = estimatedItems.reduce((sum, s) => sum + s.longTerm, 0);
  const estimatedByAccount = summarizeRealizedSalesByAccount(estimatedItems);
  const estimatedAccountsShort = formatRealizedAccountsSummary(estimatedByAccount, 2);
  const estimatedAccountsInline =
    estimatedByAccount.length === 1 ? estimatedByAccount[0]!.label : estimatedAccountsShort;
  const netDetected = realizedShortTerm + realizedLongTerm;

  const subtitle = override
    ? `Manual broker override (${signed(override.shortTerm)} ST, ${signed(override.longTerm)} LT) is active in your tax estimate.`
    : verifiedSales > 0 && estimatedSales === 0
      ? `All ${plural(verifiedSales, 'sale')} verified from uploaded broker CSVs.`
      : verifiedSales > 0
        ? `${verifiedSales} verified from broker CSV · ${estimatedSales} estimated${estimatedAccountsInline ? ` in ${estimatedAccountsInline}` : ' with average cost'}.`
        : `${plural(estimatedSales, 'sale')}${estimatedAccountsInline ? ` in ${estimatedAccountsInline}` : ''} rebuilt from Plaid using average cost.`;

  return (
    <Card
      title={`Realized sales for ${plan.year}`}
      subtitle={subtitle}
      action={<Button label="Upload CSV" variant="secondary" size="small" onPress={onUploadCsv} />}>
      {plan.realizedSales.length > 0 && (
        <View style={styles.summaryStrip}>
          <View style={[styles.summaryBox, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <ThemedText type="small" themeColor="textSecondary">
              Verified (CSV)
            </ThemedText>
            <ThemedText
              type="smallBold"
              style={[styles.num, verifiedSales > 0 ? { color: accents.green.fg } : undefined]}>
              {verifiedSales > 0 ? signed(verifiedTotal) : 'None'}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.summaryNote}>
              {verifiedSales > 0 ? `${plural(verifiedSales, 'sale')} · ${formatTermSplit(verifiedSt, verifiedLt)}` : 'Upload a broker CSV'}
            </ThemedText>
          </View>
          <View style={[styles.summaryBox, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <ThemedText type="small" themeColor="textSecondary">
              Estimated (avg. cost)
            </ThemedText>
            <ThemedText
              type="smallBold"
              style={[styles.num, estimatedSales > 0 ? { color: accents.orange.fg } : undefined]}>
              {estimatedSales > 0 ? signed(estimatedTotal) : '$0'}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.summaryNote}>
              {estimatedSales > 0
                ? `${plural(estimatedSales, 'sale')} · ${formatTermSplit(estimatedSt, estimatedLt)}${plan.detected.basisMismatch ? ' · basis mismatch' : ''}`
                : 'No unverified sales'}
            </ThemedText>
            {estimatedAccountsInline.length > 0 && (
              <ThemedText type="small" themeColor="textSecondary" style={styles.summaryNote} numberOfLines={2}>
                {estimatedAccountsInline}
              </ThemedText>
            )}
          </View>
          <View style={[styles.summaryBox, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <ThemedText type="small" themeColor="textSecondary">
              {override ? 'Using override' : 'Total net'}
            </ThemedText>
            <ThemedText type="smallBold" style={styles.num}>
              {override ? signed(override.shortTerm + override.longTerm) : signed(netDetected)}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.summaryNote}>
              {override
                ? `${signed(override.shortTerm)} ST · ${signed(override.longTerm)} LT`
                : `${signed(realizedShortTerm)} ST · ${signed(realizedLongTerm)} LT`}
            </ThemedText>
          </View>
        </View>
      )}

      {verifiedSales > 0 && estimatedSales > 0 && (
        <View style={styles.filterRow}>
          <Segmented<'all' | 'estimated' | 'verified'>
            scrollable
            size="small"
            options={[
              { value: 'all', label: `All (${plan.realizedSales.length})` },
              { value: 'estimated', label: `Estimated (${estimatedSales})` },
              { value: 'verified', label: `Verified (${verifiedSales})` },
            ]}
            value={activeFilter}
            onChange={(next) => {
              setFilter(next);
              setShowAll(false);
            }}
          />
        </View>
      )}

      <View>
        {visible.map((s, idx) => {
          const accountLabel = accountDisplayName(fromAccountRef(s));
          const isVerified = s.source === 'verified';
          const pillBg = isVerified ? accents.green.bg : accents.orange.bg;
          const pillFg = isVerified ? accents.green.fg : accents.orange.fg;
          const pillLabel = isVerified ? 'Verified' : s.rough ? 'Rough est.' : 'Estimated';
          const detailParts = [
            formatDate(s.date),
            s.quantity !== null ? `${formatShares(s.quantity)} sh` : null,
            `${formatWholeCurrency(s.proceeds)} proceeds`,
            `${formatWholeCurrency(s.costBasis)} ${isVerified ? 'basis' : 'est. basis'}`,
            isVerified && s.lotCount > 1 ? `${s.lotCount} lots` : null,
            isVerified && !s.matchedPlaid ? 'CSV only' : null,
          ].filter(Boolean);

          return (
            <View
              key={`${s.accountId ?? 'unlinked'}|${s.ticker ?? s.name ?? idx}|${s.date}|${s.source}|${idx}`}
              style={[styles.saleRow, { borderTopColor: theme.border }]}>
              <View style={styles.saleMain}>
                <View style={styles.saleTop}>
                  <Tooltip text={`${s.ticker ?? s.name ?? 'Sale'} · ${accountLabel}`} style={styles.saleTitleWrap}>
                    <ThemedText type="small" numberOfLines={1}>
                      <ThemedText type="smallBold">{s.ticker ?? s.name ?? 'Unknown'}</ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {' '}
                        · {accountLabel}
                      </ThemedText>
                    </ThemedText>
                  </Tooltip>
                  <View style={[styles.badge, { backgroundColor: pillBg }]}>
                    <ThemedText type="smallBold" style={[styles.badgeText, { color: pillFg }]}>
                      {pillLabel}
                    </ThemedText>
                  </View>
                </View>
                <ThemedText type="small" themeColor="textSecondary">
                  {detailParts.join(' · ')}
                </ThemedText>
              </View>
              <View style={styles.saleRight}>
                <ThemedText
                  type="smallBold"
                  style={[
                    styles.num,
                    s.gain > 0 ? { color: theme.positive } : s.gain < 0 ? { color: theme.negative } : undefined,
                  ]}>
                  {signed(s.gain)}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {termLabel(s)}
                </ThemedText>
              </View>
            </View>
          );
        })}
      </View>

      {filteredSales.length > INITIAL_SALES_LIMIT && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowAll((prev) => !prev)}
          style={({ hovered, pressed }) => [styles.showAllBtn, hovered && { opacity: 0.8 }, pressed && { opacity: 0.65 }]}>
          <ThemedText type="small" themeColor="tint">
            {showAll ? 'Show fewer' : `Show all ${filteredSales.length} sales`}
          </ThemedText>
        </Pressable>
      )}

      {plan.realizedImports.length > 0 && (
        <View style={[styles.importsSection, { borderTopColor: theme.border }]}>
          <ThemedText type="smallBold">Uploaded CSV files</ThemedText>
          {plan.realizedImports.map((imp) => {
            const mappedAccounts = imp.accounts
              .map((a) =>
                a.accountMask && !a.accountName.includes(a.accountMask)
                  ? `${a.accountName} ••••${a.accountMask}`
                  : a.accountName,
              )
              .join(', ');
            const mappedLabel = mappedAccounts
              ? imp.accounts.some((a) => a.accountId !== null)
                ? `Mapped to ${mappedAccounts}`
                : mappedAccounts
              : '';
            return (
              <View key={imp.id} style={[styles.importRow, { borderTopColor: theme.border }]}>
                <View style={styles.importInfo}>
                  <ThemedText type="smallBold" numberOfLines={1}>
                    {BROKER_LABELS[imp.broker]} · {imp.filename}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {mappedLabel ? `${mappedLabel} · ` : ''}
                    {plural(imp.lotCount, 'lot')} ({plural(imp.saleCount, 'sale')}) · {signed(imp.shortTermGain)} ST,{' '}
                    {signed(imp.longTermGain)} LT · uploaded {formatDate(imp.createdAt.slice(0, 10))}
                  </ThemedText>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${imp.filename}`}
                  disabled={deleteImport.isPending}
                  hitSlop={8}
                  onPress={() => deleteImport.mutate(imp.id)}
                  style={({ hovered, pressed }) => [
                    styles.removeBtn,
                    { borderColor: theme.border, opacity: deleteImport.isPending ? 0.5 : hovered || pressed ? 0.75 : 1 },
                  ]}>
                  <Icon name="trash" size={14} themeColor="negative" />
                </Pressable>
              </View>
            );
          })}
          {deleteImport.isError && (
            <ThemedText type="small" themeColor="negative">
              {deleteImport.error.message}
            </ThemedText>
          )}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  summaryStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  summaryBox: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 155,
    minWidth: 0,
    borderWidth: 1,
    borderRadius: Spacing.two,
    padding: Spacing.two + 2,
    gap: 2,
  },
  summaryNote: {
    fontSize: 12,
    lineHeight: 16,
  },
  filterRow: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  saleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  saleMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  saleTop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.one + 2,
  },
  saleTitleWrap: {
    flexShrink: 1,
    minWidth: 0,
  },
  badge: {
    paddingHorizontal: Spacing.one + 2,
    paddingVertical: 1,
    borderRadius: Spacing.four,
  },
  badgeText: {
    fontSize: 11,
    lineHeight: 15,
  },
  saleRight: {
    alignItems: 'flex-end',
    gap: 1,
  },
  num: {
    fontVariant: ['tabular-nums'],
  },
  showAllBtn: {
    alignSelf: 'flex-start',
    paddingTop: Spacing.one,
  },
  importsSection: {
    gap: Spacing.one,
    paddingTop: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  importRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingTop: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  importInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  removeBtn: {
    padding: Spacing.one + 2,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
});
