import { accountDisplayName, fromAccountRef, type Transaction, type TransactionFlow, type TransactionSort } from '@meld/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Button } from '@/components/button';
import { CategoryEditor } from '@/components/category-editor';
import { Chip } from '@/components/chip';
import { Dropdown } from '@/components/dropdown';
import { Icon } from '@/components/icon';
import { InfoTip } from '@/components/info-tip';
import { Screen } from '@/components/screen';
import { AmountFilter } from '@/components/spending/amount-filter';
import { CardPaymentPeek } from '@/components/spending/card-payment-peek';
import { CardPaymentSheet } from '@/components/spending/card-payment-sheet';
import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { VerifiedMark } from '@/components/verified-mark';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/hooks/use-theme';
import { currentMonth, formatCategory, formatCurrency, formatDate, formatSubcategory, shiftMonth, today } from '@/lib/format';
import { useAccounts, useCategories, useCategoryRules, useSubcategories, useTransactions } from '@/lib/queries';

const ALL = '__all';
type DatePreset = 'all' | '30d' | '90d' | 'this_month' | 'last_month' | 'ytd' | 'last_year' | 'custom';
type FlowChoice = typeof ALL | TransactionFlow;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function shiftDays(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d + delta).toLocaleDateString('en-CA');
}

function monthEnd(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const last = new Date(y, m, 0).getDate();
  return `${ym}-${String(last).padStart(2, '0')}`;
}

function dateRangeForPreset(preset: DatePreset, customFrom: string, customTo: string): { from?: string; to?: string } {
  const now = today();
  const year = Number(now.slice(0, 4));
  const thisMonth = currentMonth();
  switch (preset) {
    case '30d':
      return { from: shiftDays(now, -29), to: now };
    case '90d':
      return { from: shiftDays(now, -89), to: now };
    case 'this_month':
      return { from: `${thisMonth}-01`, to: now };
    case 'last_month': {
      const prev = shiftMonth(thisMonth, -1);
      return { from: `${prev}-01`, to: monthEnd(prev) };
    }
    case 'ytd':
      return { from: `${year}-01-01`, to: now };
    case 'last_year':
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
    case 'custom':
      return {
        from: ISO_DATE_RE.test(customFrom) ? customFrom : undefined,
        to: ISO_DATE_RE.test(customTo) ? customTo : undefined,
      };
    case 'all':
    default:
      return {};
  }
}

const SORT_OPTIONS: { value: TransactionSort; label: string }[] = [
  { value: 'date_desc', label: 'Newest first' },
  { value: 'date_asc', label: 'Oldest first' },
  { value: 'amount_desc', label: 'Largest amount' },
  { value: 'amount_asc', label: 'Smallest amount' },
];

const FLOW_OPTIONS: { value: FlowChoice; label: string }[] = [
  { value: ALL, label: 'All types' },
  { value: 'outflow', label: 'Outflows (spending)' },
  { value: 'inflow', label: 'Inflows (deposits & refunds)' },
];

/** Every transaction, searchable and filterable, with recategorizing and rule creation. */
export function TransactionsTab({ header }: { header: ReactNode }) {
  const theme = useTheme();
  const accents = useAccents();
  const params = useLocalSearchParams<{ accountId?: string; search?: string }>();
  const [search, setSearch] = useState(params.search ?? '');
  // Same for "See charges" links from Recurring.
  const [linkedSearch, setLinkedSearch] = useState(params.search);
  if (params.search !== linkedSearch) {
    setLinkedSearch(params.search);
    if (params.search) setSearch(params.search);
  }
  const [accountId, setAccountId] = useState<string | undefined>(params.accountId);
  // Tabs stay mounted, so follow later "View transactions" links too
  // (adjusting state during render when the param changes, per React docs).
  const [linkedAccountId, setLinkedAccountId] = useState(params.accountId);
  if (params.accountId !== linkedAccountId) {
    setLinkedAccountId(params.accountId);
    if (params.accountId) setAccountId(params.accountId);
  }

  const [category, setCategory] = useState<string | undefined>();
  const [subcategory, setSubcategory] = useState<string | undefined>();
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [draftFrom, setDraftFrom] = useState('');
  const [draftTo, setDraftTo] = useState('');
  const [dateError, setDateError] = useState<string | null>(null);
  const [flow, setFlow] = useState<TransactionFlow | undefined>();
  const [minAmount, setMinAmount] = useState<number | undefined>();
  const [maxAmount, setMaxAmount] = useState<number | undefined>();
  const [sort, setSort] = useState<TransactionSort>('date_desc');
  const [verified, setVerified] = useState<boolean | undefined>();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [zoomedPayment, setZoomedPayment] = useState<Transaction | null>(null);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const debouncedSearch = useDebouncedValue(search.trim());

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const accounts = useAccounts();
  const categories = useCategories();
  const subcategories = useSubcategories(category ?? null);
  const rules = useCategoryRules();

  const dateRange = useMemo(
    () => dateRangeForPreset(datePreset, customFrom, customTo),
    [datePreset, customFrom, customTo],
  );

  const query = useTransactions({
    search: debouncedSearch || undefined,
    accountId,
    category,
    subcategory,
    flow,
    minAmount,
    maxAmount,
    sort,
    from: dateRange.from,
    to: dateRange.to,
    verified: verified === undefined ? undefined : String(verified),
  });

  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.transactions) ?? [], [query.data]);
  const firstPage = query.data?.pages[0];
  const total = firstPage?.total ?? 0;
  const summary = firstPage?.summary;
  const ruleCount = rules.data?.length ?? 0;

  const accountOptions = useMemo(() => {
    const list = [...(accounts.data ?? [])]
      .sort((a, b) => accountDisplayName(a).localeCompare(accountDisplayName(b)))
      .map((a) => ({ value: a.id, label: accountDisplayName(a) }));
    return [{ value: ALL, label: 'All accounts' }, ...list];
  }, [accounts.data]);

  const categoryOptions = useMemo(
    () => [{ value: ALL, label: 'All categories' }, ...(categories.data ?? []).map((c) => ({ value: c, label: formatCategory(c) }))],
    [categories.data],
  );

  const subcategoryOptions = useMemo(() => {
    if (!category) return [];
    const list = (subcategories.data ?? []).map((s) => ({ value: s, label: formatSubcategory(s, category) }));
    return [{ value: ALL, label: 'All subcategories' }, ...list];
  }, [category, subcategories.data]);

  const year = Number(today().slice(0, 4));
  const dateOptions = useMemo<{ value: DatePreset; label: string }[]>(
    () => [
      { value: 'all', label: 'All dates' },
      { value: '30d', label: 'Last 30 days' },
      { value: '90d', label: 'Last 90 days' },
      { value: 'this_month', label: 'This month' },
      { value: 'last_month', label: 'Last month' },
      { value: 'ytd', label: `YTD ${year}` },
      { value: 'last_year', label: String(year - 1) },
      {
        value: 'custom',
        label:
          datePreset === 'custom' && customFrom && customTo
            ? `${formatDate(customFrom)} – ${formatDate(customTo)}`
            : 'Custom range…',
      },
    ],
    [year, datePreset, customFrom, customTo],
  );

  const hasAnyFilter = Boolean(
    search.trim() ||
      accountId ||
      category ||
      subcategory ||
      datePreset !== 'all' ||
      flow ||
      minAmount !== undefined ||
      maxAmount !== undefined ||
      verified !== undefined ||
      sort !== 'date_desc',
  );

  function clearFilters() {
    setSearch('');
    setAccountId(undefined);
    setCategory(undefined);
    setSubcategory(undefined);
    setDatePreset('all');
    setCustomFrom('');
    setCustomTo('');
    setDraftFrom('');
    setDraftTo('');
    setDateError(null);
    setFlow(undefined);
    setMinAmount(undefined);
    setMaxAmount(undefined);
    setSort('date_desc');
    setVerified(undefined);
  }

  function selectDatePreset(next: DatePreset) {
    if (next === 'custom') {
      const seed = dateRange.from && dateRange.to ? dateRange : dateRangeForPreset('30d', '', '');
      setDraftFrom(customFrom || seed.from || '');
      setDraftTo(customTo || seed.to || '');
      setDateError(null);
    } else {
      setDateError(null);
    }
    setDatePreset(next);
  }

  function applyCustomDates() {
    const f = draftFrom.trim();
    const t = draftTo.trim();
    if (!ISO_DATE_RE.test(f) || !ISO_DATE_RE.test(t)) {
      setDateError('Enter dates as YYYY-MM-DD.');
      return;
    }
    if (f > t) {
      setDateError('Start date must be on or before end date.');
      return;
    }
    setDateError(null);
    setCustomFrom(f);
    setCustomTo(t);
  }

  return (
    <Screen wide scroll={false}>
      {header}

      <View style={[styles.banner, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
        <View style={styles.bannerLead}>
          <View style={[styles.bannerBadge, { backgroundColor: accents.blue.bg }]}>
            <Icon name="tag" size={16} color={accents.blue.fg} />
          </View>
          <View style={styles.grow}>
            <ThemedText type="smallBold">Recategorize & rules</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Tap any transaction to change its category, create custom categories and subcategories, or save a rule for matching past and future transactions.
            </ThemedText>
          </View>
        </View>
        <Button
          label={ruleCount > 0 ? `Category rules (${ruleCount})` : 'Category rules'}
          variant="secondary"
          size="small"
          onPress={() => router.push('/rules')}
        />
      </View>

      <View style={styles.controls}>
        <View style={styles.searchRow}>
          <View style={[styles.searchBox, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <Icon name="search" size={16} themeColor="textSecondary" />
            <TextInput
              style={[styles.searchInput, { color: theme.text }]}
              placeholder="Search merchant or description…"
              placeholderTextColor={theme.textSecondary}
              value={search}
              onChangeText={setSearch}
              accessibilityLabel="Search transactions"
            />
            {search.length > 0 && (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setSearch('')}>
                <Icon name="close" size={15} themeColor="textSecondary" />
              </Pressable>
            )}
          </View>
          <Dropdown<TransactionSort>
            accessibilityLabel="Sort transactions"
            value={sort}
            onChange={setSort}
            options={SORT_OPTIONS}
            active={sort !== 'date_desc'}
            minWidth={148}
          />
        </View>

        <View style={styles.filterBar}>
          <Dropdown
            accessibilityLabel="Filter by account"
            value={accountId ?? ALL}
            onChange={(v) => setAccountId(v === ALL ? undefined : v)}
            options={accountOptions}
            searchable
            searchPlaceholder="Search accounts…"
            active={Boolean(accountId)}
            minWidth={150}
          />
          <Dropdown
            accessibilityLabel="Filter by category"
            value={category ?? ALL}
            onChange={(v) => {
              setCategory(v === ALL ? undefined : v);
              setSubcategory(undefined);
            }}
            options={categoryOptions}
            searchable
            searchPlaceholder="Search categories…"
            active={Boolean(category)}
            minWidth={150}
          />
          {category && subcategoryOptions.length > 1 && (
            <Dropdown
              accessibilityLabel="Filter by subcategory"
              value={subcategory ?? ALL}
              onChange={(v) => setSubcategory(v === ALL ? undefined : v)}
              options={subcategoryOptions}
              searchable
              searchPlaceholder="Search subcategories…"
              active={Boolean(subcategory)}
              minWidth={150}
            />
          )}
          <Dropdown<DatePreset>
            accessibilityLabel="Filter by date"
            value={datePreset}
            onChange={selectDatePreset}
            options={dateOptions}
            active={datePreset !== 'all'}
            minWidth={136}
          />
          <Dropdown<FlowChoice>
            accessibilityLabel="Filter by type"
            value={flow ?? ALL}
            onChange={(v) => setFlow(v === ALL ? undefined : v)}
            options={FLOW_OPTIONS}
            active={Boolean(flow)}
            minWidth={128}
          />
          <AmountFilter
            minAmount={minAmount}
            maxAmount={maxAmount}
            onChange={({ minAmount: lo, maxAmount: hi }) => {
              setMinAmount(lo);
              setMaxAmount(hi);
            }}
          />
          {hasAnyFilter && (
            <Button label="Clear filters" variant="secondary" size="small" onPress={clearFilters} />
          )}
        </View>

        {datePreset === 'custom' && (
          <View style={[styles.customDates, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <View style={styles.customDateRow}>
              <ThemedText type="small" themeColor="textSecondary">
                From
              </ThemedText>
              <TextInput
                style={[styles.dateInput, { color: theme.text, backgroundColor: theme.background, borderColor: theme.border }]}
                value={draftFrom}
                onChangeText={setDraftFrom}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={theme.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel="Start date"
                onSubmitEditing={applyCustomDates}
              />
              <ThemedText type="small" themeColor="textSecondary">
                to
              </ThemedText>
              <TextInput
                style={[styles.dateInput, { color: theme.text, backgroundColor: theme.background, borderColor: theme.border }]}
                value={draftTo}
                onChangeText={setDraftTo}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={theme.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel="End date"
                onSubmitEditing={applyCustomDates}
              />
              <Button label="Apply" size="small" onPress={applyCustomDates} />
            </View>
            {dateError && (
              <ThemedText type="small" themeColor="negative">
                {dateError}
              </ThemedText>
            )}
          </View>
        )}
      </View>

      {query.isPending ? (
        <ActivityIndicator style={styles.loading} />
      ) : query.isError ? (
        <ThemedText themeColor="negative">Couldn’t load transactions: {query.error.message}</ThemedText>
      ) : (
        <FlatList
          style={styles.list}
          data={rows}
          extraData={expandedIds}
          keyExtractor={(t) => t.id}
          renderItem={({ item }) => {
            const linked = item.linkedCardPayment;
            const expanded = Boolean(linked && expandedIds.has(item.id));
            return (
              <View>
                <TransactionRow
                  transaction={item}
                  expanded={expanded}
                  onPress={() => (linked ? toggleExpanded(item.id) : setEditing(item))}
                />
                {expanded && (
                  <CardPaymentPeek
                    payment={item}
                    onOpenSheet={() => setZoomedPayment(item)}
                    onEditTransaction={setEditing}
                    onEditPayment={() => setEditing(item)}
                  />
                )}
              </View>
            );
          }}
          ItemSeparatorComponent={() => <View style={[styles.separator, { backgroundColor: theme.border }]} />}
          onEndReached={() => query.hasNextPage && !query.isFetchingNextPage && void query.fetchNextPage()}
          onEndReachedThreshold={0.5}
          ListHeaderComponent={
            <View style={styles.header}>
              <View style={[styles.grow, styles.summaryWrap]}>
                <ThemedText type="small" themeColor="textSecondary">
                  {total.toLocaleString()} {total === 1 ? 'transaction' : 'transactions'}
                  {total > 0 && summary && summary.outflows > 0 ? ` · Outflows ${formatCurrency(summary.outflows)}` : ''}
                  {total > 0 && summary && summary.inflows > 0 ? ` · Inflows +${formatCurrency(summary.inflows)}` : ''}
                </ThemedText>
              </View>
              <View style={styles.verifyRow}>
                <InfoTip title="Category verification">
                  Transactions start as Unverified using Plaid’s default category. Tap any transaction to verify it, pick or create a custom category, or save a rule for matching past and future transactions.
                </InfoTip>
                <Chip label="All" selected={verified === undefined} onPress={() => setVerified(undefined)} />
                <Chip label="Unverified" selected={verified === false} onPress={() => setVerified(false)} />
                <Chip label="Verified" selected={verified === true} onPress={() => setVerified(true)} />
              </View>
            </View>
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <ThemedText themeColor="textSecondary">
                {verified === false && !hasAnyFilter
                  ? 'Every transaction’s category is verified.'
                  : hasAnyFilter
                    ? 'No matching transactions.'
                    : 'No transactions yet.'}
              </ThemedText>
              {hasAnyFilter && <Button label="Clear filters" variant="secondary" size="small" onPress={clearFilters} />}
            </View>
          }
          ListFooterComponent={query.isFetchingNextPage ? <ActivityIndicator style={styles.loading} /> : undefined}
        />
      )}

      <CardPaymentSheet
        payment={zoomedPayment}
        suspended={editing !== null}
        onClose={() => setZoomedPayment(null)}
        onEditTransaction={setEditing}
        onOpenCardAccount={(cardAccountId) => {
          setZoomedPayment(null);
          setAccountId(cardAccountId);
          setExpandedIds(new Set());
        }}
      />
      <CategoryEditor transaction={editing} onClose={() => setEditing(null)} />
    </Screen>
  );
}

function TransactionRow({
  transaction: t,
  expanded,
  onPress,
}: {
  transaction: Transaction;
  expanded?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  // Plaid: positive = money out. Show inflows as positive green amounts.
  const inflow = t.amount < 0;
  const categoryText = `${formatCategory(t.category)}${
    t.subcategory ? ` › ${formatSubcategory(t.subcategory, t.category)}` : ''
  }`;
  const detailsText = `${formatDate(t.date)} · ${accountDisplayName(fromAccountRef(t))}${t.pending ? ' · Pending' : ''}`;

  return (
    <Pressable
      onPress={onPress}
      style={({ hovered, pressed }) => [
        styles.row,
        hovered && { backgroundColor: theme.backgroundSelected },
        pressed && styles.pressed,
      ]}>
      <View style={styles.rowTop}>
        <ThemedText style={styles.grow} numberOfLines={1}>
          {t.merchantName ?? t.name}
        </ThemedText>
        <ThemedText type="smallBold" themeColor={inflow ? 'positive' : 'text'} style={styles.amount}>
          {inflow ? '+' : '−'}
          {formatCurrency(Math.abs(t.amount), t.currency)}
        </ThemedText>
      </View>

      <View style={styles.metaRow}>
        <View style={[styles.catPill, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
          <ThemedText type="small" style={styles.catPillText} numberOfLines={1}>
            {categoryText}
          </ThemedText>
        </View>
        <VerifiedMark verified={t.categoryVerified} byRule={Boolean(t.categoryRuleId)} />
        <Tooltip text={detailsText}>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            {detailsText}
          </ThemedText>
        </Tooltip>
      </View>

      {t.linkedCardPayment && (
        <View style={[styles.cardPill, { backgroundColor: accents.blue.bg }]}>
          <Icon name="card" size={14} color={accents.blue.fg} />
          <ThemedText type="small" style={[styles.cardPillText, { color: accents.blue.fg }]} numberOfLines={1}>
            Paid {accountDisplayName(fromAccountRef(t.linkedCardPayment))} · {expanded ? 'Hide charges' : 'View charges'}
          </ThemedText>
          <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={14} color={accents.blue.fg} />
        </View>
      )}

      {t.linkedLoanPayment && (
        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            router.push({ pathname: '/account/[id]', params: { id: t.linkedLoanPayment!.accountId } });
          }}
          style={[styles.cardPill, { backgroundColor: accents.teal.bg }]}>
          <Icon name="home" size={14} color={accents.teal.fg} />
          <ThemedText type="small" style={[styles.cardPillText, { color: accents.teal.fg }]} numberOfLines={1}>
            Loan payment · {accountDisplayName(fromAccountRef(t.linkedLoanPayment))} →
          </ThemedText>
        </Pressable>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
  },
  bannerLead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, flex: 1, minWidth: 240 },
  bannerBadge: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  controls: { gap: Spacing.two },
  searchRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  searchBox: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 240,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one + Spacing.half,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: 15, paddingVertical: 2 },
  filterBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  customDates: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    gap: Spacing.one + Spacing.half,
  },
  customDateRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  dateInput: {
    width: 124,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    fontSize: 14,
  },
  list: { flex: 1 },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    marginBottom: Spacing.two,
  },
  summaryWrap: { minWidth: 200 },
  verifyRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  grow: { flex: 1, minWidth: 0 },
  row: {
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.two + Spacing.half,
    gap: Spacing.one,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.three },
  amount: { fontVariant: ['tabular-nums'], textAlign: 'right' },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.one + Spacing.half },
  catPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: Spacing.two,
    paddingVertical: 1,
    maxWidth: '100%',
  },
  catPillText: { fontSize: 12, lineHeight: 16 },
  cardPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: Spacing.one + Spacing.half,
    marginTop: Spacing.half,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
    borderRadius: Spacing.four,
  },
  cardPillText: {
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
  },
  empty: { alignItems: 'flex-start', gap: Spacing.two, paddingVertical: Spacing.three },
  pressed: { opacity: 0.6 },
  separator: { height: StyleSheet.hairlineWidth },
  loading: { marginVertical: Spacing.four },
});
