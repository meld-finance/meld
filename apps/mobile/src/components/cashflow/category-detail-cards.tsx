import { accountDisplayName, fromAccountRef, type Transaction } from '@meld/shared';
import { useMemo } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { VerifiedMark } from '@/components/verified-mark';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatPercent, percentChange } from '@/lib/cashflow';
import { formatCurrency, formatDate, formatSubcategory, formatWholeCurrency } from '@/lib/format';
import { useTransactions } from '@/lib/queries';

/** Small directional percentage indicator comparing current vs prior period amounts. */
export function ChangeIndicator({ amount, previous, income }: { amount: number; previous: number; income: boolean }) {
  if (amount === previous) return null;
  const pct = percentChange(amount, previous);
  const up = amount > previous;
  // Spending up is the unfavorable direction; income up is the favorable one.
  const good = income ? up : !up;
  return (
    <View style={styles.change}>
      <Icon name={up ? 'arrowUp' : 'arrowDown'} size={12} themeColor={good ? 'positive' : 'negative'} strokeWidth={2.25} />
      <ThemedText type="small" themeColor={good ? 'positive' : 'negative'}>
        {pct === null ? 'New' : formatPercent(pct)}
      </ThemedText>
    </View>
  );
}

/** Interactive horizontal bar list breaking a category down by subcategory/type. */
export function SubcategoryBreakdownCard({
  title,
  subtitle = 'Tap one to filter the transactions below',
  emptyMessage,
  category,
  subcategories,
  income,
  selected,
  onSelect,
  style,
}: {
  title: string;
  subtitle?: string;
  emptyMessage?: string;
  category: string;
  subcategories: { subcategory: string | null; amount: number; previous: number }[];
  income: boolean;
  selected?: string;
  onSelect: (subcategory: string) => void;
  style?: ViewStyle;
}) {
  const theme = useTheme();
  const viz = useVizColors();
  const max = Math.max(...subcategories.map((s) => s.amount), 1);

  return (
    <Card title={title} subtitle={subtitle} style={style}>
      {subcategories.length === 0 && emptyMessage ? (
        <ThemedText type="small" themeColor="textSecondary">
          {emptyMessage}
        </ThemedText>
      ) : (
        subcategories.map((s) => {
          const key = s.subcategory;
          const active = key !== null && key === selected;
          const row = (
            <View style={styles.subRow}>
              <View style={styles.labels}>
                <ThemedText type={active ? 'smallBold' : 'small'} style={styles.grow} numberOfLines={1}>
                  {formatSubcategory(key, category)}
                </ThemedText>
                <ChangeIndicator amount={s.amount} previous={s.previous} income={income} />
                <ThemedText type="smallBold" style={styles.numeric}>
                  {formatWholeCurrency(s.amount)}
                </ThemedText>
              </View>
              <View style={[styles.track, { backgroundColor: viz.grid }]}>
                <View
                  style={[
                    styles.fill,
                    { width: `${(Math.max(s.amount, 0) / max) * 100}%`, backgroundColor: active ? theme.tint : viz.series1 },
                  ]}
                />
              </View>
            </View>
          );
          // Transactions without a subcategory can't be filtered on.
          return key === null ? (
            <View key="none">{row}</View>
          ) : (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => onSelect(key)}
              style={({ pressed }) => pressed && styles.pressed}>
              {row}
            </Pressable>
          );
        })
      )}
    </Card>
  );
}

/** Top merchants or deposit sources ranked by amount with period comparison. */
export function SourceBreakdownCard({
  title,
  subtitle,
  emptyMessage,
  rows,
  income,
  style,
}: {
  title: string;
  subtitle: string;
  emptyMessage?: string;
  rows: { name: string; amount: number; previous: number; count: number }[];
  income: boolean;
  style?: ViewStyle;
}) {
  const theme = useTheme();
  return (
    <Card title={title} subtitle={subtitle} style={style}>
      {rows.length === 0 && emptyMessage ? (
        <ThemedText type="small" themeColor="textSecondary">
          {emptyMessage}
        </ThemedText>
      ) : (
        <View>
          {rows.map((m) => (
            <View key={m.name} style={[styles.merchantRow, { borderColor: theme.border }]}>
              <View style={styles.grow}>
                <ThemedText type="small" numberOfLines={1}>
                  {m.name}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {m.count === 1 ? '1 transaction' : `${m.count} transactions`} · {formatWholeCurrency(m.previous)} before
                </ThemedText>
              </View>
              <ChangeIndicator amount={m.amount} previous={m.previous} income={income} />
              <ThemedText type="smallBold" style={styles.numeric}>
                {formatWholeCurrency(m.amount)}
              </ThemedText>
            </View>
          ))}
        </View>
      )}
    </Card>
  );
}

/** Paginated list of cashflow transactions for a category + optional subcategory filter. */
export function CategoryTransactionsCard({
  title,
  emptyMessage,
  category,
  subcategory,
  from,
  to,
  onClearSubcategory,
  onEdit,
}: {
  title: string;
  emptyMessage: string;
  category: string;
  subcategory?: string;
  from: string;
  to: string;
  onClearSubcategory: () => void;
  onEdit: (t: Transaction) => void;
}) {
  const theme = useTheme();
  const query = useTransactions({ category, subcategory, from, to, cashflow: 'true' });
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.transactions) ?? [], [query.data]);
  const total = query.data?.pages[0]?.total ?? 0;

  return (
    <Card
      title={title}
      subtitle={`${subcategory ? `${formatSubcategory(subcategory, category)} · ` : ''}${total.toLocaleString()} · tap one to recategorize`}
      action={subcategory && <Button label="Show all" variant="secondary" size="small" onPress={onClearSubcategory} />}>
      {query.isPending ? (
        <ActivityIndicator />
      ) : query.isError ? (
        <ThemedText themeColor="negative">{query.error.message}</ThemedText>
      ) : rows.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          {emptyMessage}
        </ThemedText>
      ) : (
        <View>
          {rows.map((t) => {
            const inflow = t.amount < 0;
            const sub = formatSubcategory(t.subcategory, t.category);
            const meta = `${formatDate(t.date)} · ${sub} · ${accountDisplayName(fromAccountRef(t))}`;
            return (
              <Pressable
                key={t.id}
                onPress={() => onEdit(t)}
                style={({ pressed }) => [styles.txRow, { borderColor: theme.border }, pressed && styles.pressed]}>
                <View style={styles.grow}>
                  <ThemedText type="small" numberOfLines={1}>
                    {t.merchantName ?? t.name}
                  </ThemedText>
                  <View style={styles.txMetaRow}>
                    <Tooltip text={meta}>
                      <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                        {meta}
                      </ThemedText>
                    </Tooltip>
                    <VerifiedMark verified={t.categoryVerified} byRule={Boolean(t.categoryRuleId)} />
                  </View>
                </View>
                <ThemedText type="small" themeColor={inflow ? 'positive' : 'text'} style={styles.numeric}>
                  {inflow ? '+' : '−'}
                  {formatCurrency(Math.abs(t.amount), t.currency)}
                </ThemedText>
              </Pressable>
            );
          })}
          {query.hasNextPage && (
            <Button
              label="Load more"
              variant="secondary"
              size="small"
              loading={query.isFetchingNextPage}
              onPress={() => void query.fetchNextPage()}
              style={styles.more}
            />
          )}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  change: { flexDirection: 'row', alignItems: 'center', gap: Spacing.half },
  subRow: { gap: Spacing.two },
  labels: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  grow: { flex: 1, minWidth: 0 },
  numeric: { minWidth: 72, textAlign: 'right', fontVariant: ['tabular-nums'] },
  track: { height: 8, borderRadius: 4, overflow: 'hidden' },
  fill: { height: 8, minWidth: 2, borderRadius: 4 },
  merchantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  txRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  txMetaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two, marginTop: Spacing.half },
  pressed: { opacity: 0.6 },
  more: { alignSelf: 'center', marginTop: Spacing.three },
});
