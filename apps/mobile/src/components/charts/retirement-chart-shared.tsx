import type { LifeEventKind, ResolvedPartner, RetirementCashFlowYear } from '@meld/shared';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Line, Rect } from 'react-native-svg';

import { zeroBasedScale } from '@/components/charts/scale';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing, type Accent } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatCompactCurrency } from '@/lib/format';

export const CHART_GEOMETRY = {
  height: 220,
  padTop: 22,
  endPadX: 6,
  yAxisWidth: 52,
  ticks: 5,
  tooltipWidth: 204,
} as const;

export type ProjectionEventMarker = {
  key?: number;
  label: string;
  kind: LifeEventKind;
  startAge: number;
  endAge: number | null;
  annualChange: number;
  monthly: boolean;
};

export type HighlightedSpan = {
  startAge: number;
  endAge: number | null;
  color: string;
};

export const KIND_ACCENT: Record<LifeEventKind, Accent> = {
  spending: 'orange',
  income: 'green',
  saving: 'blue',
  once: 'purple',
};

export function isEventActiveAtAge(e: ProjectionEventMarker, age: number): boolean {
  if (e.kind === 'once') return e.startAge === age;
  return age >= e.startAge && (e.endAge === null || age < e.endAge);
}

/** Compact dollar change string for chart tooltips and timeline pills, e.g. "−$1K/mo", "+$24K/yr", "−$60K". */
export function formatEventDelta(e: Pick<ProjectionEventMarker, 'kind' | 'annualChange' | 'monthly'>): string {
  const sign = e.annualChange < 0 ? '−' : '+';
  if (e.kind === 'once') return `${sign}${formatCompactCurrency(Math.abs(e.annualChange))}`;
  const raw = e.monthly ? Math.abs(e.annualChange) / 12 : Math.abs(e.annualChange);
  return `${sign}${formatCompactCurrency(raw)}/${e.monthly ? 'mo' : 'yr'}`;
}

/** Pixel x & width of a span highlight band inside an SVG of plot width `plotW`. */
export function spanRectX(
  span: HighlightedSpan,
  minAge: number,
  maxAge: number,
  plotW: number,
  endPadX: number,
): { x: number; width: number } | null {
  const ageSpan = Math.max(maxAge - minAge, 1);
  const clampedStart = Math.max(minAge, Math.min(maxAge, span.startAge));
  const clampedEnd = span.endAge === null ? maxAge : Math.max(clampedStart, Math.min(maxAge, span.endAge));
  const xAt = (age: number) => endPadX + ((age - minAge) / ageSpan) * plotW;
  const startX = xAt(clampedStart);
  const endX = xAt(clampedEnd);
  const minW = 8;
  const width = Math.max(minW, endX - startX);
  const x = endX - startX < minW ? Math.max(0, startX - minW / 2) : startX;
  return { x, width };
}

/** X-axis tick row aligned under the plot with an "Age" label under the y-axis gutter. */
export function ChartAgeAxis({
  ages,
  labeledIndices,
  width,
  xAtIndex,
}: {
  ages: number[];
  labeledIndices: number[];
  width: number;
  xAtIndex: (i: number) => number;
}) {
  return (
    <View style={styles.axisRow}>
      <View style={styles.yGutter}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.axisCaption}>
          Age
        </ThemedText>
      </View>
      <View style={styles.xAxis}>
        {width > 0 &&
          labeledIndices.map((i) => (
            <ThemedText
              key={i}
              type="small"
              themeColor="textSecondary"
              style={[styles.xLabel, { left: Math.min(Math.max(xAtIndex(i) - 24, 0), width - 48) }]}>
              {ages[i]}
            </ThemedText>
          ))}
      </View>
    </View>
  );
}

/** Active life-events list rendered inside chart tooltips (up to 3 items + overflow count). */
export function TooltipActiveEvents({ events }: { events: ProjectionEventMarker[] }) {
  const accents = useAccents();
  if (events.length === 0) return null;
  const shown = events.slice(0, 3);
  const extra = events.length - shown.length;
  return (
    <View style={styles.eventList}>
      {shown.map((e, i) => {
        const color = accents[KIND_ACCENT[e.kind]].fg;
        return (
          <View key={`${e.key ?? e.label}-${i}`} style={styles.eventLine}>
            <View style={[styles.dot, { backgroundColor: color }]} />
            <ThemedText type="small" numberOfLines={1} style={[styles.eventText, { color }]}>
              {e.label} · {formatEventDelta(e)}
            </ThemedText>
          </View>
        );
      })}
      {extra > 0 && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.extraText}>
          +{extra} more
        </ThemedText>
      )}
    </View>
  );
}

/** Clamped floating tooltip shell used by both Balance and Cash flow charts. */
export function ChartTooltipBox({
  anchorX,
  plotWidth,
  children,
}: {
  anchorX: number;
  plotWidth: number;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const left = Math.min(Math.max(anchorX - CHART_GEOMETRY.tooltipWidth / 2, 0), Math.max(0, plotWidth - CHART_GEOMETRY.tooltipWidth));
  return (
    <ThemedView
      type="backgroundElement"
      pointerEvents="none"
      style={[styles.tooltip, { borderColor: theme.border, left }]}>
      {children}
    </ThemedView>
  );
}

/** Total guaranteed/working/event income in a cash flow row (matches RetirementCashFlow & tooltip math). */
export function cashFlowIncomeTotal(row: RetirementCashFlowYear): number {
  return row.workingIncome + row.socialSecurity + row.pension + Math.max(0, row.rent) + Math.max(0, row.eventIncome);
}

export type RetirementChartFrameContext = {
  width: number;
  plotW: number;
  min: number;
  max: number;
  ticks: number[];
  x: (i: number) => number;
  y: (v: number) => number;
  minAge: number;
  maxAge: number;
  retireIndex: number;
  partnerRetireIndex: number;
  staggered: boolean;
  firstIdx: number;
  fullIdx: number;
  activeIdx: number;
  hasActive: boolean;
  shown: number;
};

/** Shared responsive frame for age-indexed retirement charts (axes, retire markers, span highlights, tooltip, slices). */
export function RetirementAgeChartFrame({
  ages,
  scaleValues,
  retirementAge,
  partner = null,
  activeAge: controlledActiveAge,
  onActiveAgeChange,
  highlightedSpan = null,
  containerStyle,
  defs,
  renderUnderSpan,
  renderBack,
  renderMid,
  renderFront,
  renderExtraMarkers,
  renderTooltip,
  accessibilityLabel,
  footer,
}: {
  ages: number[];
  scaleValues: number[];
  retirementAge: number;
  partner?: Pick<ResolvedPartner, 'name' | 'retirementAge' | 'retirementAgeInYours'> | null;
  activeAge?: number | null;
  onActiveAgeChange?: (age: number | null) => void;
  highlightedSpan?: HighlightedSpan | null;
  containerStyle?: StyleProp<ViewStyle>;
  defs?: ReactNode;
  renderUnderSpan?: (ctx: RetirementChartFrameContext) => ReactNode;
  renderBack: (ctx: RetirementChartFrameContext) => ReactNode;
  renderMid?: (ctx: RetirementChartFrameContext) => ReactNode;
  renderFront?: (ctx: RetirementChartFrameContext) => ReactNode;
  renderExtraMarkers?: (ctx: RetirementChartFrameContext) => ReactNode;
  renderTooltip: (ctx: RetirementChartFrameContext) => ReactNode;
  accessibilityLabel: (age: number, index: number) => string;
  footer?: ReactNode;
}) {
  const viz = useVizColors();
  const accents = useAccents();
  const [width, setWidth] = useState(0);
  const [internalAge, setInternalAge] = useState<number | null>(null);

  if (ages.length < 2) return null;

  const { height: HEIGHT, padTop: PAD_TOP, endPadX: END_PAD_X, ticks: TICKS } = CHART_GEOMETRY;
  const minAge = ages[0]!;
  const maxAge = ages[ages.length - 1]!;
  const activeAge = controlledActiveAge !== undefined ? controlledActiveAge : internalAge;
  const setActiveAge = (age: number | null) => {
    if (controlledActiveAge === undefined) setInternalAge(age);
    onActiveAgeChange?.(age);
  };

  const { min, max, ticks } = zeroBasedScale(scaleValues, TICKS);
  const plotW = Math.max(width - END_PAD_X * 2, 1);
  const x = (i: number) => END_PAD_X + (i / (ages.length - 1)) * plotW;
  const y = (v: number) => PAD_TOP + (1 - (v - min) / (max - min)) * (HEIGHT - PAD_TOP);

  const retireIndex = ages.findIndex((a) => a === retirementAge);
  const partnerRetireIndex = partner ? ages.findIndex((a) => a === partner.retirementAgeInYours) : -1;
  const staggered = !!partner && partner.retirementAgeInYours !== retirementAge;
  const firstRetire = partner ? Math.min(retirementAge, partner.retirementAgeInYours) : retirementAge;
  const fullRetire = partner ? Math.max(retirementAge, partner.retirementAgeInYours) : retirementAge;
  const firstIdx = ages.findIndex((a) => a === Math.max(firstRetire, minAge));
  const fullIdx = ages.findIndex((a) => a === Math.max(fullRetire, minAge));
  const separateRetireLabels =
    staggered && retireIndex > 0 && partnerRetireIndex > 0 && Math.abs(x(partnerRetireIndex) - x(retireIndex)) > 88;
  const combinedRetireLabel = staggered && (retireIndex > 0 || partnerRetireIndex > 0) && !separateRetireLabels;
  const combinedCenterX =
    retireIndex > 0 && partnerRetireIndex > 0
      ? (x(retireIndex) + x(partnerRetireIndex)) / 2
      : retireIndex > 0
        ? x(retireIndex)
        : x(partnerRetireIndex);

  const every = ages.length > 40 ? 10 : 5;
  const labeled = ages.map((a, i) => (a % every === 0 ? i : -1)).filter((i) => i >= 0);

  const activeIdx = activeAge !== null ? ages.findIndex((a) => a === activeAge) : -1;
  const hasActive = activeIdx >= 0;
  const shown = hasActive ? activeIdx : firstIdx >= 0 ? firstIdx : ages.length - 1;
  const spanBand = highlightedSpan ? spanRectX(highlightedSpan, minAge, maxAge, plotW, END_PAD_X) : null;

  const ctx: RetirementChartFrameContext = {
    width,
    plotW,
    min,
    max,
    ticks,
    x,
    y,
    minAge,
    maxAge,
    retireIndex,
    partnerRetireIndex,
    staggered,
    firstIdx,
    fullIdx,
    activeIdx,
    hasActive,
    shown,
  };

  return (
    <View style={containerStyle}>
      <View style={styles.row}>
        <View style={[styles.yAxis, { height: HEIGHT }]}>
          {ticks.map((t) => (
            <ThemedText key={t} type="small" themeColor="textSecondary" style={[styles.yLabel, { top: y(t) - 10 }]}>
              {formatCompactCurrency(t)}
            </ThemedText>
          ))}
        </View>
        <View style={styles.plot} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          <View style={{ height: HEIGHT }}>
            {width > 0 && (
              <Svg width={width} height={HEIGHT}>
                {defs}
                {ticks.map((t) => (
                  <Line key={t} x1={0} x2={width} y1={y(t)} y2={y(t)} stroke={viz.grid} strokeWidth={1} />
                ))}
                {!spanBand && renderUnderSpan?.(ctx)}
                {spanBand && (
                  <Rect
                    x={spanBand.x}
                    y={PAD_TOP}
                    width={spanBand.width}
                    height={HEIGHT - PAD_TOP}
                    fill={highlightedSpan!.color}
                    fillOpacity={0.12}
                  />
                )}
                {renderBack(ctx)}
                {retireIndex > 0 && (
                  <Line
                    x1={x(retireIndex)}
                    x2={x(retireIndex)}
                    y1={PAD_TOP - 4}
                    y2={HEIGHT}
                    stroke={viz.muted}
                    strokeWidth={1}
                    strokeDasharray="4 4"
                  />
                )}
                {partnerRetireIndex > 0 && partnerRetireIndex !== retireIndex && (
                  <Line
                    x1={x(partnerRetireIndex)}
                    x2={x(partnerRetireIndex)}
                    y1={PAD_TOP - 4}
                    y2={HEIGHT}
                    stroke={accents.teal.fg}
                    strokeOpacity={0.65}
                    strokeWidth={1}
                    strokeDasharray="4 4"
                  />
                )}
                {renderMid?.(ctx)}
                {hasActive && <Line x1={x(shown)} x2={x(shown)} y1={0} y2={HEIGHT} stroke={viz.axis} strokeWidth={1} />}
                {renderFront?.(ctx)}
              </Svg>
            )}
            {!staggered && retireIndex > 0 && width > 0 && (
              <ThemedText
                type="small"
                themeColor="textSecondary"
                pointerEvents="none"
                style={[styles.marker, { left: Math.min(Math.max(x(retireIndex) - 60, 0), width - 120) }]}>
                Retire at {retirementAge}
              </ThemedText>
            )}
            {separateRetireLabels && width > 0 && (
              <>
                <ThemedText
                  type="small"
                  themeColor="textSecondary"
                  numberOfLines={1}
                  pointerEvents="none"
                  style={[styles.splitMarker, { left: Math.min(Math.max(x(retireIndex) - 48, 0), width - 96) }]}>
                  You {retirementAge}
                </ThemedText>
                <ThemedText
                  type="small"
                  numberOfLines={1}
                  pointerEvents="none"
                  style={[
                    styles.splitMarker,
                    { color: accents.teal.fg, left: Math.min(Math.max(x(partnerRetireIndex) - 48, 0), width - 96) },
                  ]}>
                  {partner!.name} {partner!.retirementAge}
                </ThemedText>
              </>
            )}
            {combinedRetireLabel && width > 0 && (
              <ThemedText
                type="small"
                themeColor="textSecondary"
                numberOfLines={1}
                pointerEvents="none"
                style={[styles.marker, { left: Math.min(Math.max(combinedCenterX - 60, 0), width - 120) }]}>
                {retireIndex > 0 && partnerRetireIndex > 0
                  ? `Retire ${firstRetire}–${fullRetire}`
                  : retireIndex > 0
                    ? `You retire ${retirementAge}`
                    : `${partner!.name} ${partner!.retirementAge}`}
              </ThemedText>
            )}
            {width > 0 && renderExtraMarkers?.(ctx)}
            {hasActive && width > 0 && (
              <ChartTooltipBox anchorX={x(shown)} plotWidth={width}>
                {renderTooltip(ctx)}
              </ChartTooltipBox>
            )}
            {/* Hit targets: one slice per year, wider than the mark itself. */}
            <View style={StyleSheet.absoluteFill}>
              <View style={styles.slices}>
                {ages.map((age, i) => (
                  <Pressable
                    key={age}
                    style={styles.slice}
                    onHoverIn={() => setActiveAge(age)}
                    onHoverOut={() => setActiveAge(null)}
                    onPressIn={() => setActiveAge(age)}
                    onPressOut={() => setActiveAge(null)}
                    accessibilityLabel={accessibilityLabel(age, i)}
                  />
                ))}
              </View>
            </View>
          </View>
        </View>
      </View>
      <ChartAgeAxis ages={ages} labeledIndices={labeled} width={width} xAtIndex={x} />
      {footer}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  yAxis: { width: CHART_GEOMETRY.yAxisWidth },
  yLabel: { position: 'absolute', left: 0, fontSize: 12 },
  plot: { flex: 1 },
  slices: { flex: 1, flexDirection: 'row' },
  slice: { flex: 1 },
  marker: { position: 'absolute', top: 0, width: 120, textAlign: 'center', fontSize: 12 },
  splitMarker: { position: 'absolute', top: 0, width: 96, textAlign: 'center', fontSize: 11 },
  axisRow: { flexDirection: 'row', alignItems: 'center', marginTop: Spacing.two },
  yGutter: { width: CHART_GEOMETRY.yAxisWidth },
  axisCaption: { fontSize: 12 },
  xAxis: { flex: 1, height: 20 },
  xLabel: { position: 'absolute', width: 48, textAlign: 'center', fontSize: 12, fontVariant: ['tabular-nums'] },
  tooltip: {
    position: 'absolute',
    top: 0,
    zIndex: 10,
    width: CHART_GEOMETRY.tooltipWidth,
    gap: 2,
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.two,
    borderRadius: Spacing.two,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  eventList: { gap: 2, marginTop: 2 },
  eventLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  eventText: { flex: 1, fontSize: 12, lineHeight: 16 },
  extraText: { fontSize: 11, lineHeight: 15 },
});
