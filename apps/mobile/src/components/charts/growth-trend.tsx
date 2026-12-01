import { StyleSheet, View } from 'react-native';
import { Circle, Path } from 'react-native-svg';

import { fittedScale } from '@/components/charts/scale';
import { TimeSeriesChartFrame } from '@/components/charts/time-series-frame';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatDate, formatWholeCurrency } from '@/lib/format';

const HEIGHT = 220;
const Y_AXIS_WIDTH = 56;
const TICKS = 5;
const TOOLTIP_WIDTH = 190;

export type GrowthPoint = {
  date: string;
  value: number;
  /** The starting value plus every deposit since, less withdrawals. */
  contributed: number;
};

/** Index of the first point in each month (or each quarter, over long ranges), for x-axis labels. */
function labelStarts(points: GrowthPoint[]) {
  const quarterly = points.length > 1 && Date.parse(points.at(-1)!.date) - Date.parse(points[0]!.date) > 400 * 86_400_000;
  const starts: number[] = [];
  points.forEach((p, i) => {
    const month = Number(p.date.slice(5, 7));
    if (i > 0 && p.date.slice(0, 7) !== points[i - 1]!.date.slice(0, 7) && (!quarterly || month % 3 === 1)) starts.push(i);
  });
  return starts;
}

/** Portfolio value against the money put in; the gap between them is what markets earned. */
export function GrowthTrend({ points }: { points: GrowthPoint[] }) {
  const theme = useTheme();
  const viz = useVizColors();

  const colors = { value: viz.series1, contributed: viz.series2 };
  const scale = fittedScale(
    points.flatMap((p) => [p.value, p.contributed]),
    TICKS,
  );

  const line = (key: 'value' | 'contributed', x: (i: number) => number, y: (v: number) => number) =>
    points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');

  return (
    <TimeSeriesChartFrame
      points={points}
      emptyMessage="Not enough history for this period yet."
      scale={scale}
      height={HEIGHT}
      yAxisWidth={Y_AXIS_WIDTH}
      tooltipWidth={TOOLTIP_WIDTH}
      xLabelWidth={56}
      labeledIndices={labelStarts(points)}
      wrapStyle={styles.wrap}
      renderHeader={(shown, active) => {
        const point = points[shown]!;
        const gain = point.value - point.contributed;
        return (
          <View style={styles.legend}>
            <LegendItem color={colors.value} label="Portfolio value" value={point.value} />
            <LegendItem color={colors.contributed} label="Money put in" value={point.contributed} dashed />
            <ThemedText type="small" themeColor="textSecondary">
              Gain{' '}
              <ThemedText type="smallBold" themeColor={gain >= 0 ? 'positive' : 'negative'}>
                {gain >= 0 ? '+' : '−'}
                {formatWholeCurrency(Math.abs(gain))}
              </ThemedText>
              {active === null ? '' : ` · ${formatDate(point.date)}`}
            </ThemedText>
          </View>
        );
      }}
      renderSvgBack={({ x, y }) => {
        const valueLine = line('value', x, y);
        const contributedLine = line('contributed', x, y);
        // Shade between the lines: the gain (or loss) at each point.
        const between = `${valueLine} ${[...points]
          .map((_p, k) => {
            const i = points.length - 1 - k;
            return `L${x(i).toFixed(1)},${y(points[i]!.contributed).toFixed(1)}`;
          })
          .join(' ')} Z`;
        return (
          <>
            <Path d={between} fill={viz.seriesWash} />
            <Path
              d={contributedLine}
              stroke={colors.contributed}
              strokeWidth={2}
              strokeDasharray="6 4"
              fill="none"
              strokeLinejoin="round"
            />
            <Path d={valueLine} stroke={colors.value} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          </>
        );
      }}
      renderSvgFront={({ x, y, shown }) => {
        const point = points[shown]!;
        return (
          <>
            <Circle cx={x(shown)} cy={y(point.contributed)} r={4} fill={colors.contributed} stroke={theme.backgroundElement} strokeWidth={2} />
            <Circle cx={x(shown)} cy={y(point.value)} r={5} fill={colors.value} stroke={theme.backgroundElement} strokeWidth={2} />
          </>
        );
      }}
      renderTooltip={(shown) => {
        const point = points[shown]!;
        return (
          <>
            <ThemedText type="small" themeColor="textSecondary">
              {formatDate(point.date)}
            </ThemedText>
            <ThemedText type="small">
              Value <ThemedText type="smallBold">{formatWholeCurrency(point.value)}</ThemedText>
            </ThemedText>
            <ThemedText type="small">
              Put in <ThemedText type="smallBold">{formatWholeCurrency(point.contributed)}</ThemedText>
            </ThemedText>
          </>
        );
      }}
      accessibilityLabel={(p) =>
        `${formatDate(p.date)}: value ${formatWholeCurrency(p.value)}, put in ${formatWholeCurrency(p.contributed)}`
      }
    />
  );
}

function LegendItem({ color, label, value, dashed }: { color: string; label: string; value: number; dashed?: boolean }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.swatch, dashed ? { borderColor: color, borderTopWidth: 2, borderStyle: 'dashed' } : { backgroundColor: color }]} />
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText type="smallBold" style={styles.numeric}>
        {formatWholeCurrency(value)}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.three },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: Spacing.three, rowGap: Spacing.one },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  swatch: { width: 14, height: 2, borderRadius: 1 },
  numeric: { fontVariant: ['tabular-nums'] },
});
