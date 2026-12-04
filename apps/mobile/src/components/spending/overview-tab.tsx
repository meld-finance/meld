import { Link } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';

import { Card } from '@/components/card';
import { CategoryExplorer } from '@/components/cashflow/category-explorer';
import { InsightsPanel, QuickQuestions } from '@/components/cashflow/insights-panel';
import { KpiTiles } from '@/components/cashflow/kpi-tiles';
import { PeriodControls } from '@/components/cashflow/period-controls';
import { SpendingBreakdown } from '@/components/cashflow/spending-breakdown';
import { SpendingOverTime } from '@/components/cashflow/spending-over-time';
import { TopCategories } from '@/components/cashflow/top-categories';
import { TopMovers } from '@/components/cashflow/top-movers';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import {
  cashflowInsights,
  categorySlots,
  foldCategories,
  openCategory,
  periodFor,
  today,
  topMovers,
  type PeriodMode,
} from '@/lib/cashflow';
import { currentMonth } from '@/lib/format';
import { useCashflowPeriod, useSpendingByMonth } from '@/lib/queries';
import { useContentWidth } from '@/lib/chat-panel';

/** Months of history in the stacked chart. */
const HISTORY_MONTHS = 12;
/** Window width at which insights move beside the dashboard instead of below the header. */
const SIDE_PANEL_MIN_WIDTH = 1280;
/** Below this the Top Movers notes column is dropped. */
const NOTES_MIN_WIDTH = 900;

/** Cash flow for a period: totals, trends, and where spending went. */
export function OverviewTab({ header, onOpenIncome }: { header: ReactNode; onOpenIncome?: () => void }) {
  const width = useContentWidth();
  const [mode, setMode] = useState<PeriodMode>('ytd');
  const [month, setMonth] = useState(currentMonth);
  const p = periodFor(mode, month);
  const year = Number(today().slice(0, 4));

  const period = useCashflowPeriod(p.from, p.to);
  const history = useSpendingByMonth(HISTORY_MONTHS, p.to.slice(0, 7));
  const refreshing = period.isRefetching || history.isRefetching;
  const onRefresh = () => void Promise.all([period.refetch(), history.refetch()]);
  const sidePanel = width >= SIDE_PANEL_MIN_WIDTH;

  const controls = (
    <PeriodControls
      mode={mode}
      onModeChange={setMode}
      month={month}
      onMonthChange={setMonth}
      from={p.from}
      to={p.to}
      year={year}
    />
  );

  const data = period.data;
  const slots = categorySlots(data?.categories ?? []);
  const insights = data ? cashflowInsights(data, p) : [];
  const side = (
    <View style={[styles.side, sidePanel && styles.sideWide]}>
      <InsightsPanel insights={insights} />
      <QuickQuestions />
    </View>
  );

  const dashboard = period.isPending ? (
    <ThemedText themeColor="textSecondary">Loading…</ThemedText>
  ) : period.isError ? (
    <ThemedText themeColor="negative">Couldn’t load cash flow: {period.error.message}</ThemedText>
  ) : (
    <>
      <KpiTiles period={data!} p={p} onOpenIncome={onOpenIncome} />

      <View style={styles.columns}>
        {history.isError ? (
          <Card title="Spending Over Time" style={styles.wideColumn}>
            <ThemedText themeColor="negative">{history.error.message}</ThemedText>
          </Card>
        ) : (
          history.data && <SpendingOverTime months={history.data} slots={slots} style={styles.wideColumn} />
        )}
        {data!.spending > 0 ? (
          <SpendingBreakdown
            parts={foldCategories(
              data!.categories.filter((c) => c.amount > 0),
              slots,
            )}
            others={data!.categories.filter((c) => c.amount > 0 && !slots.has(c.category))}
            total={data!.spending}
            slots={slots}
            periodLabel={p.label}
            onSelect={(c) => openCategory(c, p)}
            style={styles.narrowColumn}
          />
        ) : (
          <Card title="Spending Breakdown" subtitle={p.label} style={styles.narrowColumn}>
            <ThemedText type="small" themeColor="textSecondary">
              No spending in this period.
            </ThemedText>
            <Link href={{ pathname: '/spending', params: { tab: 'transactions' } }}>
              <ThemedText type="small" themeColor="tint">
                Transactions →
              </ThemedText>
            </Link>
          </Card>
        )}
      </View>

      <View style={styles.columns}>
        <TopMovers
          movers={topMovers(data!)}
          slots={slots}
          periodLabel={p.label}
          comparison={p.comparison}
          showNotes={width >= NOTES_MIN_WIDTH}
          onSelect={(c) => openCategory(c, p)}
          style={styles.wideColumn}
        />
        {data!.spending > 0 && (
          <TopCategories
            categories={data!.categories}
            total={data!.spending}
            slots={slots}
            periodLabel={p.label}
            onSelect={(c) => openCategory(c, p)}
            style={styles.narrowColumn}
          />
        )}
      </View>
    </>
  );

  const explorer =
    !period.isPending && !period.isError && data ? (
      <CategoryExplorer
        period={data}
        p={p}
        slots={slots}
        width={width}
        onSelectCategory={(category, sub) => openCategory(category, p, sub)}
        onOpenIncome={onOpenIncome}
      />
    ) : null;

  const footnote =
    !period.isPending && !period.isError ? (
      <ThemedText type="small" themeColor="textSecondary">
        Cash and credit card accounts only; transfers and card payments are excluded. Income reflects net deposits hitting your accounts (after taxes and payroll deductions).
      </ThemedText>
    ) : null;

  return (
    <Screen wide refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      {header}
      {controls}
      {sidePanel ? (
        <>
          <View style={styles.split}>
            <View style={styles.main}>{dashboard}</View>
            {side}
          </View>
          {explorer}
          {footnote}
        </>
      ) : (
        <>
          {dashboard}
          {explorer}
          {side}
          {footnote}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  split: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  main: { flex: 1, minWidth: 0, gap: Spacing.three },
  side: { gap: Spacing.three },
  sideWide: { width: 380 },
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  wideColumn: { flexGrow: 3, flexBasis: 460 },
  narrowColumn: { flexGrow: 2, flexBasis: 300 },
});
