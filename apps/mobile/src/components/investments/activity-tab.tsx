import {
  accountDisplayName,
  accountTitle,
  fromAccountRef,
  type InvestmentActivityKind,
  type InvestmentsSummary,
  type InvestmentTransaction,
} from '@meld/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { Dropdown } from '@/components/dropdown';
import { Icon } from '@/components/icon';
import type { Tip } from '@/components/info-tip';
import { TabHeading } from '@/components/investments/common';
import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { Spacing, type Accent } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/hooks/use-theme';
import { useContentWidth } from '@/lib/chat-panel';
import { formatCurrency, formatDate } from '@/lib/format';
import { useAccounts, useInvestmentTransactions } from '@/lib/queries';

const ALL = 'all';
const TABLE_MIN_WIDTH = 860;
const quantityFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const thisYear = new Date().getFullYear();

const KINDS: { value: InvestmentActivityKind; label: string }[] = [
  { value: 'trades', label: 'Trades' },
  { value: 'buys', label: 'Buys' },
  { value: 'sells', label: 'Sells' },
  { value: 'income', label: 'Dividends & interest' },
  { value: 'transfers', label: 'Transfers' },
  { value: 'all', label: 'All' },
];

const ACTIVITY_HISTORY_TIP: Tip = {
  title: 'Investment activity history',
  body: 'When you link an account, Plaid sends up to 2 years of past investment transactions. Meld stores every synced transaction locally and never deletes older history, so your record keeps growing past 2 years.\n\nTrades shows stock, ETF, and fund buys and sells (hiding cash sweeps and automatic dividend reinvestments). Switch to All to see everything.',
};

function actionMeta(t: InvestmentTransaction): { label: string; accent: Accent } {
  const sub = t.subtype?.toLowerCase() ?? '';
  if (sub.includes('reinvestment')) return { label: 'Reinvest', accent: 'green' };
  if (t.type === 'buy') return { label: 'Buy', accent: 'blue' };
  if (t.type === 'sell') return { label: 'Sell', accent: 'orange' };
  if (sub === 'qualified dividend') return { label: 'Qual. div', accent: 'green' };
  if (sub === 'dividend' || sub === 'non-qualified dividend') return { label: 'Dividend', accent: 'green' };
  if (sub === 'interest') return { label: 'Interest', accent: 'green' };
  if (sub === 'short-term capital gain' || sub === 'long-term capital gain') return { label: 'Cap gain', accent: 'green' };
  if (t.type === 'fee') return { label: 'Fee', accent: 'orange' };
  if (sub === 'contribution') return { label: 'Contribution', accent: 'purple' };
  if (sub === 'deposit') return { label: 'Deposit', accent: 'purple' };
  if (sub === 'withdrawal') return { label: 'Withdrawal', accent: 'purple' };
  if (sub === 'tax withheld') return { label: 'Tax withheld', accent: 'purple' };
  if (t.type === 'transfer') return { label: 'Transfer', accent: 'purple' };
  const raw = t.subtype ?? t.type;
  return { label: raw.charAt(0).toUpperCase() + raw.slice(1), accent: 'purple' };
}

function formatSharesAndPrice(t: InvestmentTransaction): string | null {
  if (t.quantity === null || Math.abs(t.quantity) <= 1e-6) return null;
  const qty = quantityFormat.format(Math.abs(t.quantity));
  if (t.price !== null && t.price > 0) return `${qty} × ${formatCurrency(t.price)}`;
  return `${qty} sh`;
}

function formatTransactionAmount(t: InvestmentTransaction): { text: string; tone?: 'positive' } {
  const isTrade = t.type === 'buy' || t.type === 'sell';
  if (t.amount === null) {
    if (isTrade && t.quantity !== null && t.price !== null) {
      return { text: formatCurrency(Math.abs(t.quantity) * t.price) };
    }
    return { text: '—' };
  }
  if (isTrade) return { text: formatCurrency(Math.abs(t.amount)) };
  if (t.amount < 0) return { text: `+${formatCurrency(Math.abs(t.amount))}`, tone: 'positive' };
  if (t.amount > 0) return { text: `−${formatCurrency(t.amount)}` };
  return { text: formatCurrency(0) };
}

function countLabel(total: number, kind: InvestmentActivityKind): string {
  const unit =
    kind === 'trades'
      ? total === 1
        ? 'trade'
        : 'trades'
      : kind === 'buys'
        ? total === 1
          ? 'buy'
          : 'buys'
        : kind === 'sells'
          ? total === 1
            ? 'sell'
            : 'sells'
          : total === 1
            ? 'transaction'
            : 'transactions';
  return `${total.toLocaleString()} ${unit}`;
}

export function ActivityTab({ summary }: { summary?: InvestmentsSummary }) {
  const theme = useTheme();
  const accents = useAccents();
  const wide = useContentWidth() >= TABLE_MIN_WIDTH;
  const params = useLocalSearchParams<{ accountId?: string }>();
  const [account, setAccount] = useState(params.accountId ?? ALL);
  const [linkedAccountId, setLinkedAccountId] = useState(params.accountId);
  if (params.accountId !== linkedAccountId) {
    setLinkedAccountId(params.accountId);
    if (params.accountId) setAccount(params.accountId);
  }
  const [kind, setKind] = useState<InvestmentActivityKind>('trades');
  const [period, setPeriod] = useState('all');
  const [search, setSearch] = useState('');
  const [hovered, setHovered] = useState<string | null>(null);
  const debouncedSearch = useDebouncedValue(search.trim());

  const accountsQuery = useAccounts();
  const accountOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: { value: string; label: string }[] = [{ value: ALL, label: 'All accounts' }];
    for (const a of summary?.accounts ?? []) {
      seen.add(a.id);
      list.push({ value: a.id, label: accountDisplayName(a) });
    }
    const extra = (accountsQuery.data ?? [])
      .filter((a) => a.type === 'investment' && !a.hidden && !seen.has(a.id))
      .map((a) => ({ value: a.id, label: accountDisplayName(a) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return [...list, ...extra];
  }, [summary?.accounts, accountsQuery.data]);

  const dateRange =
    period === 'all' ? {} : { from: `${period}-01-01`, to: `${period}-12-31` };

  const query = useInvestmentTransactions({
    accountId: account === ALL ? undefined : account,
    kind,
    search: debouncedSearch || undefined,
    ...dateRange,
  });

  const pageYears = query.data?.pages[0]?.years;
  const [knownYears, setKnownYears] = useState<string[]>([]);
  if (
    pageYears &&
    pageYears.length > 0 &&
    (pageYears.length !== knownYears.length || pageYears.some((y, i) => y !== knownYears[i]))
  ) {
    setKnownYears(pageYears);
  }

  const periodOptions = useMemo(() => {
    const baseYears =
      knownYears.length > 0 ? knownYears : pageYears ? [] : [String(thisYear), String(thisYear - 1)];
    const merged = new Set(baseYears);
    if (period !== ALL) merged.add(period);
    const years = [...merged].sort((a, b) => b.localeCompare(a));
    return [{ value: ALL, label: 'All time' }, ...years.map((y) => ({ value: y, label: y }))];
  }, [knownYears, pageYears, period]);

  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.transactions) ?? [], [query.data]);
  const total = query.data?.pages[0]?.total ?? 0;
  const hasFilters = account !== ALL || period !== 'all' || debouncedSearch.length > 0;

  return (
    <>
      <TabHeading
        title="Investment activity"
        subtitle="Stock, ETF, and fund trades across your investment accounts."
        tip={ACTIVITY_HISTORY_TIP}
        actions={
          <>
            <Dropdown
              accessibilityLabel="Account"
              value={account}
              onChange={setAccount}
              options={accountOptions}
            />
            <Dropdown
              accessibilityLabel="Period"
              value={period}
              onChange={setPeriod}
              options={periodOptions}
            />
            <View style={[styles.search, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
              <Icon name="search" size={16} themeColor="textSecondary" />
              <TextInput
                style={[styles.searchInput, { color: theme.text }]}
                placeholder="Search ticker or name…"
                placeholderTextColor={theme.textSecondary}
                value={search}
                onChangeText={setSearch}
                clearButtonMode="while-editing"
              />
            </View>
          </>
        }
      />

      <View style={styles.chips}>
        {KINDS.map((k) => (
          <Chip key={k.value} label={k.label} selected={kind === k.value} onPress={() => setKind(k.value)} />
        ))}
      </View>

      <Card>
        {query.isPending ? (
          <ActivityIndicator style={styles.loading} />
        ) : query.isError ? (
          <ThemedText type="small" themeColor="negative">
            Couldn’t load investment activity: {query.error.message}
          </ThemedText>
        ) : rows.length === 0 ? (
          <View style={styles.empty}>
            <ThemedText type="small" themeColor="textSecondary">
              {hasFilters
                ? 'No matching investment activity.'
                : kind === 'trades'
                  ? 'No stock or fund trades in synced history. Switch to All to see dividends, reinvestments, and contributions.'
                  : 'No investment transactions synced yet.'}
            </ThemedText>
            {!hasFilters && kind === 'trades' && (
              <Button label="Show all activity" variant="secondary" size="small" onPress={() => setKind('all')} />
            )}
          </View>
        ) : (
          <>
            <ThemedText type="small" themeColor="textSecondary">
              {countLabel(total, kind)}
            </ThemedText>
            <View>
              {wide && (
                <View style={[styles.row, styles.headerRow]}>
                  <Header label="Date" style={styles.dateCol} />
                  <Header label="Action" style={styles.actionCol} />
                  <Header label="Security" style={styles.securityCol} />
                  <Header label="Shares & price" style={styles.sharesCol} />
                  <Header label="Amount" style={styles.amountCol} />
                  <Header label="Account" style={styles.accountCol} />
                </View>
              )}
              {rows.map((t, i) => {
                const badge = actionMeta(t);
                const badgeColor = accents[badge.accent];
                const sharesText = formatSharesAndPrice(t);
                const amount = formatTransactionAmount(t);
                const accountRef = fromAccountRef(t);
                const fullAccount = accountDisplayName(accountRef);
                const accountMeta = [t.institutionName, t.accountMask && `••${t.accountMask}`].filter(Boolean).join(' · ');
                const securityLabel = t.securityName ?? t.name;
                const feeLine = t.fees !== null && t.fees > 0 ? `Fee ${formatCurrency(t.fees)}` : null;

                if (!wide) {
                  return (
                    <View
                      key={t.id}
                      style={[
                        styles.compactRow,
                        i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
                      ]}>
                      <View style={styles.compactLeft}>
                        <View style={styles.compactTop}>
                          <View style={[styles.pill, { backgroundColor: badgeColor.bg }]}>
                            <ThemedText type="smallBold" style={[styles.pillText, { color: badgeColor.fg }]}>
                              {badge.label}
                            </ThemedText>
                          </View>
                          <ThemedText type="small" style={styles.shrink} numberOfLines={2}>
                            {t.ticker ? <ThemedText type="smallBold">{t.ticker} · </ThemedText> : null}
                            {securityLabel}
                          </ThemedText>
                        </View>
                        <Tooltip text={`${formatDate(t.date)} · ${fullAccount}`}>
                          <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                            {formatDate(t.date)} · {fullAccount}
                          </ThemedText>
                        </Tooltip>
                      </View>
                      <View style={styles.compactRight}>
                        <ThemedText type="smallBold" themeColor={amount.tone} style={styles.num}>
                          {amount.text}
                        </ThemedText>
                        {sharesText && (
                          <ThemedText type="small" themeColor="textSecondary" style={styles.num}>
                            {sharesText}
                          </ThemedText>
                        )}
                        {feeLine && (
                          <ThemedText type="small" themeColor="textSecondary" style={styles.num}>
                            {feeLine}
                          </ThemedText>
                        )}
                      </View>
                    </View>
                  );
                }

                return (
                  <View
                    key={t.id}
                    style={[styles.row, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border }]}>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.dateCol} numberOfLines={1}>
                      {formatDate(t.date)}
                    </ThemedText>
                    <View style={styles.actionCol}>
                      <View style={[styles.pill, { backgroundColor: badgeColor.bg }]}>
                        <ThemedText type="smallBold" style={[styles.pillText, { color: badgeColor.fg }]} numberOfLines={1}>
                          {badge.label}
                        </ThemedText>
                      </View>
                    </View>
                    <View style={styles.securityCol}>
                      <Tooltip text={t.name}>
                        <ThemedText type="small" numberOfLines={2}>
                          {t.ticker ? <ThemedText type="smallBold">{t.ticker} · </ThemedText> : null}
                          {securityLabel}
                        </ThemedText>
                      </Tooltip>
                    </View>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.sharesCol} numberOfLines={1}>
                      {sharesText ?? '—'}
                    </ThemedText>
                    <View style={styles.amountCol}>
                      <ThemedText type="smallBold" themeColor={amount.tone} style={styles.num} numberOfLines={1}>
                        {amount.text}
                      </ThemedText>
                      {feeLine && (
                        <ThemedText type="small" themeColor="textSecondary" style={styles.accountMeta} numberOfLines={1}>
                          {feeLine}
                        </ThemedText>
                      )}
                    </View>
                    <Pressable
                      accessibilityRole="link"
                      accessibilityLabel={`View account ${fullAccount}`}
                      onPress={() => router.push({ pathname: '/account/[id]', params: { id: t.accountId } })}
                      onHoverIn={() => setHovered(t.id)}
                      onHoverOut={() => setHovered((id) => (id === t.id ? null : id))}
                      style={styles.accountCol}>
                      <Tooltip text={fullAccount} subtitle="Click for account details" onlyWhenTruncated={false}>
                        <ThemedText
                          type="small"
                          themeColor={hovered === t.id ? 'tint' : 'textSecondary'}
                          numberOfLines={2}
                          style={hovered === t.id && styles.underline}>
                          {accountTitle(accountRef)}
                        </ThemedText>
                        {!!accountMeta && (
                          <ThemedText type="small" themeColor="textSecondary" numberOfLines={2} style={styles.accountMeta}>
                            {accountMeta}
                          </ThemedText>
                        )}
                      </Tooltip>
                    </Pressable>
                  </View>
                );
              })}
            </View>
            {query.hasNextPage && (
              <View style={styles.loadMore}>
                <Button
                  label="Load more"
                  variant="secondary"
                  size="small"
                  loading={query.isFetchingNextPage}
                  onPress={() => void query.fetchNextPage()}
                />
              </View>
            )}
            <ThemedText type="small" themeColor="textSecondary">
              Plaid imports up to 2 years of initial history; Meld keeps synced transactions going forward.
            </ThemedText>
          </>
        )}
      </Card>
    </>
  );
}

function Header({ label, style }: { label: string; style: object }) {
  return (
    <ThemedText type="small" themeColor="textSecondary" style={style} numberOfLines={1}>
      {label}
    </ThemedText>
  );
}

const styles = StyleSheet.create({
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.three,
    minWidth: 205,
    flexShrink: 1,
    maxWidth: '100%',
  },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: Spacing.one + Spacing.half, fontSize: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  loading: { paddingVertical: Spacing.four },
  empty: { alignItems: 'flex-start', gap: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingVertical: Spacing.two + Spacing.half },
  headerRow: { paddingTop: Spacing.one },
  dateCol: { width: 96 },
  actionCol: { width: 100, alignItems: 'flex-start' },
  securityCol: { flex: 2.5, minWidth: 0 },
  sharesCol: { width: 152, textAlign: 'right', fontVariant: ['tabular-nums'] },
  amountCol: { width: 112, alignItems: 'flex-end' },
  accountCol: { flex: 1.4, minWidth: 0 },
  compactRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three, paddingVertical: Spacing.two + Spacing.half },
  compactLeft: { flex: 1, minWidth: 0, gap: Spacing.half },
  compactTop: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  compactRight: { alignItems: 'flex-end', gap: 2 },
  shrink: { flex: 1, minWidth: 0 },
  pill: { paddingHorizontal: Spacing.two, paddingVertical: 2, borderRadius: Spacing.four },
  pillText: { fontSize: 12, lineHeight: 16 },
  num: { textAlign: 'right', fontVariant: ['tabular-nums'] },
  underline: { textDecorationLine: 'underline' },
  accountMeta: { fontSize: 12, lineHeight: 16 },
  loadMore: { alignItems: 'flex-start', paddingTop: Spacing.one },
});
