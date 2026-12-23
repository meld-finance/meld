import {
  firstRetireAge,
  SIMULATION_DEFAULTS,
  SimulationSettings,
  simulateRetirement,
  type RetirementInputs,
  type SavedSimulation,
  type SimulationResult,
} from '@meld/shared';
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { type HighlightedSpan } from '@/components/charts/retirement-chart-shared';
import { RetirementFan } from '@/components/charts/retirement-fan';
import { Chip } from '@/components/chip';
import { Dropdown } from '@/components/dropdown';
import { Field, Input, Row } from '@/components/form-fields';
import { TIPS } from '@/components/plan/retirement-tips';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/hooks/use-theme';
import { confirm } from '@/lib/confirm';
import { formatCompactCurrency, formatWholeCurrency } from '@/lib/format';
import { useDeleteSimulation, useRunSimulation, useSimulations } from '@/lib/queries';
import { simulationCache, simulationCacheKey, useCachedCompute } from '@/lib/retirement-cache';

const TRIALS = ['500', '1000', '5000'] as const;

const VOLATILITY_PRESETS = [
  { label: 'Balanced · 7%', value: 7 },
  { label: 'Moderate · 10%', value: 10 },
  { label: 'Stock-heavy · 12%', value: 12 },
  { label: 'All stocks · 15%', value: 15 },
] as const;

const percent = (rate: number) => `${Math.round(rate * 100)}%`;
/** Balances at the first retirement age, or at the end of the plan once already retired. */
const milestoneOf = (inputs: RetirementInputs, result: SimulationResult) => {
  const firstRetire = firstRetireAge(inputs);
  return firstRetire > inputs.currentAge
    ? { age: firstRetire, balance: result.atRetirement }
    : { age: inputs.lifeExpectancy, balance: result.endingBalance };
};

const runDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export type MonteCarloState = ReturnType<typeof useMonteCarloSimulation>;

/**
 * Shared debounced Monte Carlo state for the retirement summary KPI tile and the main chart's Monte Carlo mode.
 */
export function useMonteCarloSimulation(scenarioId: string, inputs: RetirementInputs | null) {
  const [volatilityText, setVolatilityText] = useState('');
  const [trials, setTrials] = useState<(typeof TRIALS)[number]>(String(SIMULATION_DEFAULTS.trials) as '1000');
  const [viewingState, setViewingState] = useState<{ scenarioId: string; id: string } | null>(null);
  const simulations = useSimulations(scenarioId);
  const run = useRunSimulation(scenarioId);
  const remove = useDeleteSimulation(scenarioId);

  const viewing = viewingState?.scenarioId === scenarioId ? viewingState.id : null;
  const setViewing = useCallback(
    (id: string | null) => setViewingState(id ? { scenarioId, id } : null),
    [scenarioId],
  );

  const typed = volatilityText.trim() ? Number(volatilityText.replace(/[%\s]/g, '')) : SIMULATION_DEFAULTS.volatility;
  const invalidVolatility = !SimulationSettings.shape.volatility.safeParse(typed).success;
  const settings: SimulationSettings = useMemo(
    () => ({
      trials: Number(trials),
      volatility: invalidVolatility ? SIMULATION_DEFAULTS.volatility : typed,
      seed: SIMULATION_DEFAULTS.seed,
    }),
    [trials, invalidVolatility, typed],
  );

  // Thousands of runs per keystroke is too many: wait for typing to pause, reuse cross-mount cache,
  // and defer cold computations off the initial render so switching tabs paints immediately.
  const serialized = useDebouncedValue(inputs ? simulationCacheKey(inputs, settings) : '', 250);
  const parsed = useMemo(
    () => (serialized ? (JSON.parse(serialized) as { inputs: RetirementInputs; settings: SimulationSettings }) : null),
    [serialized],
  );
  const simCompute = useCachedCompute(
    simulationCache,
    serialized || null,
    () => simulateRetirement(parsed!.inputs, parsed!.settings),
    0,
  );
  const live = useMemo(
    () => (parsed && simCompute.value ? { ...parsed, result: simCompute.value } : null),
    [parsed, simCompute.value],
  );

  const saved = simulations.data?.find((s) => s.id === viewing) ?? null;
  const shown: { inputs: RetirementInputs; settings: SimulationSettings; result: SimulationResult } | null = saved ?? live;
  const isPending = !saved && simCompute.isPending;

  return {
    volatilityText,
    setVolatilityText,
    typed,
    invalidVolatility,
    trials,
    setTrials,
    viewing,
    setViewing,
    settings,
    simulations,
    saved,
    shown,
    isPending,
    run,
    remove,
  };
}

function MiniStat({
  label,
  value,
  caption,
  tone,
}: {
  label: string;
  value: string;
  caption: string;
  tone?: 'positive' | 'negative' | 'warning';
}) {
  const theme = useTheme();
  const valueSize = value.length >= 13 ? styles.miniValueCompact : value.length >= 10 ? styles.miniValueMedium : undefined;
  return (
    <View style={[styles.miniTile, { backgroundColor: theme.background, borderColor: theme.border }]}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText style={[styles.miniValue, valueSize]} themeColor={tone}>
        {value}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary" style={styles.miniCaption}>
        {caption}
      </ThemedText>
    </View>
  );
}

/** Monte Carlo chart + compact stat strip rendered inside the main retirement chart card. */
export function MonteCarloChart({
  sim,
  activeAge,
  onActiveAgeChange,
  highlightedSpan = null,
}: {
  sim: MonteCarloState;
  activeAge?: number | null;
  onActiveAgeChange?: (age: number | null) => void;
  highlightedSpan?: HighlightedSpan | null;
}) {
  const theme = useTheme();
  if (!sim.shown) {
    return sim.isPending ? (
      <ThemedText type="small" themeColor="textSecondary">
        Running Monte Carlo simulation…
      </ThemedText>
    ) : null;
  }
  const { inputs, result } = sim.shown;
  const milestone = milestoneOf(inputs, result);
  const successTone = result.successRate >= 0.8 ? 'positive' : result.successRate >= 0.6 ? 'warning' : 'negative';

  return (
    <View style={styles.section}>
      {sim.saved && (
        <View style={[styles.banner, { borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.shrink}>
            Showing the run saved {runDate(sim.saved.createdAt)}, starting from {formatWholeCurrency(sim.saved.inputs.startingBalance)}.
          </ThemedText>
          <Button label="Back to your plan" variant="secondary" size="small" onPress={() => sim.setViewing(null)} />
        </View>
      )}
      <View style={styles.miniRow}>
        <MiniStat
          label="Lasts to the end"
          tone={successTone}
          value={percent(result.successRate)}
          caption={
            inputs.partner && inputs.lifeExpectancy > (inputs.yourLifeExpectancy ?? inputs.lifeExpectancy)
              ? `Of runs, lasts to ${inputs.partner.name}’s ${inputs.partner.lifeExpectancy}`
              : `Of runs, money lasts to ${inputs.lifeExpectancy}`
          }
        />
        <MiniStat
          label={`Median at ${milestone.age}`}
          value={formatWholeCurrency(milestone.balance.p50)}
          caption="Half the runs end up above this"
        />
        <MiniStat
          label={`Bad case at ${milestone.age}`}
          value={formatWholeCurrency(milestone.balance.p10)}
          caption="1 run in 10 ends up below this"
        />
        {result.medianDepletionAge !== null && (
          <MiniStat
            label="When it runs short"
            value={`Age ${result.medianDepletionAge}`}
            caption="Median, in the runs that run short"
          />
        )}
      </View>
      <RetirementFan
        bands={result.bands}
        retirementAge={inputs.retirementAge}
        partner={inputs.partner ?? null}
        activeAge={sim.saved ? undefined : activeAge}
        onActiveAgeChange={sim.saved ? undefined : onActiveAgeChange}
        highlightedSpan={sim.saved ? null : highlightedSpan}
      />
      <ThemedText type="small" themeColor="textSecondary">
        The line is the median. The darker band holds half the runs and the lighter one 8 in 10. A run of bad years
        early in retirement hurts most, which a single average return can’t show.
      </ThemedText>
    </View>
  );
}

/** Volatility presets, trial count, and saved runs rendered below the chart in Monte Carlo mode. */
export function MonteCarloControls({ sim, dirty }: { sim: MonteCarloState; dirty: boolean }) {
  const theme = useTheme();

  async function deleteRun(s: SavedSimulation) {
    if (!(await confirm('Delete this run?', `The run from ${runDate(s.createdAt)} will be deleted.`, 'Delete'))) return;
    if (sim.viewing === s.id) sim.setViewing(null);
    sim.remove.mutate(s.id);
  }

  return (
    <View style={[styles.controlsWrap, { borderTopColor: theme.border }]}>
      {!sim.saved && (
        <>
          <Row>
            <Field label="Volatility, %" invalid={sim.invalidVolatility} tip={TIPS.volatility} flex>
              <Input
                value={sim.volatilityText}
                onChangeText={sim.setVolatilityText}
                placeholder={`${SIMULATION_DEFAULTS.volatility} · about 6–8 for a balanced mix`}
                keyboardType="decimal-pad"
                inputMode="decimal"
              />
            </Field>
            <Field label="Runs" flex>
              <Dropdown
                accessibilityLabel="Number of runs"
                value={sim.trials}
                onChange={sim.setTrials}
                options={TRIALS.map((t) => ({ value: t, label: Number(t).toLocaleString() }))}
              />
            </Field>
          </Row>
          <View style={styles.presets}>
            {VOLATILITY_PRESETS.map((p) => (
              <Chip
                key={p.value}
                label={p.label}
                selected={!sim.invalidVolatility && sim.typed === p.value}
                onPress={() => sim.setVolatilityText(String(p.value))}
              />
            ))}
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            Volatility is how far a typical year strays from the average: about 15% for all stocks, 12% for a
            stock-heavy mix.
          </ThemedText>
          {sim.run.isError && <ThemedText themeColor="negative">{sim.run.error.message}</ThemedText>}
          <View style={styles.buttons}>
            <Button
              label="Save this run"
              variant="secondary"
              size="small"
              disabled={dirty || sim.invalidVolatility}
              loading={sim.run.isPending}
              onPress={() => sim.run.mutate(sim.settings, { onSuccess: (s) => sim.setViewing(s.id) })}
            />
            {dirty && (
              <ThemedText type="small" themeColor="textSecondary">
                Save your plan changes first: a saved run uses the saved plan.
              </ThemedText>
            )}
          </View>
        </>
      )}

      {!!sim.simulations.data?.length && (
        <View style={styles.runs}>
          <ThemedText type="smallBold">Saved runs</ThemedText>
          {sim.simulations.data.map((s) => {
            const milestone = milestoneOf(s.inputs, s.result);
            return (
              <View key={s.id} style={[styles.run, { borderColor: theme.border }]}>
                <View style={styles.shrink}>
                  <ThemedText type="small">
                    {runDate(s.createdAt)} · {percent(s.result.successRate)} last
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {formatCompactCurrency(milestone.balance.p50)} median at {milestone.age} · from{' '}
                    {formatCompactCurrency(s.inputs.startingBalance)} · {s.settings.volatility}% volatility,{' '}
                    {s.settings.trials.toLocaleString()} runs
                  </ThemedText>
                </View>
                <View style={styles.buttons}>
                  <Button
                    label={sim.viewing === s.id ? 'Showing' : 'View'}
                    variant={sim.viewing === s.id ? 'primary' : 'secondary'}
                    size="small"
                    onPress={() => sim.setViewing(sim.viewing === s.id ? null : s.id)}
                  />
                  <Button
                    label="Run again today"
                    variant="secondary"
                    size="small"
                    disabled={sim.run.isPending}
                    onPress={() => sim.run.mutate(s.settings, { onSuccess: (next) => sim.setViewing(next.id) })}
                    accessibilityLabel={`Run again with today’s balances and the settings from ${runDate(s.createdAt)}`}
                  />
                  <Button label="Delete" variant="secondary" size="small" onPress={() => void deleteRun(s)} />
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: Spacing.three },
  banner: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three, paddingBottom: Spacing.two, borderBottomWidth: StyleSheet.hairlineWidth },
  miniRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two + Spacing.half },
  miniTile: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 185,
    maxWidth: '100%',
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: 2,
  },
  miniValue: { fontSize: 22, lineHeight: 28, fontWeight: 700, letterSpacing: -0.3, fontVariant: ['tabular-nums'] },
  miniValueMedium: { fontSize: 20, lineHeight: 26 },
  miniValueCompact: { fontSize: 18, lineHeight: 24 },
  miniCaption: { fontSize: 12, lineHeight: 16 },
  controlsWrap: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: Spacing.three, gap: Spacing.three },
  presets: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  runs: { gap: Spacing.two },
  run: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  shrink: { flex: 1, flexShrink: 1, minWidth: 220 },
});
