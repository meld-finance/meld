import type { CategoryDetail, Transaction } from '@meld/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Card } from '@/components/card';
import {
  CategoryTransactionsCard,
  ChangeIndicator,
  SourceBreakdownCard,
  SubcategoryBreakdownCard,
} from '@/components/cashflow/category-detail-cards';
import { CategoryEditor } from '@/components/category-editor';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { formatLongDate } from '@/lib/cashflow';
import { formatCategory, formatWholeCurrency } from '@/lib/format';
import { useCategoryDetail } from '@/lib/queries';

/** Merchants listed before the rest are left to the transaction list. */
const TOP_MERCHANTS = 10;
const INCOME = 'INCOME';

/** One cash-flow category over a period: where it went by subcategory and merchant, and the transactions behind it. */
export default function CategoryScreen() {
  const params = useLocalSearchParams<{
    category: string;
    from: string;
    to: string;
    label?: string;
    comparison?: string;
    subcategory?: string;
  }>();
  const { category, from, to } = params;
  const label = params.label ?? `${formatLongDate(from)} – ${formatLongDate(to)}`;
  const comparison = params.comparison ?? 'a year earlier';
  const [subcategory, setSubcategory] = useState<string | undefined>(params.subcategory || undefined);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const detail = useCategoryDetail(category, from, to);
  const name = formatCategory(category);
  const income = category === INCOME;

  const back = (
    <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/spending'))}>
      <ThemedText type="linkPrimary">‹ Cash Flow</ThemedText>
    </Pressable>
  );

  return (
    <Screen title={name} actions={back}>
      <ThemedText themeColor="textSecondary">
        {label} · compared with {comparison}
      </ThemedText>
      {detail.isPending ? (
        <ActivityIndicator style={styles.loading} />
      ) : detail.isError ? (
        <ThemedText themeColor="negative">Couldn’t load {name.toLowerCase()}: {detail.error.message}</ThemedText>
      ) : (
        <>
          <Summary detail={detail.data} comparison={comparison} income={income} />
          {detail.data.subcategories.length > 0 && (
            <SubcategoryBreakdownCard
              title={income ? 'By Type' : 'By Subcategory'}
              category={detail.data.category}
              subcategories={detail.data.subcategories}
              income={income}
              selected={subcategory}
              onSelect={(s) => setSubcategory(s === subcategory ? undefined : s)}
            />
          )}
          {detail.data.merchants.length > 0 && (
            <SourceBreakdownCard
              title={income ? 'By Source' : 'Top Merchants'}
              subtitle={`${Math.min(detail.data.merchants.length, TOP_MERCHANTS)} of ${detail.data.merchants.length} by amount`}
              rows={detail.data.merchants.slice(0, TOP_MERCHANTS).map((m) => ({ ...m, name: m.merchant }))}
              income={income}
            />
          )}
        </>
      )}
      <CategoryTransactionsCard
        title="Transactions"
        emptyMessage="No transactions in this period."
        category={category}
        subcategory={subcategory}
        from={from}
        to={to}
        onClearSubcategory={() => setSubcategory(undefined)}
        onEdit={setEditing}
      />
      <CategoryEditor transaction={editing} onClose={() => setEditing(null)} />
    </Screen>
  );
}

function Summary({ detail, comparison, income }: { detail: CategoryDetail; comparison: string; income: boolean }) {
  const diff = detail.amount - detail.previous;
  return (
    <Card>
      <ThemedText type="small" themeColor="textSecondary">
        {income ? 'Received' : 'Spent'}
      </ThemedText>
      <View style={styles.summaryRow}>
        <ThemedText type="title">{formatWholeCurrency(detail.amount)}</ThemedText>
        <ChangeIndicator amount={detail.amount} previous={detail.previous} income={income} />
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {formatWholeCurrency(detail.previous)} in {comparison}
        {diff !== 0 ? ` (${diff > 0 ? '+' : '−'}${formatWholeCurrency(Math.abs(diff))})` : ''}
      </ThemedText>
    </Card>
  );
}

const styles = StyleSheet.create({
  loading: { marginVertical: Spacing.four },
  summaryRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
});
