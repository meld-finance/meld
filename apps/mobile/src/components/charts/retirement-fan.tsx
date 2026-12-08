import type { ResolvedPartner, SimulationResult } from '@meld/shared';
import { StyleSheet, View } from 'react-native';
import { Circle, Path } from 'react-native-svg';

import { RetirementAgeChartFrame, type HighlightedSpan } from '@/components/charts/retirement-chart-shared';
import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatWholeCurrency } from '@/lib/format';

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
        const rows = [
          { label: '90th pct', value: band.p90, opacity: 0.25, bold: false },
          { label: '75th pct', value: band.p75, opacity: 0.55, bold: false },
          { label: 'Median (50th)', value: band.p50, opacity: 1, bold: true },
          { label: '25th pct', value: band.p25, opacity: 0.55, bold: false },
          { label: '10th pct', value: band.p10, opacity: 0.25, bold: false },
        ];
        return (
          <>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.tipHeader}>
              {partner ? `Age ${band.age} · ${partner.name} ${partner.currentAge + offset} · ${year}` : `Age ${band.age} · ${year}`}
            </ThemedText>
            <View style={styles.bandList}>
              {rows.map((r) => (
                <View key={r.label} style={styles.bandRow}>
                  <View style={styles.bandLeft}>
                    <View style={[styles.swatch, { backgroundColor: viz.trend, opacity: r.opacity }]} />
                    <ThemedText
                      type={r.bold ? 'smallBold' : 'small'}
                      themeColor={r.bold ? 'text' : 'textSecondary'}
                      numberOfLines={1}
                      style={styles.bandText}>
                      {r.label}
                    </ThemedText>
                  </View>
                  <ThemedText
                    type={r.bold ? 'smallBold' : 'small'}
                    themeColor={r.bold ? 'text' : 'textSecondary'}
                    style={[styles.bandText, styles.bandVal]}>
                    {formatWholeCurrency(r.value)}
                  </ThemedText>
                </View>
              ))}
            </View>
          </>
        );
      }}
      accessibilityLabel={(_age, i) => {
        const b = bands[i]!;
        return `Age ${b.age}: 90th percentile ${formatWholeCurrency(b.p90)}, 75th ${formatWholeCurrency(b.p75)}, median ${formatWholeCurrency(b.p50)}, 25th ${formatWholeCurrency(b.p25)}, 10th ${formatWholeCurrency(b.p10)}`;
      }}
    />
  );
}

const styles = StyleSheet.create({
  tipHeader: { fontSize: 12, lineHeight: 16, marginBottom: 2 },
  bandList: { gap: 2 },
  bandRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  bandLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  swatch: { width: 8, height: 8, borderRadius: 2 },
  bandText: { fontSize: 12, lineHeight: 16 },
  bandVal: { fontVariant: ['tabular-nums'] },
});
