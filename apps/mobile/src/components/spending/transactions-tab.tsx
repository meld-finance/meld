import { accountDisplayName, fromAccountRef, type Transaction } from '@meld/shared';
import { Link, useLocalSearchParams } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { CategoryEditor } from '@/components/category-editor';
import { Chip } from '@/components/chip';
import { Icon } from '@/components/icon';
import { Screen } from '@/components/screen';
import { CardPaymentPeek } from '@/components/spending/card-payment-peek';
import { CardPaymentSheet } from '@/components/spending/card-payment-sheet';
import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { VerifiedMark } from '@/components/verified-mark';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/hooks/use-theme';
import { formatCategory, formatCurrency, formatDate, formatSubcategory } from '@/lib/format';
import { useAccounts, useCategories, useTransactions } from '@/lib/queries';

/** Every transaction, searchable and filterable, with recategorizing. */
export function TransactionsTab({ header }: { header: ReactNode }) {
  const theme = useTheme();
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
  const query = useTransactions({ search: debouncedSearch || undefined, accountId, category, verified: verified === undefined ? undefined : String(verified) });

  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.transactions) ?? [], [query.data]);
  const total = query.data?.pages[0]?.total ?? 0;

  return (
    <Screen wide scroll={false}>
      {header}
      <View style={styles.searchRow}>
        <TextInput
          style={[styles.search, styles.grow, { color: theme.text, backgroundColor: theme.backgroundElement }]}
          placeholder="Search merchant or description"
          placeholderTextColor={theme.textSecondary}
          value={search}
          onChangeText={setSearch}
          clearButtonMode="while-editing"
        />
        <Link href="/rules">
          <ThemedText type="linkPrimary">Rules</ThemedText>
        </Link>
      </View>

      <FilterRow>
        <Chip label="All accounts" selected={!accountId} onPress={() => setAccountId(undefined)} />
        {/* Selected account first so the active filter is always visible. */}
        {[...(accounts.data ?? [])].sort((a, b) => Number(b.id === accountId) - Number(a.id === accountId)).map((a) => (
          <Chip
            key={a.id}
            label={accountDisplayName(a)}
            selected={accountId === a.id}
            onPress={() => setAccountId(accountId === a.id ? undefined : a.id)}
          />
        ))}
      </FilterRow>
      <FilterRow>
        <Chip label="All categories" selected={!category} onPress={() => setCategory(undefined)} />
        {(categories.data ?? []).map((c) => (
          <Chip
            key={c}
            label={formatCategory(c)}
            selected={category === c}
            onPress={() => setCategory(category === c ? undefined : c)}
          />
        ))}
      </FilterRow>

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
              <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
                {total.toLocaleString()} transactions
              </ThemedText>
              <Chip label="All" selected={verified === undefined} onPress={() => setVerified(undefined)} />
              <Chip label="To verify" selected={verified === false} onPress={() => setVerified(false)} />
              <Chip label="Verified" selected={verified === true} onPress={() => setVerified(true)} />
            </View>
          }
          ListEmptyComponent={
            <ThemedText themeColor="textSecondary">
              {verified === false && !debouncedSearch && !accountId && !category
                ? 'Every transaction’s category is verified.'
                : debouncedSearch || accountId || category || verified !== undefined
                  ? 'No matching transactions.'
                  : 'No transactions yet.'}
            </ThemedText>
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

function FilterRow({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.filterScroll}
      contentContainerStyle={styles.filterRow}>
      {children}
    </ScrollView>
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
  const accents = useAccents();
  // Plaid: positive = money out. Show inflows as positive green amounts.
  const inflow = t.amount < 0;
  const meta = `${formatDate(t.date)} · ${formatCategory(t.category)}${
    t.subcategory ? ` › ${formatSubcategory(t.subcategory, t.category)}` : ''
  }${t.categoryRuleId ? ' · by rule' : ''} · ${accountDisplayName(fromAccountRef(t))}${t.pending ? ' · Pending' : ''}`;
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <VerifiedMark verified={t.categoryVerified} />
      <View style={[styles.shrink, styles.grow]}>
        <ThemedText numberOfLines={1}>{t.merchantName ?? t.name}</ThemedText>
        <Tooltip text={meta}>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
            {meta}
          </ThemedText>
        </Tooltip>
        {t.linkedCardPayment && (
          <View style={[styles.cardPill, { backgroundColor: accents.blue.bg }]}>
            <Icon name="card" size={14} color={accents.blue.fg} />
            <ThemedText type="small" style={[styles.cardPillText, { color: accents.blue.fg }]} numberOfLines={1}>
              Paid {accountDisplayName(fromAccountRef(t.linkedCardPayment))} · {expanded ? 'Hide charges' : 'View charges'}
            </ThemedText>
            <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={14} color={accents.blue.fg} />
          </View>
        )}
      </View>
      <ThemedText themeColor={inflow ? 'positive' : 'text'}>
        {inflow ? '+' : '−'}
        {formatCurrency(Math.abs(t.amount), t.currency)}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  search: { borderRadius: Spacing.two, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two + Spacing.one },
  // Without flexGrow: 0 a horizontal ScrollView stretches to fill the column.
  filterScroll: { flexGrow: 0 },
  filterRow: { gap: Spacing.two, alignItems: 'center' },
  list: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, marginBottom: Spacing.two },
  grow: { flex: 1, minWidth: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
  },
  shrink: { flexShrink: 1 },
  cardPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: Spacing.one + Spacing.half,
    marginTop: Spacing.one,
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
  pressed: { opacity: 0.6 },
  separator: { height: StyleSheet.hairlineWidth },
  loading: { marginVertical: Spacing.four },
});
