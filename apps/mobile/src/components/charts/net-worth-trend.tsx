import type { NetWorthPoint } from '@meld/shared';
import { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';

import { zeroBasedScale } from '@/components/charts/scale';
import { TimeSeriesChartFrame } from '@/components/charts/time-series-frame';
import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatCurrency, formatDate } from '@/lib/format';

const DEFAULT_HEIGHT = 200;
const Y_AXIS_WIDTH = 52;
const TICKS = 5;
const TOOLTIP_WIDTH = 150;

/** Index of the first point in each calendar month, for x-axis labels. */
function monthStarts(points: NetWorthPoint[]) {
  const starts: number[] = [];
  points.forEach((p, i) => {
    if (i === 0 || p.date.slice(0, 7) !== points[i - 1]!.date.slice(0, 7)) starts.push(i);
  });
  return starts;
}

/** Single-series net worth area chart. One color, no legend; the card title names it. */
export function NetWorthTrend({ points, height = DEFAULT_HEIGHT }: { points: NetWorthPoint[]; height?: number }) {
  const theme = useTheme();
  const viz = useVizColors();

  // Anchor at zero (or below, if net worth dipped negative) so the area reads as magnitude.
  const scale = zeroBasedScale(
    points.map((p) => p.netWorth),
    TICKS,
  );
  const starts = monthStarts(points);
  // Skip the first month's label when it's only a sliver of the range.
  const labeled = starts.filter((i, k) => k > 0 || (starts[1] ?? points.length) - i > points.length / 20);

  const line = (x: (i: number) => number, y: (v: number) => number) =>
    points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.netWorth).toFixed(1)}`).join(' ');

  return (
    <TimeSeriesChartFrame
      points={points}
      emptyMessage="Meld records your net worth once a day. The trend appears after the second day."
      scale={scale}
      height={height}
      yAxisWidth={Y_AXIS_WIDTH}
      tooltipWidth={TOOLTIP_WIDTH}
      xLabelWidth={48}
      labeledIndices={labeled}
      defs={
        <Defs>
          <LinearGradient id="nw-fill" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={viz.trend} stopOpacity={0.22} />
            <Stop offset="1" stopColor={viz.trend} stopOpacity={0.02} />
          </LinearGradient>
        </Defs>
      }
      renderSvgBack={({ x, y }) => {
        const l = line(x, y);
        const area = `${l} L${x(points.length - 1).toFixed(1)},${y(scale.min)} L${x(0).toFixed(1)},${y(scale.min)} Z`;
        return (
          <>
            <Path d={area} fill="url(#nw-fill)" />
            <Path d={l} stroke={viz.trend} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          </>
        );
      }}
      renderSvgFront={({ x, y, shown }) => (
        <Circle
          cx={x(shown)}
          cy={y(points[shown]!.netWorth)}
          r={5}
          fill={viz.trend}
          stroke={theme.backgroundElement}
          strokeWidth={2}
        />
      )}
      renderTooltip={(shown) => {
        const point = points[shown]!;
        return (
          <>
            <ThemedText type="small" themeColor="textSecondary">
              {formatDate(point.date)}
            </ThemedText>
            <ThemedText type="smallBold">{formatCurrency(point.netWorth)}</ThemedText>
          </>
        );
      }}
      accessibilityLabel={(p) => `${formatDate(p.date)}: ${formatCurrency(p.netWorth)}`}
    />
  );
}
