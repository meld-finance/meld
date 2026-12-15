import type { BudgetStatus, CashflowPeriod, CategoryMonth } from '@meld/shared';
import { Link } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { Card } from '@/components/card';
import { BudgetSankeyCard } from '@/components/cashflow/budget-sankey-card';
import { CategoryExplorer } from '@/components/cashflow/category-explorer';
import { KpiTiles } from '@/components/cashflow/kpi-tiles';
import { PeriodControls } from '@/components/cashflow/period-controls';
import { SpendingBreakdown } from '@/components/cashflow/spending-breakdown';
import { SpendingOverTime } from '@/components/cashflow/spending-over-time';
import { TopCategories } from '@/components/cashflow/top-categories';
import { TopMovers } from '@/components/cashflow/top-movers';
import { Icon } from '@/components/icon';
import { Screen, useScreenScroll } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  categorySlots,
  foldCategories,
  openCategory,
  periodFor,
  today,
  topMovers,
  type Period,
  type PeriodMode,
} from '@/lib/cashflow';
import { useContentWidth } from '@/lib/chat-panel';
import { currentMonth } from '@/lib/format';
import { useBudgets, useCashflowPeriod, useSpendingByMonth } from '@/lib/queries';

/** Months of history in the stacked chart. */
const HISTORY_MONTHS = 12;
/** Below this the Top Movers notes column is dropped. */
const NOTES_MIN_WIDTH = 900;

/** Cash flow for a period: totals, trends, and where spending went. */
export function OverviewTab({
  header,
  onOpenIncome,
  onOpenBudgets,
}: {
  header: ReactNode;
  onOpenIncome?: () => void;
  onOpenBudgets?: () => void;
}) {
  const width = useContentWidth();
  const [mode, setMode] = useState<PeriodMode>('ytd');
  const [month, setMonth] = useState(currentMonth);
  const p = periodFor(mode, month);
  const year = Number(today().slice(0, 4));

  const period = useCashflowPeriod(p.from, p.to);
  const history = useSpendingByMonth(HISTORY_MONTHS, p.to.slice(0, 7));
  const budgets = useBudgets(p.to.slice(0, 7));
  const refreshing = period.isRefetching || history.isRefetching || budgets.isRefetching;
  const onRefresh = () => void Promise.all([period.refetch(), history.refetch(), budgets.refetch()]);

  return (
    <Screen wide refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <OverviewBody
        header={header}
        mode={mode}
        onModeChange={setMode}
        month={month}
        onMonthChange={setMonth}
        p={p}
        year={year}
        width={width}
        data={period.data}
        isPending={period.isPending}
        isError={period.isError}
        errorMessage={period.error?.message}
        historyData={history.data}
        historyError={history.isError ? history.error.message : undefined}
        budgets={budgets.data ?? []}
        onOpenIncome={onOpenIncome}
        onOpenBudgets={onOpenBudgets}
      />
    </Screen>
  );
}

function OverviewBody({
  header,
  mode,
  onModeChange,
  month,
  onMonthChange,
  p,
  year,
  width,
  data,
  isPending,
  isError,
  errorMessage,
  historyData,
  historyError,
  budgets,
  onOpenIncome,
  onOpenBudgets,
}: {
  header: ReactNode;
  mode: PeriodMode;
  onModeChange: (m: PeriodMode) => void;
  month: string;
  onMonthChange: (m: string) => void;
  p: Period;
  year: number;
  width: number;
  data: CashflowPeriod | undefined;
  isPending: boolean;
  isError: boolean;
  errorMessage?: string;
  historyData: CategoryMonth[] | undefined;
  historyError?: string;
  budgets: readonly BudgetStatus[];
  onOpenIncome?: () => void;
  onOpenBudgets?: () => void;
}) {
  const theme = useTheme();
  const screenScroll = useScreenScroll();
  const explorerY = useRef(0);
  const slots = categorySlots(data?.categories ?? []);

  const scrollToExplorer = () => {
    screenScroll.scrollTo(Math.max(0, explorerY.current - Spacing.three), true);
  };

  return (
    <>
      {header}

      <View style={styles.controlsRow}>
        <PeriodControls
          mode={mode}
          onModeChange={onModeChange}
          month={month}
          onMonthChange={onMonthChange}
          from={p.from}
          to={p.to}
          year={year}
        />
        {data && (
          <Pressable
            accessibilityRole="button"
            onPress={scrollToExplorer}
            style={({ hovered, pressed }) => [
              styles.jumpBtn,
              {
                backgroundColor: theme.backgroundElement,
                borderColor: hovered ? theme.tint : theme.border,
              },
              pressed && styles.pressed,
            ]}>
            <ThemedText type="smallBold" themeColor="tint">
              All categories & income
            </ThemedText>
            <Icon name="arrowDown" size={16} themeColor="tint" />
          </Pressable>
        )}
      </View>

      {isPending ? (
        <ThemedText themeColor="textSecondary">Loading…</ThemedText>
      ) : isError ? (
        <ThemedText themeColor="negative">Couldn’t load cash flow: {errorMessage}</ThemedText>
      ) : (
        <>
          <KpiTiles period={data!} p={p} onOpenIncome={onOpenIncome} onOpenSpending={scrollToExplorer} />

          <BudgetSankeyCard
            period={data!}
            budgets={budgets}
            p={p}
            mode={mode}
            slots={slots}
            context="overview"
            onSelectCategory={(category, sub) => openCategory(category, p, sub)}
            onSelectIncome={(sub) => (sub ? openCategory('INCOME', p, sub) : onOpenIncome?.())}
            onOpenBudgets={onOpenBudgets}
          />

          <View style={styles.columns}>
            {historyError ? (
              <Card title="Spending Over Time" style={styles.wideColumn}>
                <ThemedText themeColor="negative">{historyError}</ThemedText>
              </Card>
            ) : (
              historyData && <SpendingOverTime months={historyData} slots={slots} style={styles.wideColumn} />
            )}
            {data!.spending > 0 ? (
              <SpendingBreakdown
                parts={foldCategories(
                  data!.categories.filter((c) => c.amount > 0),
                  slots,
                )}
                others={data!.categories.filter((c) => c.amount > 0 && !slots.has(c.category))}
                categories={data!.categories}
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

          <View
            onLayout={(e) => {
              explorerY.current = e.nativeEvent.layout.y;
            }}>
            <CategoryExplorer
              period={data!}
              p={p}
              slots={slots}
              width={width}
              onSelectCategory={(category, sub) => openCategory(category, p, sub)}
              onOpenIncome={onOpenIncome}
            />
          </View>

          <ThemedText type="small" themeColor="textSecondary">
            Cash and credit card accounts only; transfers and card payments are excluded. Income reflects net deposits hitting your accounts (after taxes and payroll deductions).
          </ThemedText>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  controlsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  jumpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  pressed: { opacity: 0.7 },
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  wideColumn: { flexGrow: 3, flexBasis: 460 },
  narrowColumn: { flexGrow: 2, flexBasis: 300 },
});
