import type { ResolvedPartner, RetirementCashFlowYear, RetirementProjection as Projection } from '@meld/shared';
import { Circle, Defs, Line, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { StyleSheet } from 'react-native';

import {
  CHART_GEOMETRY,
  KIND_ACCENT,
  RetirementAgeChartFrame,
  TooltipActiveEvents,
  cashFlowIncomeTotal,
  isEventActiveAtAge,
  type HighlightedSpan,
  type ProjectionEventMarker,
} from '@/components/charts/retirement-chart-shared';
import { ThemedText } from '@/components/themed-text';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatCompactCurrency, formatWholeCurrency } from '@/lib/format';

export type { ProjectionEventMarker, HighlightedSpan };

const { height: HEIGHT, padTop: PAD_TOP } = CHART_GEOMETRY;

/** Projected balance by age: savings grow to the dashed retirement line, then are drawn down. */
export function RetirementProjection({
  points,
  retirementAge,
  socialSecurityAge = null,
  partner = null,
  sales = [],
  events = [],
  cashFlow,
  activeAge,
  onActiveAgeChange,
  highlightedSpan = null,
}: {
  points: Projection['points'];
  retirementAge: number;
  /** Shown as a subtle marker when Social Security starts at a different age than retirement. */
  socialSecurityAge?: number | null;
  partner?: Pick<
    ResolvedPartner,
    'name' | 'retirementAge' | 'retirementAgeInYours' | 'socialSecurityAgeInYours' | 'socialSecurityAnnual'
  > | null;
  /** Property sales, marked on the line where the balance steps up. */
  sales?: Projection['sales'];
  /** Life events, marked along the bottom by kind and listed in tooltips when active. */
  events?: ProjectionEventMarker[];
  /** Optional cash-flow breakdown per age to enrich the hover/tap tooltip. */
  cashFlow?: RetirementCashFlowYear[];
  /** Controlled active age for synchronization with the timeline below. */
  activeAge?: number | null;
  onActiveAgeChange?: (age: number | null) => void;
  highlightedSpan?: HighlightedSpan | null;
}) {
  const theme = useTheme();
  const viz = useVizColors();
  const accents = useAccents();

  if (points.length < 2) return null;

  const ages = points.map((p) => p.age);
  const minAge = ages[0]!;
  const maxAge = ages[ages.length - 1]!;

  const ssIndex =
    socialSecurityAge !== null && socialSecurityAge !== retirementAge
      ? points.findIndex((p) => p.age === socialSecurityAge)
      : -1;
  const ssSameAge = !!partner && partner.socialSecurityAnnual > 0 && socialSecurityAge === partner.socialSecurityAgeInYours;
  const partnerSsIndex =
    partner &&
    partner.socialSecurityAnnual > 0 &&
    !ssSameAge &&
    partner.socialSecurityAgeInYours !== retirementAge &&
    partner.socialSecurityAgeInYours !== partner.retirementAgeInYours
      ? points.findIndex((p) => p.age === partner.socialSecurityAgeInYours)
      : -1;

  const saleIndex = (age: number) => points.findIndex((p) => p.age === age);
  // Group events by start age so multiple events starting the same year show distinct colored dots.
  const eventsByStart = new Map<number, ProjectionEventMarker[]>();
  for (const e of events) {
    if (e.startAge < minAge || e.startAge > maxAge) continue;
    eventsByStart.set(e.startAge, [...(eventsByStart.get(e.startAge) ?? []), e]);
  }

  const linePath = (x: (i: number) => number, y: (v: number) => number) =>
    points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.balance).toFixed(1)}`).join(' ');

  return (
    <RetirementAgeChartFrame
      ages={ages}
      scaleValues={points.map((p) => p.balance)}
      retirementAge={retirementAge}
      partner={partner}
      activeAge={activeAge}
      onActiveAgeChange={onActiveAgeChange}
      highlightedSpan={highlightedSpan}
      defs={
        <Defs>
          <LinearGradient id="ret-fill" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={viz.trend} stopOpacity={0.22} />
            <Stop offset="1" stopColor={viz.trend} stopOpacity={0.02} />
          </LinearGradient>
        </Defs>
      }
      renderUnderSpan={(ctx) =>
        ctx.staggered && ctx.firstIdx >= 0 && ctx.fullIdx > ctx.firstIdx ? (
          <Rect
            x={ctx.x(ctx.firstIdx)}
            y={PAD_TOP}
            width={ctx.x(ctx.fullIdx) - ctx.x(ctx.firstIdx)}
            height={HEIGHT - PAD_TOP}
            fill={accents.teal.fg}
            fillOpacity={0.06}
          />
        ) : null
      }
      renderBack={(ctx) => {
        const line = linePath(ctx.x, ctx.y);
        const area = `${line} L${ctx.x(points.length - 1).toFixed(1)},${ctx.y(ctx.min)} L${ctx.x(0).toFixed(1)},${ctx.y(ctx.min)} Z`;
        return <Path d={area} fill="url(#ret-fill)" />;
      }}
      renderMid={(ctx) => (
        <>
          {ssIndex > 0 && (
            <Line
              x1={ctx.x(ssIndex)}
              x2={ctx.x(ssIndex)}
              y1={PAD_TOP - 4}
              y2={HEIGHT}
              stroke={viz.trend}
              strokeOpacity={0.55}
              strokeWidth={1}
              strokeDasharray="2 3"
            />
          )}
          {partnerSsIndex > 0 && (
            <Line
              x1={ctx.x(partnerSsIndex)}
              x2={ctx.x(partnerSsIndex)}
              y1={PAD_TOP - 4}
              y2={HEIGHT}
              stroke={viz.trend}
              strokeOpacity={0.55}
              strokeWidth={1}
              strokeDasharray="2 3"
            />
          )}
          <Path d={linePath(ctx.x, ctx.y)} stroke={viz.trend} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
        </>
      )}
      renderFront={(ctx) => (
        <>
          {sales.map((s) => {
            const i = saleIndex(s.age);
            return i < 0 ? null : (
              <Circle
                key={`${s.name}-${s.age}`}
                cx={ctx.x(i)}
                cy={ctx.y(points[i]!.balance)}
                r={4}
                fill={theme.backgroundElement}
                stroke={accents.teal.fg}
                strokeWidth={2}
              />
            );
          })}
          {[...eventsByStart.entries()].map(([age, list]) => {
            const i = saleIndex(age);
            if (i < 0) return null;
            const baseX = ctx.x(i);
            return list.slice(0, 3).map((ev, k) => {
              const dx = (k - (Math.min(list.length, 3) - 1) / 2) * 5;
              const cx = baseX + dx;
              const cy = HEIGHT - 5;
              const color = accents[KIND_ACCENT[ev.kind]].fg;
              return (
                <Path
                  key={`event-${age}-${k}`}
                  d={`M${cx.toFixed(1)},${cy - 4} l4,4 l-4,4 l-4,-4 Z`}
                  fill={color}
                  stroke={theme.backgroundElement}
                  strokeWidth={1}
                />
              );
            });
          })}
          <Circle cx={ctx.x(ctx.shown)} cy={ctx.y(points[ctx.shown]!.balance)} r={5} fill={viz.trend} stroke={theme.backgroundElement} strokeWidth={2} />
        </>
      )}
      renderExtraMarkers={(ctx) => {
        const clearOfRetire = (idx: number) =>
          idx > 0 &&
          (ctx.retireIndex <= 0 || Math.abs(ctx.x(idx) - ctx.x(ctx.retireIndex)) > 84) &&
          (ctx.partnerRetireIndex <= 0 || Math.abs(ctx.x(idx) - ctx.x(ctx.partnerRetireIndex)) > 84);
        const showSsLabel = clearOfRetire(ssIndex);
        const showPartnerSsLabel =
          clearOfRetire(partnerSsIndex) && (!showSsLabel || Math.abs(ctx.x(partnerSsIndex) - ctx.x(ssIndex)) > 84);
        return (
          <>
            {showSsLabel && (
              <ThemedText
                type="small"
                numberOfLines={1}
                pointerEvents="none"
                style={[
                  styles.ssMarker,
                  { color: viz.trend, left: Math.min(Math.max(ctx.x(ssIndex) - 36, 0), ctx.width - 72) },
                ]}>
                {partner && partner.socialSecurityAnnual > 0 && !ssSameAge ? 'Your SS' : `SS at ${socialSecurityAge}`}
              </ThemedText>
            )}
            {showPartnerSsLabel && partner && (
              <ThemedText
                type="small"
                numberOfLines={1}
                pointerEvents="none"
                style={[
                  styles.ssMarker,
                  { color: viz.trend, left: Math.min(Math.max(ctx.x(partnerSsIndex) - 40, 0), ctx.width - 80), width: 80 },
                ]}>
                {partner.name} SS
              </ThemedText>
            )}
          </>
        );
      }}
      renderTooltip={(ctx) => {
        const point = points[ctx.shown]!;
        const year = new Date().getFullYear() + (point.age - minAge);
        const salesShown = sales.filter((s) => s.age === point.age);
        const activeEvents = events.filter((e) => isEventActiveAtAge(e, point.age));
        const cashRow = cashFlow?.find((c) => c.age === point.age);
        return (
          <>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {partner && cashRow?.partnerAge != null
                ? `Age ${point.age} · ${partner.name} ${cashRow.partnerAge} · ${year}`
                : `Age ${point.age} · ${year}`}
            </ThemedText>
            <ThemedText type="smallBold">{formatWholeCurrency(point.balance)}</ThemedText>
            {point.buckets && (
              <ThemedText type="small" themeColor="textSecondary">
                {[
                  point.buckets.pretax > 0 && `Pre-tax ${formatCompactCurrency(point.buckets.pretax)}`,
                  point.buckets.roth > 0 && `Roth ${formatCompactCurrency(point.buckets.roth)}`,
                  point.buckets.taxable > 0 && `Taxable ${formatCompactCurrency(point.buckets.taxable)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </ThemedText>
            )}
            {cashRow && cashRow.phase === 'working' && (
              <ThemedText type="small" themeColor="textSecondary">
                Saving {formatWholeCurrency(cashRow.saving)}/yr
              </ThemedText>
            )}
            {cashRow && cashRow.phase !== 'working' && (
              <>
                <ThemedText type="small" themeColor="textSecondary">
                  Spend {formatCompactCurrency(cashRow.spending)} · Income {formatCompactCurrency(cashFlowIncomeTotal(cashRow))}
                </ThemedText>
                {(cashRow.estimatedTax ?? 0) > 0 && (
                  <ThemedText type="small" style={{ color: accents.orange.fg }}>
                    Est. taxes {formatCompactCurrency(cashRow.estimatedTax!)}
                    {(cashRow.rmd ?? 0) > 0 ? ` · RMD ${formatCompactCurrency(cashRow.rmd!)}` : ''}
                  </ThemedText>
                )}
                <ThemedText type="small" themeColor={cashRow.saving > 0 || cashRow.withdrawal < 0 ? 'positive' : 'textSecondary'}>
                  {cashRow.phase === 'bridge' && cashRow.saving > 0
                    ? `Saved +${formatCompactCurrency(cashRow.saving)} (bridge)`
                    : cashRow.withdrawal > 0
                      ? `Draw ${formatCompactCurrency(cashRow.withdrawal)} from savings`
                      : cashRow.withdrawal < 0
                        ? `Surplus +${formatCompactCurrency(-cashRow.withdrawal)} saved`
                        : 'Covered by income'}
                </ThemedText>
              </>
            )}
            {salesShown.map((s) => (
              <ThemedText key={s.name} type="small" style={{ color: accents.teal.fg }}>
                Sell {s.name}: +{formatCompactCurrency(s.proceeds)}
              </ThemedText>
            ))}
            <TooltipActiveEvents events={activeEvents} />
          </>
        );
      }}
      accessibilityLabel={(age, i) =>
        [
          `Age ${age}: ${formatWholeCurrency(points[i]!.balance)}`,
          ...sales.filter((s) => s.age === age).map((s) => `sells ${s.name} for ${formatWholeCurrency(s.proceeds)}`),
          ...events.filter((e) => isEventActiveAtAge(e, age)).map((e) => e.label),
        ].join(', ')
      }
    />
  );
}

const styles = StyleSheet.create({
  ssMarker: { position: 'absolute', top: 0, width: 72, textAlign: 'center', fontSize: 11 },
});
