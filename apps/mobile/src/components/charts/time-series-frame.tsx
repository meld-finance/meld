import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Line } from 'react-native-svg';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatCompactCurrency } from '@/lib/format';

const PAD_TOP = 8;
const END_PAD_X = 6;

export type TimeSeriesScale = {
  min: number;
  max: number;
  ticks: number[];
};

export type TimeSeriesFrameContext = {
  width: number;
  height: number;
  plotW: number;
  x: (i: number) => number;
  y: (v: number) => number;
  shown: number;
  active: number | null;
};

/** Formats an ISO YYYY-MM-DD date as a short month axis label ("Jan" or "Jan '26"). */
export function formatMonthLabel(date: string, multiYear: boolean): string {
  return new Date(`${date}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    year: multiYear ? '2-digit' : undefined,
  });
}

/** Shared responsive time-series line/area chart frame with Y ticks, cursor, tooltip, and month axis. */
export function TimeSeriesChartFrame<T extends { date: string }>({
  points,
  emptyMessage,
  scale,
  height,
  yAxisWidth,
  tooltipWidth,
  xLabelWidth,
  labeledIndices,
  wrapStyle,
  renderHeader,
  defs,
  renderSvgBack,
  renderSvgFront,
  renderTooltip,
  accessibilityLabel,
}: {
  points: T[];
  emptyMessage: string;
  scale: TimeSeriesScale;
  height: number;
  yAxisWidth: number;
  tooltipWidth: number;
  xLabelWidth: number;
  labeledIndices: number[];
  wrapStyle?: StyleProp<ViewStyle>;
  renderHeader?: (shown: number, active: number | null) => ReactNode;
  defs?: ReactNode;
  renderSvgBack: (ctx: TimeSeriesFrameContext) => ReactNode;
  renderSvgFront: (ctx: TimeSeriesFrameContext) => ReactNode;
  renderTooltip: (shown: number) => ReactNode;
  accessibilityLabel: (point: T, index: number) => string;
}) {
  const theme = useTheme();
  const viz = useVizColors();
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  if (points.length < 2) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        {emptyMessage}
      </ThemedText>
    );
  }

  const { min, max, ticks } = scale;
  const plotW = Math.max(width - END_PAD_X * 2, 1);
  const x = (i: number) => END_PAD_X + (i / (points.length - 1)) * plotW;
  const y = (v: number) => PAD_TOP + (1 - (v - min) / (max - min)) * (height - PAD_TOP);

  const multiYear = points[0]!.date.slice(0, 4) !== points.at(-1)!.date.slice(0, 4);
  const shown = active ?? points.length - 1;
  const ctx: TimeSeriesFrameContext = { width, height, plotW, x, y, shown, active };

  return (
    <View style={wrapStyle}>
      {renderHeader?.(shown, active)}
      <View style={styles.row}>
        <View style={[styles.yAxis, { width: yAxisWidth, height }]}>
          {ticks.map((t) => (
            <ThemedText key={t} type="small" themeColor="textSecondary" style={[styles.yLabel, { top: y(t) - 10 }]}>
              {formatCompactCurrency(t)}
            </ThemedText>
          ))}
        </View>
        <View style={styles.plot} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          <View style={{ height }}>
            {width > 0 && (
              <Svg width={width} height={height}>
                {defs}
                {ticks.map((t) => (
                  <Line key={t} x1={0} x2={width} y1={y(t)} y2={y(t)} stroke={viz.grid} strokeWidth={1} />
                ))}
                {renderSvgBack(ctx)}
                {active !== null && <Line x1={x(shown)} x2={x(shown)} y1={0} y2={height} stroke={viz.axis} strokeWidth={1} />}
                {renderSvgFront(ctx)}
              </Svg>
            )}
            {active !== null && width > 0 && (
              <ThemedView
                type="backgroundElement"
                pointerEvents="none"
                style={[
                  styles.tooltip,
                  {
                    width: tooltipWidth,
                    borderColor: theme.border,
                    left: Math.min(Math.max(x(shown) - tooltipWidth / 2, 0), width - tooltipWidth),
                  },
                ]}>
                {renderTooltip(shown)}
              </ThemedView>
            )}
            <View style={StyleSheet.absoluteFill}>
              <View style={styles.slices}>
                {points.map((p, i) => (
                  <Pressable
                    key={p.date}
                    style={styles.slice}
                    onHoverIn={() => setActive(i)}
                    onHoverOut={() => setActive(null)}
                    onPressIn={() => setActive(i)}
                    onPressOut={() => setActive(null)}
                    accessibilityLabel={accessibilityLabel(p, i)}
                  />
                ))}
              </View>
            </View>
          </View>
          <View style={styles.xAxis}>
            {width > 0 &&
              labeledIndices.map((i) => (
                <ThemedText
                  key={i}
                  type="small"
                  themeColor="textSecondary"
                  style={[
                    styles.xLabel,
                    {
                      width: xLabelWidth,
                      left: Math.min(Math.max(x(i) - xLabelWidth / 2, 0), width - xLabelWidth),
                    },
                  ]}>
                  {formatMonthLabel(points[i]!.date, multiYear)}
                </ThemedText>
              ))}
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  yAxis: {},
  yLabel: { position: 'absolute', left: 0, fontSize: 12 },
  plot: { flex: 1 },
  slices: { flex: 1, flexDirection: 'row' },
  slice: { flex: 1 },
  xAxis: { height: 20, marginTop: Spacing.two },
  xLabel: { position: 'absolute', textAlign: 'center', fontSize: 12 },
  tooltip: {
    position: 'absolute',
    top: 0,
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.two,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
});
