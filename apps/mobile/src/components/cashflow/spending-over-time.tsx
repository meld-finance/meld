import type { CategoryMonth } from '@meld/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Card } from '@/components/card';
import { Segmented } from '@/components/cashflow/segmented';
import { niceMax } from '@/components/charts/scale';
import { StackedColumnChart } from '@/components/charts/stacked-columns';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { categoryLabel, foldCategories, OTHER } from '@/lib/cashflow';
import { formatCompactCurrency, formatCurrency, formatMonth, formatWholeCurrency } from '@/lib/format';

const PLOT_HEIGHT = 240;
const BAR_MAX = 36;

type Mode = 'amount' | 'percent';

/** Monthly spending stacked by category; hover a month to read its values in the legend. */
export function SpendingOverTime({
  months,
  slots,
  style,
}: {
  months: CategoryMonth[];
  slots: Map<string, number>;
  style?: object;
}) {
  const viz = useVizColors();
  const [mode, setMode] = useState<Mode>('amount');
  const [active, setActive] = useState<number | null>(null);

  const color = (category: string) => (category === OTHER ? viz.other : viz.categorical[slots.get(category)!]!);
  const stacks = months.map((m) => {
    const parts = foldCategories(m.categories, slots);
    return { month: m.month, parts, total: parts.reduce((s, p) => s + p.amount, 0) };
  });
  const scale = mode === 'percent' ? 100 : niceMax(Math.max(...stacks.map((s) => s.total), 0));
  const shown = stacks[active ?? stacks.length - 1];
  const legend = shown ? shown.parts.filter((p) => p.amount > 0) : [];
  const ticks = mode === 'percent' ? ['100%', '50%', '0%'] : [scale, scale / 2, 0].map((t) => (t ? formatCompactCurrency(t) : '$0'));

  return (
    <Card
      title="Spending Over Time"
      subtitle={`Monthly spending (last ${months.length} months)`}
      style={style}
      action={
        <Segmented
          size="small"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'amount', label: 'Amount' },
            { value: 'percent', label: '%' },
          ]}
        />
      }>
      {shown && (
        <ThemedText type="small" themeColor="textSecondary">
          {formatMonth(shown.month, true)} · {formatWholeCurrency(shown.total)} total
        </ThemedText>
      )}

      <StackedColumnChart
        plotHeight={PLOT_HEIGHT}
        barMax={BAR_MAX}
        ticks={ticks}
        active={active}
        onActiveChange={setActive}
        columns={stacks.map((s) => {
          // Percent mode fills every bar to 100%; reverse so largest category sits on the baseline.
          const denom = mode === 'percent' ? s.total || 1 : scale;
          const visible = s.parts.filter((p) => p.amount > 0);
          return {
            key: s.month,
            denom,
            segments: [...visible].reverse().map((p) => ({
              key: p.category,
              value: p.amount,
              color: color(p.category),
            })),
            labelTop: formatMonth(s.month),
            labelBottom: s.month.slice(0, 4),
            accessibilityLabel: `${formatMonth(s.month, true)}: ${formatCurrency(s.total)}; ${visible
              .map((p) => `${categoryLabel(p.category)} ${formatCurrency(p.amount)}`)
              .join(', ')}`,
          };
        })}
      />

      <View style={styles.legend}>
        {legend.map((p) => (
          <View key={p.category} style={styles.legendItem}>
            <View style={[styles.swatch, { backgroundColor: color(p.category) }]} />
            <ThemedText type="small" themeColor="textSecondary">
              {categoryLabel(p.category)}
            </ThemedText>
            <ThemedText type="small" style={styles.numeric}>
              {mode === 'percent' && shown!.total
                ? `${Math.round((p.amount / shown!.total) * 100)}%`
                : formatWholeCurrency(p.amount)}
            </ThemedText>
          </View>
        ))}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.three, rowGap: Spacing.one },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  swatch: { width: 10, height: 10, borderRadius: 2 },
  numeric: { fontVariant: ['tabular-nums'] },
});
