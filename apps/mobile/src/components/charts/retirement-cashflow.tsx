import type { ResolvedPartner, RetirementCashFlowYear, RetirementProjection as Projection } from '@meld/shared';
import { StyleSheet, View } from 'react-native';
import { Path, Rect } from 'react-native-svg';

import {
  CHART_GEOMETRY,
  RetirementAgeChartFrame,
  TooltipActiveEvents,
  cashFlowIncomeTotal,
  isEventActiveAtAge,
  type HighlightedSpan,
  type ProjectionEventMarker,
} from '@/components/charts/retirement-chart-shared';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatCompactCurrency, formatWholeCurrency } from '@/lib/format';

/** Annual cash flow by age: saving before retirement, and how retirement spending is covered (SS, other income, savings drawdown). */
export function RetirementCashFlow({
  rows,
  retirementAge,
  partner = null,
  sales = [],
  events = [],
  activeAge,
  onActiveAgeChange,
  highlightedSpan = null,
}: {
  rows: RetirementCashFlowYear[];
  retirementAge: number;
  partner?: Pick<ResolvedPartner, 'name' | 'retirementAge' | 'retirementAgeInYours'> | null;
  sales?: Projection['sales'];
  events?: ProjectionEventMarker[];
  activeAge?: number | null;
  onActiveAgeChange?: (age: number | null) => void;
  highlightedSpan?: HighlightedSpan | null;
}) {
  const theme = useTheme();
  const viz = useVizColors();
  const accents = useAccents();

  if (rows.length < 2) return null;

  const ages = rows.map((r) => r.age);
  const minAge = ages[0]!;
  const hasTaxes = rows.some((r) => (r.estimatedTax ?? 0) > 0);
  const hasWorkIncome = rows.some((r) => r.workingIncome > 0);

  return (
    <RetirementAgeChartFrame
      ages={ages}
      scaleValues={rows.map((r) =>
        r.retired
          ? Math.max(r.spending + (r.estimatedTax ?? 0), cashFlowIncomeTotal(r) + Math.max(0, r.withdrawal))
          : Math.max(0, r.saving),
      )}
      retirementAge={retirementAge}
      partner={partner}
      activeAge={activeAge}
      onActiveAgeChange={onActiveAgeChange}
      highlightedSpan={highlightedSpan}
      containerStyle={styles.container}
      renderBack={(ctx) => {
        const baseLineY = ctx.y(0);
        const barW = Math.max(2, ctx.plotW / rows.length - 1.5);
        // Crisp spending + tax curve across bridge and retired years.
        const retiredSegments = rows
          .map((r, i) =>
            r.retired
              ? `${i === ctx.firstIdx || !rows[i - 1]?.retired ? 'M' : 'L'}${ctx.x(i).toFixed(1)},${ctx.y(r.spending + (r.estimatedTax ?? 0)).toFixed(1)}`
              : null,
          )
          .filter(Boolean)
          .join(' ');
        return (
          <>
            {rows.map((r, i) => {
              const bx = ctx.x(i) - barW / 2;
              const opacity = ctx.hasActive && ctx.activeIdx !== i ? 0.45 : 0.85;
              if (!r.retired) {
                if (r.saving <= 0) return null;
                const top = ctx.y(r.saving);
                return (
                  <Rect
                    key={r.age}
                    x={bx}
                    y={top}
                    width={barW}
                    height={Math.max(1, baseLineY - top)}
                    rx={1}
                    fill={viz.series1}
                    fillOpacity={opacity * 0.8}
                  />
                );
              }
              const work = Math.max(0, r.workingIncome);
              const ss = Math.max(0, r.socialSecurity);
              const other = Math.max(0, r.pension + Math.max(0, r.rent) + Math.max(0, r.eventIncome));
              const tax = Math.max(0, r.estimatedTax ?? 0);
              const draw = Math.max(0, r.withdrawal);
              // Show how spending + taxes are funded; highlight the tax slice at the top of the bar.
              const netDraw = Math.max(0, draw - tax);
              let cum = 0;
              const segs: { val: number; color: string }[] = [
                { val: work, color: accents.teal.fg },
                { val: ss, color: viz.trend },
                { val: other, color: viz.series1 },
                { val: netDraw, color: viz.series2 },
                ...(tax > 0 ? [{ val: tax, color: accents.purple.fg }] : []),
              ];
              return segs.map((s, idx) => {
                if (s.val <= 0) return null;
                const botY = ctx.y(cum);
                cum += s.val;
                const topY = ctx.y(cum);
                return (
                  <Rect
                    key={`${r.age}-${idx}`}
                    x={bx}
                    y={topY}
                    width={barW}
                    height={Math.max(1, botY - topY)}
                    fill={s.color}
                    fillOpacity={opacity}
                  />
                );
              });
            })}
            {retiredSegments.length > 0 && (
              <Path
                d={retiredSegments}
                stroke={theme.text}
                strokeOpacity={0.6}
                strokeWidth={1.75}
                fill="none"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}
          </>
        );
      }}
      renderTooltip={(ctx) => {
        const activeRow = rows[ctx.shown]!;
        const activeOtherIncome = activeRow.pension + Math.max(0, activeRow.rent) + Math.max(0, activeRow.eventIncome);
        const activeSales = sales.filter((s) => s.age === activeRow.age);
        const activeEvents = events.filter((e) => isEventActiveAtAge(e, activeRow.age));
        return (
          <>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {partner && activeRow.partnerAge != null
                ? `Age ${activeRow.age} · ${partner.name} ${activeRow.partnerAge} · ${new Date().getFullYear() + (activeRow.age - minAge)}`
                : `Age ${activeRow.age} · ${new Date().getFullYear() + (activeRow.age - minAge)}`}
            </ThemedText>
            {activeRow.phase === 'working' ? (
              <ThemedText type="smallBold" style={{ color: viz.series1 }}>
                Saving: {formatWholeCurrency(activeRow.saving)}/yr
              </ThemedText>
            ) : (
              <>
                <ThemedText type="smallBold">Spending: {formatWholeCurrency(activeRow.spending)}/yr</ThemedText>
                {activeRow.workingIncome > 0 && (
                  <ThemedText type="small" style={{ color: accents.teal.fg }}>
                    Work income: {formatWholeCurrency(activeRow.workingIncome)}
                  </ThemedText>
                )}
                {activeRow.socialSecurity > 0 && (
                  <ThemedText type="small" style={{ color: viz.trend }}>
                    Social Security: {formatWholeCurrency(activeRow.socialSecurity)}
                  </ThemedText>
                )}
                {activeOtherIncome > 0 && (
                  <ThemedText type="small" style={{ color: viz.series1 }}>
                    Other income: {formatWholeCurrency(activeOtherIncome)}
                  </ThemedText>
                )}
                <ThemedText
                  type="small"
                  style={{
                    color:
                      activeRow.phase === 'bridge' && activeRow.saving > 0
                        ? theme.positive
                        : activeRow.withdrawal > 0
                          ? viz.series2
                          : theme.positive,
                  }}>
                  {activeRow.phase === 'bridge' && activeRow.saving > 0
                    ? `Saved: +${formatWholeCurrency(activeRow.saving)}`
                    : activeRow.withdrawal > 0
                      ? `From savings: ${formatWholeCurrency(activeRow.withdrawal)}`
                      : activeRow.withdrawal < 0
                        ? `Surplus saved: +${formatWholeCurrency(-activeRow.withdrawal)}`
                        : 'Covered by income'}
                </ThemedText>
                {activeRow.withdrawalsByBucket && activeRow.withdrawal > 0 && (
                  <ThemedText type="small" themeColor="textSecondary">
                    {[
                      activeRow.withdrawalsByBucket.taxable > 0 &&
                        `Taxable ${formatCompactCurrency(activeRow.withdrawalsByBucket.taxable)}`,
                      activeRow.withdrawalsByBucket.pretax > 0 &&
                        `Pre-tax ${formatCompactCurrency(activeRow.withdrawalsByBucket.pretax)}`,
                      activeRow.withdrawalsByBucket.roth > 0 &&
                        `Roth ${formatCompactCurrency(activeRow.withdrawalsByBucket.roth)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </ThemedText>
                )}
                {(activeRow.estimatedTax ?? 0) > 0 && (
                  <ThemedText type="small" style={{ color: accents.purple.fg }}>
                    Est. taxes: {formatWholeCurrency(activeRow.estimatedTax!)}
                    {(activeRow.earlyPenalty ?? 0) > 0
                      ? ` (incl. ${formatCompactCurrency(activeRow.earlyPenalty!)} penalty)`
                      : ''}
                  </ThemedText>
                )}
                {(activeRow.rmd ?? 0) > 0 && (
                  <ThemedText type="small" themeColor="textSecondary">
                    Includes {formatCompactCurrency(activeRow.rmd!)} RMD
                  </ThemedText>
                )}
                {(activeRow.rothConversion ?? 0) > 0 && (
                  <ThemedText type="small" style={{ color: accents.purple.fg }}>
                    Roth conversion: {formatCompactCurrency(activeRow.rothConversion!)}
                  </ThemedText>
                )}
              </>
            )}
            {activeRow.lump !== 0 && (
              <ThemedText type="small" style={{ color: accents.purple.fg }}>
                {activeRow.lump > 0 ? 'One-time / sale in' : 'One-time out'}:{' '}
                {activeRow.lump > 0 ? '+' : '−'}
                {formatCompactCurrency(Math.abs(activeRow.lump))}
              </ThemedText>
            )}
            {activeSales.map((s) => (
              <ThemedText key={s.name} type="small" style={{ color: accents.teal.fg }}>
                Sell {s.name}: +{formatCompactCurrency(s.proceeds)}
              </ThemedText>
            ))}
            <TooltipActiveEvents events={activeEvents} />
          </>
        );
      }}
      accessibilityLabel={(_age, i) => {
        const r = rows[i]!;
        return r.retired
          ? `Age ${r.age}: spending ${formatWholeCurrency(r.spending)}, from savings ${formatWholeCurrency(Math.max(0, r.withdrawal))}`
          : `Age ${r.age}: saving ${formatWholeCurrency(r.saving)}`;
      }}
      footer={
        <View style={styles.legend}>
          <LegendItem color={viz.series1} label="Saving / other income" />
          {hasWorkIncome && <LegendItem color={accents.teal.fg} label="Work income" />}
          <LegendItem color={viz.trend} label="Social Security" />
          <LegendItem color={viz.series2} label="From savings" />
          {hasTaxes && <LegendItem color={accents.purple.fg} label="Est. taxes" />}
          <View style={styles.legendItem}>
            <View style={[styles.legendLine, { backgroundColor: theme.text }]} />
            <ThemedText type="small" themeColor="textSecondary">
              {hasTaxes ? 'Spending + taxes' : 'Spending'}
            </ThemedText>
          </View>
        </View>
      }
    />
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendSwatch, { backgroundColor: color }]} />
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: Spacing.two },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three, paddingLeft: CHART_GEOMETRY.yAxisWidth },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one + Spacing.half },
  legendSwatch: { width: 10, height: 10, borderRadius: 2 },
  legendLine: { width: 14, height: 2, borderRadius: 1, opacity: 0.65 },
});
