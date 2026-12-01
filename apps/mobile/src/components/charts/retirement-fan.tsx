import type { ResolvedPartner, SimulationResult } from '@meld/shared';
import { Circle, Path } from 'react-native-svg';

import { RetirementAgeChartFrame, type HighlightedSpan } from '@/components/charts/retirement-chart-shared';
import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatCompactCurrency, formatWholeCurrency } from '@/lib/format';

type Band = SimulationResult['bands'][number];

/** The range of simulated balances by age: the middle half darker, 10th to 90th percentile lighter, the median as a line. */
export function RetirementFan({
  bands,
  retirementAge,
  partner = null,
  activeAge,
  onActiveAgeChange,
  highlightedSpan = null,
}: {
  bands: Band[];
  retirementAge: number;
  partner?: Pick<ResolvedPartner, 'name' | 'currentAge' | 'retirementAge' | 'retirementAgeInYours'> | null;
  activeAge?: number | null;
  onActiveAgeChange?: (age: number | null) => void;
  highlightedSpan?: HighlightedSpan | null;
}) {
  const theme = useTheme();
  const viz = useVizColors();

  if (bands.length < 2) return null;

  const ages = bands.map((b) => b.age);
  const minAge = ages[0]!;

  const path = (x: (i: number) => number, y: (v: number) => number, pick: (b: Band) => number) =>
    bands.map((b, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(pick(b)).toFixed(1)}`).join(' ');
  /** Closed shape between two percentiles: along the top, back along the bottom. */
  const area = (x: (i: number) => number, y: (v: number) => number, top: (b: Band) => number, bottom: (b: Band) => number) =>
    `${path(x, y, top)} ${[...bands]
      .map((b, i) => [b, i] as const)
      .reverse()
      .map(([b, i]) => `L${x(i).toFixed(1)},${y(bottom(b)).toFixed(1)}`)
      .join(' ')} Z`;

  return (
    <RetirementAgeChartFrame
      ages={ages}
      scaleValues={bands.flatMap((b) => [b.p10, b.p90])}
      retirementAge={retirementAge}
      partner={partner}
      activeAge={activeAge}
      onActiveAgeChange={onActiveAgeChange}
      highlightedSpan={highlightedSpan}
      renderBack={(ctx) => (
        <>
          <Path d={area(ctx.x, ctx.y, (b) => b.p90, (b) => b.p10)} fill={viz.trend} fillOpacity={0.12} />
          <Path d={area(ctx.x, ctx.y, (b) => b.p75, (b) => b.p25)} fill={viz.trend} fillOpacity={0.22} />
        </>
      )}
      renderMid={(ctx) => (
        <Path d={path(ctx.x, ctx.y, (b) => b.p50)} stroke={viz.trend} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
      )}
      renderFront={(ctx) => (
        <Circle cx={ctx.x(ctx.shown)} cy={ctx.y(bands[ctx.shown]!.p50)} r={5} fill={viz.trend} stroke={theme.backgroundElement} strokeWidth={2} />
      )}
      renderTooltip={(ctx) => {
        const band = bands[ctx.shown]!;
        const offset = band.age - minAge;
        const year = new Date().getFullYear() + offset;
        return (
          <>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {partner ? `Age ${band.age} · ${partner.name} ${partner.currentAge + offset} · ${year}` : `Age ${band.age} · ${year}`}
            </ThemedText>
            <ThemedText type="smallBold">{formatWholeCurrency(band.p50)} median</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {formatCompactCurrency(band.p10)} to {formatCompactCurrency(band.p90)}
            </ThemedText>
          </>
        );
      }}
      accessibilityLabel={(_age, i) => {
        const b = bands[i]!;
        return `Age ${b.age}: median ${formatWholeCurrency(b.p50)}, 10th to 90th percentile ${formatWholeCurrency(b.p10)} to ${formatWholeCurrency(b.p90)}`;
      }}
    />
  );
}
