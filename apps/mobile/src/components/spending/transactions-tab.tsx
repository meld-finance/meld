import { accountDisplayName, fromAccountRef, type Transaction } from '@meld/shared';
import { Link, useLocalSearchParams } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { CategoryEditor } from '@/components/category-editor';
import { Chip } from '@/components/chip';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { VerifiedMark } from '@/components/verified-mark';
import { Spacing } from '@/constants/theme';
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
  const [editing, setEditing] = useState<Transaction | null>(null);
  const debouncedSearch = useDebouncedValue(search.trim());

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
          keyExtractor={(t) => t.id}
          renderItem={({ item }) => <TransactionRow transaction={item} onPress={() => setEditing(item)} />}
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

function TransactionRow({ transaction: t, onPress }: { transaction: Transaction; onPress: () => void }) {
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
  pressed: { opacity: 0.6 },
  separator: { height: StyleSheet.hairlineWidth },
  loading: { marginVertical: Spacing.four },
});
