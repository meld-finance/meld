import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useVizColors } from '@/hooks/use-viz-colors';

const GAP = 2;

export type StackedColumnSegment = {
  key: string;
  value: number;
  color: string;
};

export type StackedColumnItem = {
  key: string;
  denom: number;
  segments: StackedColumnSegment[];
  labelTop: string;
  labelBottom?: string;
  accessibilityLabel: string;
};

/** Shared stacked vertical bar plot with Y ticks, gridlines, hover dimming, and X-axis labels. */
export function StackedColumnChart({
  plotHeight,
  barMax,
  stackMaxWidth,
  stackPadHorizontal = Spacing.two,
  minSegmentHeight = 1,
  ticks,
  columns,
  active,
  onActiveChange,
  compactLabels = false,
}: {
  plotHeight: number;
  barMax: number;
  stackMaxWidth?: number;
  stackPadHorizontal?: number;
  minSegmentHeight?: number;
  ticks: string[];
  columns: StackedColumnItem[];
  active: number | null;
  onActiveChange: (index: number | null) => void;
  compactLabels?: boolean;
}) {
  const viz = useVizColors();
  const maxWidth = stackMaxWidth ?? barMax + stackPadHorizontal * 2;

  return (
    <>
      <View style={styles.plotRow}>
        <View style={[styles.yAxis, { height: plotHeight }]}>
          {ticks.map((t) => (
            <ThemedText key={t} type="small" style={{ color: viz.muted }}>
              {t}
            </ThemedText>
          ))}
        </View>
        <View style={[styles.plot, { height: plotHeight }]}>
          <View style={[styles.grid, { top: 0, backgroundColor: viz.grid }]} />
          <View style={[styles.grid, { top: plotHeight / 2, backgroundColor: viz.grid }]} />
          <View style={styles.columns}>
            {columns.map((col, i) => {
              const visible = col.segments.filter((s) => s.value > 0);
              return (
                <Pressable
                  key={col.key}
                  style={styles.column}
                  onHoverIn={() => onActiveChange(i)}
                  onHoverOut={() => onActiveChange(null)}
                  onPressIn={() => onActiveChange(i)}
                  accessibilityLabel={col.accessibilityLabel}>
                  <View
                    style={[
                      styles.stack,
                      { maxWidth, paddingHorizontal: stackPadHorizontal },
                      active !== null && active !== i && styles.dimmed,
                    ]}>
                    {visible.map((s, j) => (
                      <View
                        key={s.key}
                        style={[
                          styles.segment,
                          j === 0 && styles.top,
                          {
                            height: Math.max((s.value / col.denom) * plotHeight - GAP, minSegmentHeight),
                            backgroundColor: s.color,
                          },
                        ]}
                      />
                    ))}
                  </View>
                </Pressable>
              );
            })}
          </View>
          <View style={[styles.baseline, { backgroundColor: viz.axis }]} />
        </View>
      </View>

      <View style={styles.plotRow}>
        <View style={styles.yAxis} />
        <View style={styles.xLabels}>
          {columns.map((col) => (
            <View key={col.key} style={[styles.xLabel, compactLabels && styles.xLabelCompact]}>
              {(col.labelTop !== '' || compactLabels) && (
                <ThemedText
                  type="small"
                  style={[compactLabels ? styles.xTextCompact : styles.xText, { color: viz.muted }]}
                  numberOfLines={compactLabels ? 1 : undefined}>
                  {col.labelTop}
                </ThemedText>
              )}
              {col.labelBottom !== undefined && (
                <ThemedText
                  type="small"
                  style={[compactLabels ? styles.xTextCompact : styles.xText, { color: viz.muted }]}
                  numberOfLines={compactLabels ? 1 : undefined}>
                  {col.labelBottom}
                </ThemedText>
              )}
            </View>
          ))}
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  plotRow: { flexDirection: 'row', gap: Spacing.two },
  yAxis: { width: 44, justifyContent: 'space-between', alignItems: 'flex-end' },
  plot: { flex: 1, justifyContent: 'flex-end' },
  grid: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth },
  baseline: { height: 1 },
  columns: { ...StyleSheet.absoluteFill, flexDirection: 'row' },
  column: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  stack: { width: '100%', gap: GAP },
  dimmed: { opacity: 0.4 },
  segment: { width: '100%' },
  top: { borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  xLabels: { flex: 1, flexDirection: 'row' },
  xLabel: { flex: 1, alignItems: 'center' },
  xLabelCompact: { minWidth: 0 },
  xText: { fontSize: 12, lineHeight: 16 },
  xTextCompact: { fontSize: 11, lineHeight: 15 },
});
