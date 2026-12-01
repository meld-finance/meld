import {
  estimateTax,
  stateName,
  type BracketSlice,
  type FederalTax,
  type FilingStatus,
  type StateTax,
  type TaxEstimate,
  type TaxIncome,
  type TaxPlan,
} from '@meld/shared';
import { useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, useWindowDimensions, View, type GestureResponderEvent, type ViewInstance } from 'react-native';
import Svg, { Defs, Line, Pattern, Rect } from 'react-native-svg';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatCompactCurrency, formatWholeCurrency } from '@/lib/format';

const FILING_LABELS: Record<FilingStatus, string> = {
  single: 'Single',
  married_joint: 'Married joint',
  married_separate: 'Married separate',
  head_of_household: 'Head of household',
  qualifying_widow: 'Qualifying surviving spouse',
};

const BAR_HEIGHT = 36;
const BAND_HEIGHT = 26;
const MAX_SIM_GAIN = 5_000_000;

const pct = (n: number) => `${(Math.round(n * 1000) / 10).toLocaleString('en-US')}%`;
const compact = (n: number) => (n === 0 ? '$0' : formatCompactCurrency(n).replace(/\.0([KMB])$/, '$1'));
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const signedDelta = (n: number) => {
  const rounded = Math.round(n);
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${formatWholeCurrency(Math.abs(rounded))}`;
};

type Preset = { label: string; amount: number };

type HoverInfo = {
  key: string;
  anchorX: number;
  top: number;
  title: string;
  badge?: string;
  swatchColor?: string;
  lines: string[];
};

type BarSegmentHit = {
  key: string;
  left: number;
  width: number;
  title: string;
  badge?: string;
  swatchColor: string;
  lines: string[];
};

type BoundaryPin = {
  key: string;
  edge: number;
  x: number;
  top: number;
  height: number;
  color: string;
  title: string;
  badge?: string;
  lines: string[];
};

type LtcgBandCell = {
  key: string;
  from: number;
  upTo: number | null;
  label: string;
  shortLabel: string;
  tone: 'zero' | 'normal' | 'niit' | 'top';
  active: boolean;
};

function buildLtPresets(
  lossCarryforward: number,
  zeroRoom: number,
  niitRoom: number,
  stateCode: string | null,
  stateRate: number,
  stateRoom: number | null,
): Preset[] {
  const list: Preset[] = [{ label: 'Current', amount: 0 }];
  const add = (label: string, amount: number) => {
    const rounded = Math.round(amount);
    if (rounded <= 0) return;
    if (list.some((p) => Math.abs(p.amount - rounded) <= 500)) return;
    list.push({ label, amount: rounded });
  };

  if (lossCarryforward > 500) {
    add(`Absorb carryforward · ${compact(lossCarryforward)}`, lossCarryforward);
  }
  if (zeroRoom > 500) {
    add(`Fill 0% Fed · ${compact(zeroRoom)}`, zeroRoom);
  }
  if (stateCode && stateRoom !== null && stateRoom > 500 && stateRoom < 250_000) {
    add(`Fill ${stateCode} ${pct(stateRate)} · ${compact(stateRoom)}`, stateRoom);
  }
  if (niitRoom > 500 && niitRoom < 400_000) {
    add(`Before 3.8% NIIT · ${compact(niitRoom)}`, niitRoom);
  }

  for (const amt of [10_000, 25_000, 50_000, 100_000]) {
    if (list.length >= 4) break;
    if (list.every((p) => Math.abs(p.amount - amt) >= 5_000)) {
      list.push({ label: `+${compact(amt)}`, amount: amt });
    }
  }
  return list.sort((a, b) => a.amount - b.amount).slice(0, 4);
}

function buildStPresets(
  lossCarryforward: number,
  ordRoom: number | null,
  ordRate: number,
  prefIncome: number,
  zeroRoom: number,
  stateCode: string | null,
  stateRate: number,
  stateRoom: number | null,
): Preset[] {
  const list: Preset[] = [{ label: 'Current', amount: 0 }];
  const add = (label: string, amount: number) => {
    const rounded = Math.round(amount);
    if (rounded <= 0) return;
    if (list.some((p) => Math.abs(p.amount - rounded) <= 500)) return;
    list.push({ label, amount: rounded });
  };

  if (lossCarryforward > 500) {
    add(`Absorb carryforward · ${compact(lossCarryforward)}`, lossCarryforward);
  }
  if (stateCode && stateRoom !== null && stateRoom > 500 && stateRoom < 250_000) {
    add(`Fill ${stateCode} ${pct(stateRate)} · ${compact(stateRoom)}`, stateRoom);
  }
  if (prefIncome > 0 && zeroRoom > 500) {
    add(`Before LTCG 15% · ${compact(zeroRoom)}`, zeroRoom);
  }
  if (ordRoom !== null && ordRoom > 500 && ordRoom < 300_000) {
    add(`Fill Fed ${pct(ordRate)} · ${compact(ordRoom)}`, ordRoom);
  }

  for (const amt of [10_000, 25_000, 50_000, 100_000]) {
    if (list.length >= 4) break;
    if (list.every((p) => Math.abs(p.amount - amt) >= 5_000)) {
      list.push({ label: `+${compact(amt)}`, amount: amt });
    }
  }
  return list.sort((a, b) => a.amount - b.amount).slice(0, 4);
}

function computeSliderMax(presets: Preset[], currentVal: number): number {
  const highest = Math.max(100_000, ...presets.map((p) => p.amount), currentVal);
  const step = highest <= 250_000 ? 25_000 : 50_000;
  return Math.min(500_000, Math.ceil((highest * 1.1) / step) * step);
}

function computeFedAxisMax(base: FederalTax, sim: FederalTax): number {
  const zeroUpTo = base.capitalGainsBrackets[0]?.upTo ?? 0;
  const fifteenUpTo = base.capitalGainsBrackets[1]?.upTo ?? 0;
  const niitTaxable = Math.max(0, sim.niitThreshold - sim.deduction);
  const topIncome = Math.max(base.taxableIncome, sim.taxableIncome);
  let target = Math.max(topIncome * 1.24, zeroUpTo * 1.32, 60_000);
  const nextOrdEdge = sim.brackets.find((b) => b.upTo !== null && b.upTo > sim.ordinaryIncome)?.upTo ?? null;
  if (nextOrdEdge !== null && nextOrdEdge > target && nextOrdEdge <= target * 1.18) {
    target = nextOrdEdge * 1.06;
  }
  if (niitTaxable > target && niitTaxable <= target * 1.18) {
    target = niitTaxable * 1.06;
  }
  if (fifteenUpTo > target && fifteenUpTo <= target * 1.14) {
    target = fifteenUpTo * 1.06;
  }
  const step = target <= 250_000 ? 25_000 : target <= 750_000 ? 50_000 : 100_000;
  return Math.ceil(target / step) * step;
}

function computeStateAxisMax(base: StateTax, sim: StateTax): number {
  const topIncome = Math.max(base.taxableIncome, sim.taxableIncome);
  const nextEdge = sim.brackets.find((b) => b.upTo !== null && b.upTo > sim.taxableIncome)?.upTo ?? null;
  let target = Math.max(topIncome * 1.26, 40_000);
  if (nextEdge !== null && nextEdge > target && nextEdge <= target * 1.18) {
    target = nextEdge * 1.08;
  }
  const step = target <= 150_000 ? 25_000 : target <= 500_000 ? 50_000 : 100_000;
  return Math.ceil(target / step) * step;
}

function selectAxisTicks(prioritizedEdges: number[], axisMax: number, width: number): number[] {
  const minGap = width < 420 ? 54 : 62;
  const selected: number[] = [0];
  const xAt = (v: number) => (v / axisMax) * width;
  const fits = (v: number) => {
    const px = xAt(v);
    return selected.every((s) => Math.abs(xAt(s) - px) >= minGap);
  };
  for (const v of prioritizedEdges) {
    if (v <= 0 || v > axisMax) continue;
    if (fits(v)) selected.push(v);
  }
  if (selected.length < 3) {
    const fallbackStep = axisMax <= 100_000 ? 25_000 : axisMax <= 250_000 ? 50_000 : 100_000;
    for (let v = fallbackStep; v <= axisMax; v += fallbackStep) {
      if (fits(v)) selected.push(v);
    }
  }
  return selected.sort((a, b) => a - b);
}

function parseGainInput(raw: string): number {
  const cleaned = raw.replace(/[$,\s]/g, '');
  if (!cleaned) return 0;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(MAX_SIM_GAIN, Math.round(n));
}

function buildWhyBullets({
  extraLT,
  extraST,
  baseEst,
  withStOnly,
  simEst,
  calcInputs,
}: {
  extraLT: number;
  extraST: number;
  baseEst: TaxEstimate;
  withStOnly: TaxEstimate | null;
  simEst: TaxEstimate;
  calcInputs: NonNullable<TaxPlan['calcInputs']>;
}): string[] {
  const bullets: string[] = [];
  const totalExtra = extraLT + extraST;
  const baseFed = baseEst.federal;
  const simFed = simEst.federal;
  const baseState = baseEst.state;
  const simState = simEst.state;

  const agiDelta = simFed.agi - baseFed.agi;
  const absorbedByLoss = Math.max(0, Math.round(totalExtra - agiDelta));
  if (
    (calcInputs.shortTermGains < 0 ||
      calcInputs.longTermGains < 0 ||
      (calcInputs.shortTermLossCarryforward ?? 0) > 0 ||
      (calcInputs.longTermLossCarryforward ?? 0) > 0) &&
    absorbedByLoss > 1
  ) {
    bullets.push(`Offset by ${formatWholeCurrency(absorbedByLoss)} of existing realized capital losses.`);
  }
  const lostDeduction = Math.max(0, Math.round(baseEst.income.capitalLossDeduction - simEst.income.capitalLossDeduction));
  if (extraST === 0 && extraLT > 0 && lostDeduction > 1) {
    bullets.push(
      `Replaces ${formatWholeCurrency(lostDeduction)} of capital-loss deduction that was offsetting ordinary income.`,
    );
  }
  if (simEst.income.capitalLossCarryforward > 0.5) {
    bullets.push(
      `${formatWholeCurrency(simEst.income.capitalLossCarryforward)} of capital loss still carries forward to ${calcInputs.year + 1}.`,
    );
  }

  if (extraST > 0) {
    const stTargetFed = withStOnly ? withStOnly.federal : simFed;
    const ordParts = stTargetFed.brackets
      .map((slice, i) => {
        const delta = slice.taxed - (baseFed.brackets[i]?.taxed ?? 0);
        if (delta <= 0.5) return null;
        return `${formatWholeCurrency(delta)} in ${pct(slice.rate)} (+${formatWholeCurrency(delta * slice.rate)})`;
      })
      .filter(Boolean);
    if (ordParts.length > 0) {
      bullets.push(`Short-term gains (ordinary rates): ${ordParts.join(' · ')}.`);
    }

    const stLtcgBump = stTargetFed.capitalGainsTax - baseFed.capitalGainsTax;
    if (stLtcgBump > 0.5) {
      const outOfZero = Math.max(
        0,
        (baseFed.capitalGainsBrackets[0]?.taxed ?? 0) - (stTargetFed.capitalGainsBrackets[0]?.taxed ?? 0),
      );
      const intoTwenty = Math.max(
        0,
        (stTargetFed.capitalGainsBrackets[2]?.taxed ?? 0) - (baseFed.capitalGainsBrackets[2]?.taxed ?? 0),
      );
      const shifted = Math.max(outOfZero, intoTwenty);
      bullets.push(
        `Stacking effect: short-term gains push ${formatWholeCurrency(shifted)} of existing long-term gains/qualified dividends into a higher LTCG tier (+${formatWholeCurrency(stLtcgBump)} federal tax).`,
      );
    }
  }

  if (extraLT > 0) {
    const ltBaseFed = withStOnly ? withStOnly.federal : baseFed;
    const cgParts = simFed.capitalGainsBrackets
      .map((slice, i) => {
        const delta = slice.taxed - (ltBaseFed.capitalGainsBrackets[i]?.taxed ?? 0);
        if (delta <= 0.5) return null;
        return `${formatWholeCurrency(delta)} at ${pct(slice.rate)} (+${formatWholeCurrency(delta * slice.rate)})`;
      })
      .filter(Boolean);
    if (cgParts.length > 0) {
      bullets.push(`Long-term gains (LTCG tiers): ${cgParts.join(' · ')}.`);
    }
  }

  const niitDelta = simFed.netInvestmentIncomeTax - baseFed.netInvestmentIncomeTax;
  if (niitDelta > 0.5) {
    bullets.push(
      `3.8% Net Investment Income Tax (NIIT): adds ${formatWholeCurrency(niitDelta)} on investment gains above ${formatWholeCurrency(simFed.niitThreshold)} MAGI.`,
    );
  }

  const ctcDelta = simFed.childTaxCredit - baseFed.childTaxCredit;
  if (ctcDelta > 0.5) {
    bullets.push(`Unused Child Tax Credit absorbs ${formatWholeCurrency(ctcDelta)} of the added federal tax.`);
  } else if (ctcDelta < -0.5) {
    bullets.push(`Reduces Child Tax Credit by ${formatWholeCurrency(-ctcDelta)} due to the MAGI phase-out.`);
  }

  if (simFed.deduction > baseFed.deduction + 1) {
    bullets.push(
      `Higher state tax increases your federal itemized deduction by ${formatWholeCurrency(simFed.deduction - baseFed.deduction)}.`,
    );
  }

  if (baseState && simState) {
    const stateDelta = simState.total - baseState.total;
    if (simState.method === 'none') {
      bullets.push(
        `${simState.state}: $0 state tax (${stateName(simState.state) ?? simState.state} has no state income tax${simState.state === 'WA' ? '; note WA taxes LTCG over $290K' : ''}).`,
      );
    } else if (simState.method === 'flat' || simState.brackets.length <= 1) {
      if (Math.abs(stateDelta) < 0.5) {
        bullets.push(`${simState.state}: $0 added state tax (offset by current-year losses).`);
      } else if (simState.capitalLossAddedBack > baseState.capitalLossAddedBack + 0.5) {
        bullets.push(
          `${simState.state}: flat ${pct(simState.bracketRate)} on current-year gains (${signedDelta(stateDelta)} — ${simState.state} does not allow federal carryforwards or ordinary-income loss offsets).`,
        );
      } else {
        bullets.push(
          `${simState.state}: flat ${pct(simState.bracketRate)} on gains (${signedDelta(stateDelta)}).`,
        );
      }
    } else {
      const stateParts = simState.brackets
        .map((slice, i) => {
          const delta = slice.taxed - (baseState.brackets[i]?.taxed ?? 0);
          if (delta <= 0.5) return null;
          return `${formatWholeCurrency(delta)} in ${pct(slice.rate)} (+${formatWholeCurrency(delta * slice.rate)})`;
        })
        .filter(Boolean);
      const extras: string[] = [];
      if (simState.credits < baseState.credits - 0.5) {
        extras.push(`reduces state credit by ${formatWholeCurrency(baseState.credits - simState.credits)}`);
      }
      if (simState.surcharge && simState.taxableIncome > simState.surcharge.from && baseState.taxableIncome <= simState.surcharge.from) {
        extras.push(`crosses ${pct(simState.surcharge.rate)} surtax at ${formatWholeCurrency(simState.surcharge.from)}`);
      }
      if (stateParts.length > 0) {
        bullets.push(
          `${simState.state} brackets (all gains taxed as ordinary): ${stateParts.join(' · ')}${extras.length ? ` (${extras.join(', ')})` : ''}.`,
        );
      } else if (Math.abs(stateDelta) >= 0.5) {
        bullets.push(`${simState.state}: ${signedDelta(stateDelta)} state tax.`);
      }
    }
  }

  return bullets;
}

/** Interactive visual map of federal and state tax brackets, LTCG stacking, and dual ST/LT gain simulation. */
export function TaxBracketExplorer({ plan, onShowProfile }: { plan: TaxPlan; onShowProfile: () => void }) {
  const theme = useTheme();
  const accents = useAccents();
  const viz = useVizColors();
  const { width: windowWidth } = useWindowDimensions();
  const compactLayout = windowWidth < 760;
  const narrowMobile = windowWidth < 480;

  const [extraLT, setExtraLT] = useState(0);
  const [ltText, setLtText] = useState('0');
  const [extraST, setExtraST] = useState(0);
  const [stText, setStText] = useState('0');
  const [showAllFed, setShowAllFed] = useState(false);
  const [showAllState, setShowAllState] = useState(false);

  const calcInputs = plan.calcInputs;
  const baseEst = useMemo(() => (calcInputs ? estimateTax(calcInputs) : null), [calcInputs]);
  const withStOnly = useMemo(() => {
    if (!calcInputs || extraST <= 0 || extraLT <= 0) return null;
    return estimateTax({ ...calcInputs, shortTermGains: calcInputs.shortTermGains + extraST });
  }, [calcInputs, extraST, extraLT]);
  const simEst = useMemo(() => {
    if (!calcInputs || (extraLT <= 0 && extraST <= 0)) return null;
    return estimateTax({
      ...calcInputs,
      longTermGains: calcInputs.longTermGains + extraLT,
      shortTermGains: calcInputs.shortTermGains + extraST,
    });
  }, [calcInputs, extraLT, extraST]);

  const baseFed = baseEst?.federal ?? plan.federal!;
  const simFed = simEst?.federal ?? baseFed;
  const baseState = baseEst?.state ?? plan.state;
  const simState = simEst?.state ?? baseState;
  const baseIncome = baseEst?.income ?? plan.income;
  const lossDeduction = baseIncome?.capitalLossDeduction ?? 0;
  const lossCarryforward = baseIncome?.capitalLossCarryforward ?? 0;
  const totalNetLoss = lossDeduction + lossCarryforward;
  const lossLimit = plan.filingStatus === 'married_separate' ? 1_500 : 3_000;

  const applyLT = (amount: number) => {
    const clamped = Math.max(0, Math.min(MAX_SIM_GAIN, Math.round(amount)));
    setExtraLT(clamped);
    setLtText(String(clamped));
  };
  const applyST = (amount: number) => {
    const clamped = Math.max(0, Math.min(MAX_SIM_GAIN, Math.round(amount)));
    setExtraST(clamped);
    setStText(String(clamped));
  };
  const resetAll = () => {
    applyLT(0);
    applyST(0);
  };

  const zeroRoom = baseFed.zeroRateGainRoom;
  const niitRoom = baseFed.niitRoom;
  const ordRoom = baseFed.bracketRoom;
  const ordRate = baseFed.bracketRate;
  const prefIncome = baseFed.preferentialIncome;
  const stateCode = baseState?.state ?? null;
  const stateRate = baseState?.bracketRate ?? 0;
  const stateRoom = baseState?.bracketRoom ?? null;

  const ltPresets = useMemo(
    () => buildLtPresets(lossCarryforward, zeroRoom, niitRoom, stateCode, stateRate, stateRoom),
    [lossCarryforward, zeroRoom, niitRoom, stateCode, stateRate, stateRoom],
  );
  const stPresets = useMemo(
    () => buildStPresets(lossCarryforward, ordRoom, ordRate, prefIncome, zeroRoom, stateCode, stateRate, stateRoom),
    [lossCarryforward, ordRoom, ordRate, prefIncome, zeroRoom, stateCode, stateRate, stateRoom],
  );

  const ltMax = useMemo(() => computeSliderMax(ltPresets, extraLT), [ltPresets, extraLT]);
  const stMax = useMemo(() => computeSliderMax(stPresets, extraST), [stPresets, extraST]);

  const ltMilestones = useMemo(() => {
    const list: { value: number; color: string }[] = [];
    if (lossCarryforward > 500 && lossCarryforward < ltMax) list.push({ value: lossCarryforward, color: accents.green.fg });
    if (zeroRoom > 500 && zeroRoom < ltMax) list.push({ value: zeroRoom, color: viz.categorical[2] });
    if (stateRoom !== null && stateRoom > 500 && stateRoom < ltMax) list.push({ value: stateRoom, color: theme.textSecondary });
    if (niitRoom > 500 && niitRoom < ltMax) list.push({ value: niitRoom, color: viz.series2 });
    return list;
  }, [lossCarryforward, zeroRoom, stateRoom, niitRoom, ltMax, accents.green.fg, viz.categorical, viz.series2, theme.textSecondary]);

  const stMilestones = useMemo(() => {
    const list: { value: number; color: string }[] = [];
    if (lossCarryforward > 500 && lossCarryforward < stMax) list.push({ value: lossCarryforward, color: accents.green.fg });
    if (stateRoom !== null && stateRoom > 500 && stateRoom < stMax) list.push({ value: stateRoom, color: theme.textSecondary });
    if (prefIncome > 0 && zeroRoom > 500 && zeroRoom < stMax) list.push({ value: zeroRoom, color: viz.categorical[2] });
    if (ordRoom !== null && ordRoom > 500 && ordRoom < stMax) list.push({ value: ordRoom, color: viz.series1 });
    return list;
  }, [lossCarryforward, stateRoom, prefIncome, zeroRoom, ordRoom, stMax, accents.green.fg, viz.categorical, viz.series1, theme.textSecondary]);

  const isSimulating = (extraLT > 0 || extraST > 0) && simEst !== null && baseEst !== null;
  const whyBullets = useMemo(() => {
    if (!isSimulating || !calcInputs || !baseEst || !simEst) return [];
    return buildWhyBullets({ extraLT, extraST, baseEst, withStOnly, simEst, calcInputs });
  }, [isSimulating, calcInputs, baseEst, withStOnly, simEst, extraLT, extraST]);

  const fedYear = plan.federalTablesYear ?? plan.year;
  const filingLabel = plan.filingStatus ? FILING_LABELS[plan.filingStatus] : '';
  const stColor = viz.categorical[6];
  const ltColor = viz.series2;

  return (
    <Card
      title="Tax brackets & capital gains"
      tip={{
        title: 'How brackets & gains stack',
        body: 'Ordinary income (wages, interest, short-term gains) fills the 10%–37% brackets from the bottom up.\n\nLong-term gains and qualified dividends sit on top of ordinary income and use separate 0% / 15% / 20% federal tiers (plus a 3.8% NIIT surtax over $250K MAGI joint / $200K single). Most states tax all capital gains at the same ordinary brackets as wages.',
      }}
      subtitle="Ordinary income (including short-term gains) fills lower brackets first. Long-term gains and qualified dividends stack on top.">
      {calcInputs && (
        <View style={[styles.simTray, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <View style={styles.simHeader}>
            <ThemedText type="smallBold">Test capturing more gains</ThemedText>
            {(extraLT > 0 || extraST > 0) && (
              <Button label="Reset all" variant="secondary" size="small" onPress={resetAll} />
            )}
          </View>

          {totalNetLoss > 0 && (
            <View style={[styles.statusStrip, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
              <ThemedText type="smallBold">
                {lossCarryforward > 0
                  ? `${formatWholeCurrency(totalNetLoss)} net capital loss · ${formatWholeCurrency(lossCarryforward)} carryforward to ${plan.year + 1}`
                  : `${formatWholeCurrency(lossDeduction)} net capital loss offsetting ordinary income`}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {lossCarryforward > 0
                  ? `${formatWholeCurrency(lossDeduction)} offsets ordinary income this year. Up to ${formatWholeCurrency(lossCarryforward)} of extra gains can be absorbed tax-free federally before changing your tax (up to ${formatWholeCurrency(totalNetLoss)} total before adding net capital gains).${baseState && baseState.capitalLossAddedBack > 0 ? ` ${baseState.state} only nets current-year losses against current-year gains.` : ''}`
                  : `New gains up to ${formatWholeCurrency(lossDeduction)} absorb this loss first—replacing your ordinary-income deduction rather than stacking as new capital gains.`}
              </ThemedText>
            </View>
          )}

          <View style={[styles.simGrid, compactLayout && styles.simGridCompact]}>
            <GainControlPanel
              title="Long-term gains (>1 yr)"
              swatchColor={ltColor}
              value={extraLT}
              text={ltText}
              max={ltMax}
              presets={ltPresets}
              milestones={ltMilestones}
              compactLayout={compactLayout}
              narrowMobile={narrowMobile}
              onTextChange={(raw) => {
                setLtText(raw);
                setExtraLT(parseGainInput(raw));
              }}
              onBlur={() => setLtText(String(extraLT))}
              onChange={applyLT}
            />
            <GainControlPanel
              title="Short-term gains (≤1 yr)"
              swatchColor={stColor}
              value={extraST}
              text={stText}
              max={stMax}
              presets={stPresets}
              milestones={stMilestones}
              compactLayout={compactLayout}
              narrowMobile={narrowMobile}
              onTextChange={(raw) => {
                setStText(raw);
                setExtraST(parseGainInput(raw));
              }}
              onBlur={() => setStText(String(extraST))}
              onChange={applyST}
            />
          </View>

          {isSimulating && (
            <SimulatedEffectBox
              extraLT={extraLT}
              extraST={extraST}
              baseEst={baseEst!}
              simEst={simEst!}
              bullets={whyBullets}
              stColor={stColor}
              ltColor={ltColor}
            />
          )}
        </View>
      )}

      <View style={styles.legend}>
        <LegendItem color={viz.series1} label="Ordinary & existing ST" />
        {(extraST > 0 || !isSimulating) && (
          <LegendItem color={stColor} hatched={extraST > 0} label="Test short-term (≤1 yr)" />
        )}
        <LegendItem color={viz.categorical[2]} label="Long-term & qual. dividends" />
        {(extraLT > 0 || !isSimulating) && (
          <LegendItem color={ltColor} hatched={extraLT > 0} label="Test long-term (>1 yr)" />
        )}
        {simFed.zeroRateGainRoom > 0 ? (
          <LegendItem color={accents.green.bg} borderColor={accents.green.fg} dashed label="0% federal LTCG room" />
        ) : (
          simFed.niitRoom > 0 && (
            <LegendItem color={accents.blue.bg} borderColor={accents.blue.fg} dashed label="Room before 3.8% NIIT" />
          )
        )}
      </View>

      <FederalBracketChart
        baseFed={baseFed}
        simFed={simFed}
        fedYear={fedYear}
        filingLabel={filingLabel}
        extraLT={extraLT}
        extraST={extraST}
        isSimulating={isSimulating}
        narrowMobile={narrowMobile}
        showAll={showAllFed}
        onToggleAll={() => setShowAllFed((v) => !v)}
      />

      <View style={[styles.sectionDivider, { borderTopColor: theme.border }]}>
        <StateBracketSection
          baseState={baseState}
          simState={simState}
          baseFed={baseFed}
          simFed={simFed}
          extraLT={extraLT}
          extraST={extraST}
          isSimulating={isSimulating}
          narrowMobile={narrowMobile}
          showAll={showAllState}
          onToggleAll={() => setShowAllState((v) => !v)}
          onShowProfile={onShowProfile}
        />
      </View>

      {!isSimulating && (
        <View style={[styles.sectionDivider, { borderTopColor: theme.border }]}>
          <ThemedText type="smallBold" style={styles.headroomHeading}>
            Remaining headroom before next threshold
          </ThemedText>
          <CaptureRoomSummary baseFed={baseFed} baseState={baseState} baseIncome={baseIncome} lossLimit={lossLimit} compactLayout={compactLayout} />
        </View>
      )}
    </Card>
  );
}

function GainControlPanel({
  title,
  swatchColor,
  value,
  text,
  max,
  presets,
  milestones,
  compactLayout,
  narrowMobile,
  onTextChange,
  onBlur,
  onChange,
}: {
  title: string;
  swatchColor: string;
  value: number;
  text: string;
  max: number;
  presets: Preset[];
  milestones: { value: number; color: string }[];
  compactLayout: boolean;
  narrowMobile: boolean;
  onTextChange: (raw: string) => void;
  onBlur: () => void;
  onChange: (next: number) => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.simPanel,
        !compactLayout && styles.simPanelWide,
        { backgroundColor: theme.backgroundElement, borderColor: value > 0 ? swatchColor : theme.border },
      ]}>
      <View style={styles.simPanelTop}>
        <View style={styles.simPanelTitle}>
          <View style={[styles.panelDot, { backgroundColor: swatchColor }]} />
          <ThemedText type="smallBold">{title}</ThemedText>
        </View>
        <View style={[styles.simControlGroup, narrowMobile && styles.simControlGroupCompact]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Subtract $5,000 from ${title}`}
            disabled={value <= 0}
            onPress={() => onChange(Math.max(0, value - 5_000))}
            style={({ hovered, pressed }) => [
              styles.stepBtn,
              {
                backgroundColor: theme.background,
                borderColor: hovered ? theme.tint : theme.border,
                opacity: value <= 0 ? 0.45 : pressed ? 0.75 : 1,
              },
            ]}>
            <ThemedText type="smallBold">−$5K</ThemedText>
          </Pressable>
          <View style={[styles.dollarInputWrap, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <ThemedText type="small" themeColor="textSecondary">
              +$
            </ThemedText>
            <TextInput
              accessibilityLabel={`Simulated ${title} in dollars`}
              value={text}
              onChangeText={onTextChange}
              onBlur={onBlur}
              keyboardType="number-pad"
              inputMode="numeric"
              placeholder="0"
              placeholderTextColor={theme.textSecondary}
              style={[styles.dollarInput, { color: theme.text }]}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Add $5,000 to ${title}`}
            onPress={() => onChange(value + 5_000)}
            style={({ hovered, pressed }) => [
              styles.stepBtn,
              {
                backgroundColor: theme.background,
                borderColor: hovered ? theme.tint : theme.border,
                opacity: pressed ? 0.75 : 1,
              },
            ]}>
            <ThemedText type="smallBold">+$5K</ThemedText>
          </Pressable>
        </View>
      </View>

      <GainSlider value={value} max={max} accentColor={swatchColor} milestones={milestones} onChange={onChange} />

      <View style={styles.presetRow}>
        {presets.map((p) => (
          <Chip
            key={`${p.label}-${p.amount}`}
            label={p.label}
            selected={value === p.amount}
            accentColor={p.amount > 0 ? swatchColor : undefined}
            onPress={() => onChange(p.amount)}
          />
        ))}
      </View>
    </View>
  );
}

function LegendItem({
  color,
  borderColor,
  dashed,
  hatched,
  label,
}: {
  color: string;
  borderColor?: string;
  dashed?: boolean;
  hatched?: boolean;
  label: string;
}) {
  return (
    <View style={styles.legendItem}>
      <View
        style={[
          styles.legendSwatch,
          {
            backgroundColor: color,
            borderColor: borderColor ?? color,
            borderWidth: borderColor ? 1.5 : 0,
            borderStyle: dashed ? 'dashed' : 'solid',
            opacity: hatched ? 0.92 : 1,
          },
        ]}
      />
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
    </View>
  );
}

function GainSlider({
  value,
  max,
  accentColor,
  milestones,
  onChange,
}: {
  value: number;
  max: number;
  accentColor: string;
  milestones: { value: number; color: string }[];
  onChange: (next: number) => void;
}) {
  const theme = useTheme();
  const trackRef = useRef<ViewInstance>(null);
  const trackRectRef = useRef({ left: 0, width: 0 });
  const [width, setWidth] = useState(0);

  const ratio = clamp01(value / max);

  const updateFromPageX = (pageX: number) => {
    let { left, width: w } = trackRectRef.current;
    if (Platform.OS === 'web') {
      const el = trackRef.current as unknown as { getBoundingClientRect?: () => { left: number; width: number } } | null;
      const rect = el?.getBoundingClientRect?.();
      if (rect && rect.width > 0) {
        left = rect.left;
        w = rect.width;
        trackRectRef.current = { left, width: w };
      }
    }
    if (w <= 0) return;
    const r = clamp01((pageX - left) / w);
    const snapped = Math.round((r * max) / 1_000) * 1_000;
    onChange(snapped);
  };

  const handleGrant = (e: GestureResponderEvent) => {
    const pageX = e.nativeEvent.pageX;
    if (Platform.OS !== 'web') {
      trackRef.current?.measureInWindow((x, _y, w) => {
        if (w > 0) trackRectRef.current = { left: x, width: w };
        updateFromPageX(pageX);
      });
    } else {
      updateFromPageX(pageX);
    }
  };

  const thumbLeft = width > 0 ? Math.min(Math.max(ratio * width - 9, 0), width - 18) : 0;

  return (
    <View style={styles.sliderWrap}>
      <View
        ref={trackRef}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Simulated extra gains slider"
        accessibilityValue={{ min: 0, max, now: value }}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={handleGrant}
        onResponderMove={(e) => updateFromPageX(e.nativeEvent.pageX)}
        style={[styles.sliderTouchArea, Platform.OS === 'web' && ({ userSelect: 'none', cursor: 'pointer' } as object)]}>
        <View style={[styles.sliderTrack, { backgroundColor: theme.border }]}>
          <View style={[styles.sliderFill, { width: `${ratio * 100}%`, backgroundColor: accentColor }]} />
          {width > 0 &&
            milestones.map((m, idx) => (
              <View
                key={`${idx}-${m.value}`}
                pointerEvents="none"
                style={[styles.sliderTick, { left: clamp01(m.value / max) * width - 1, backgroundColor: m.color }]}
              />
            ))}
        </View>
        {width > 0 && (
          <View
            pointerEvents="none"
            style={[
              styles.sliderThumb,
              {
                left: thumbLeft,
                backgroundColor: theme.backgroundElement,
                borderColor: value > 0 ? accentColor : theme.tint,
              },
            ]}
          />
        )}
      </View>
      <View style={styles.sliderLabels}>
        <ThemedText type="small" themeColor="textSecondary">
          $0
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {compact(max / 2)}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {compact(max)}
        </ThemedText>
      </View>
    </View>
  );
}

function CaptureRoomSummary({
  baseFed,
  baseState,
  baseIncome,
  lossLimit,
  compactLayout,
}: {
  baseFed: FederalTax;
  baseState: StateTax | null;
  baseIncome: TaxIncome | null;
  lossLimit: number;
  compactLayout: boolean;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const zeroUpTo = baseFed.capitalGainsBrackets[0]?.upTo ?? 0;
  const fifteenUpTo = baseFed.capitalGainsBrackets[1]?.upTo ?? 0;
  const ordNextEdge = baseFed.brackets.find((b) => Math.abs(b.rate - baseFed.bracketRate) < 1e-6)?.upTo ?? null;

  const ltcgTitle =
    baseFed.zeroRateGainRoom > 0
      ? `${formatWholeCurrency(baseFed.zeroRateGainRoom)} at 0%`
      : baseFed.fifteenRateGainRoom > 0
        ? `${formatWholeCurrency(baseFed.fifteenRateGainRoom)} at 15%`
        : 'In 20% bracket';
  const ltcgSub =
    baseFed.zeroRateGainRoom > 0
      ? `Before 15% tier at ${compact(zeroUpTo)} taxable`
      : baseFed.fifteenRateGainRoom > 0
        ? `Before 20% tier at ${compact(fifteenUpTo)} taxable`
        : 'Top federal capital gains rate';

  const ordTitle =
    baseFed.bracketRoom === null
      ? `Top (${pct(baseFed.bracketRate)})`
      : `${formatWholeCurrency(baseFed.bracketRoom)} left in ${pct(baseFed.bracketRate)}`;
  const ltcgBumpNote =
    baseFed.preferentialIncome > 0 &&
    baseFed.zeroRateGainRoom > 0 &&
    baseFed.bracketRoom !== null &&
    baseFed.zeroRateGainRoom < baseFed.bracketRoom
      ? ` (>${compact(baseFed.zeroRateGainRoom)} bumps LTCG to 15%)`
      : '';
  const ordSub =
    baseFed.bracketRoom === null || ordNextEdge === null
      ? 'Highest ordinary bracket'
      : `Before next bracket at ${compact(ordNextEdge)}${ltcgBumpNote}`;

  const stateNextEdge =
    baseState?.bracketRoom !== null && baseState?.bracketRoom !== undefined
      ? baseState.taxableIncome + baseState.bracketRoom
      : null;

  const niitNote =
    baseFed.niitRoom === 0
      ? `3.8% Net Investment Income Tax (NIIT) active above ${compact(baseFed.niitThreshold)} MAGI.`
      : `${formatWholeCurrency(baseFed.niitRoom)} MAGI room before 3.8% NIIT surtax (${compact(baseFed.niitThreshold)} MAGI).`;

  return (
    <View style={styles.roomWrap}>
      <View style={[styles.roomGrid, compactLayout && styles.roomGridCompact]}>
        {baseIncome && baseIncome.capitalLossCarryforward > 0 && (
          <View style={[styles.roomTile, !compactLayout && styles.roomTileWide, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <ThemedText type="small" themeColor="textSecondary">
              Loss carryforward buffer
            </ThemedText>
            <ThemedText type="smallBold" style={{ color: accents.green.fg }}>
              {formatWholeCurrency(baseIncome.capitalLossCarryforward)} at 0%
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Absorbs ST or LT gains federally before affecting your {formatWholeCurrency(lossLimit)} deduction
            </ThemedText>
          </View>
        )}

        <View style={[styles.roomTile, !compactLayout && styles.roomTileWide, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Federal LTCG room
          </ThemedText>
          <ThemedText
            type="smallBold"
            style={{ color: baseFed.zeroRateGainRoom > 0 ? accents.green.fg : theme.text }}>
            {ltcgTitle}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {ltcgSub}
          </ThemedText>
        </View>

        <View style={[styles.roomTile, !compactLayout && styles.roomTileWide, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Federal ordinary / ST room
          </ThemedText>
          <ThemedText type="smallBold">{ordTitle}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {ordSub}
          </ThemedText>
        </View>

        {baseState && (
          <View style={[styles.roomTile, !compactLayout && styles.roomTileWide, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <ThemedText type="small" themeColor="textSecondary">
              {baseState.state} room (all gains)
            </ThemedText>
            <ThemedText type="smallBold">
              {baseState.method === 'none'
                ? `0% (${baseState.state} has no tax)`
                : baseState.method === 'flat' || baseState.bracketRoom === null
                  ? `${baseState.method === 'flat' ? 'Flat ' : ''}${pct(baseState.bracketRate)} ${baseState.state}`
                  : `${formatWholeCurrency(baseState.bracketRoom)} left in ${pct(baseState.bracketRate)}`}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {baseState.method === 'none'
                ? 'State tax is $0 on capital gains'
                : baseState.bracketRoom !== null && stateNextEdge !== null
                  ? `Next bracket at ${compact(stateNextEdge)} · taxed as ordinary`
                  : 'Gains taxed at ordinary state rate'}
            </ThemedText>
          </View>
        )}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {niitNote}
      </ThemedText>
    </View>
  );
}

function SimulatedEffectBox({
  extraLT,
  extraST,
  baseEst,
  simEst,
  bullets,
  stColor,
  ltColor,
}: {
  extraLT: number;
  extraST: number;
  baseEst: TaxEstimate;
  simEst: TaxEstimate;
  bullets: string[];
  stColor: string;
  ltColor: string;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const totalExtra = extraLT + extraST;
  const fedDelta = simEst.federal.total - baseEst.federal.total;
  const stateDelta = (simEst.state?.total ?? 0) - (baseEst.state?.total ?? 0);
  const totalDelta = simEst.total - baseEst.total;
  const keep = totalExtra - totalDelta;

  const addedCaption =
    extraLT > 0 && extraST > 0
      ? `+${compact(extraLT)} LT · +${compact(extraST)} ST`
      : extraLT > 0
        ? 'Long-term (>1 yr)'
        : 'Short-term (≤1 yr)';

  return (
    <View
      style={[
        styles.simResultBox,
        {
          backgroundColor: accents.orange.bg,
          borderColor: extraLT > 0 ? ltColor : stColor,
        },
      ]}>
      <View style={styles.simMetricsRow}>
        <SimMetric label="Added gains" value={signedDelta(totalExtra)} caption={addedCaption} />
        <SimMetric
          label="Added Federal tax"
          value={signedDelta(fedDelta)}
          caption={`${pct(Math.max(0, fedDelta) / totalExtra)} eff.`}
        />
        {simEst.state && (
          <SimMetric
            label={`Added ${simEst.state.state} tax`}
            value={signedDelta(stateDelta)}
            caption={`${pct(Math.max(0, stateDelta) / totalExtra)} eff.`}
          />
        )}
        <SimMetric
          label="Total added tax"
          value={signedDelta(totalDelta)}
          caption={`${pct(Math.max(0, totalDelta) / totalExtra)} · Keep ${formatWholeCurrency(Math.round(keep))}`}
          strong
        />
      </View>

      {bullets.length > 0 && (
        <View style={[styles.whyList, { borderTopColor: theme.border }]}>
          {bullets.map((b) => (
            <ThemedText key={b} type="small" themeColor="textProse">
              • {b}
            </ThemedText>
          ))}
        </View>
      )}

      <ThemedText type="small" themeColor="textSecondary">
        Read-only preview — doesn’t change your saved tax inputs.
      </ThemedText>
    </View>
  );
}

function SimMetric({
  label,
  value,
  caption,
  strong,
}: {
  label: string;
  value: string;
  caption?: string;
  strong?: boolean;
}) {
  return (
    <View style={styles.simMetric}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText type={strong ? 'cardTitle' : 'smallBold'} style={styles.numLeft}>
        {value}
      </ThemedText>
      {caption && (
        <ThemedText type="small" themeColor="textSecondary">
          {caption}
        </ThemedText>
      )}
    </View>
  );
}

function HoverCard({ info, chartWidth }: { info: HoverInfo; chartWidth: number }) {
  const theme = useTheme();
  const cardW = Math.min(320, Math.max(220, chartWidth));
  const left = Math.min(Math.max(info.anchorX - cardW / 2, 0), Math.max(0, chartWidth - cardW));
  return (
    <ThemedView
      type="backgroundElement"
      pointerEvents="none"
      style={[
        styles.hoverCard,
        {
          left,
          top: info.top,
          width: cardW,
          borderColor: theme.border,
        },
      ]}>
      <View style={styles.hoverCardHead}>
        {info.swatchColor && <View style={[styles.hoverSwatch, { backgroundColor: info.swatchColor }]} />}
        <ThemedText type="smallBold" style={styles.hoverTitle}>
          {info.title}
        </ThemedText>
        {info.badge && (
          <View style={[styles.hoverBadge, { backgroundColor: theme.backgroundSelected }]}>
            <ThemedText type="smallBold" style={styles.hoverBadgeText}>
              {info.badge}
            </ThemedText>
          </View>
        )}
      </View>
      {info.lines.map((line) => (
        <ThemedText key={line} type="small" themeColor="textSecondary" style={styles.hoverLine}>
          {line}
        </ThemedText>
      ))}
    </ThemedView>
  );
}

function HoverLabel({
  label,
  isOpen,
  onEnter,
  onLeave,
  onToggle,
}: {
  label: string;
  isOpen: boolean;
  onEnter: () => void;
  onLeave: () => void;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Explain ${label}`}
      onHoverIn={onEnter}
      onHoverOut={onLeave}
      onPress={onToggle}
      style={({ hovered }) => [styles.hoverLabelBtn, (hovered || isOpen) && { opacity: 0.9 }]}>
      <ThemedText
        type="small"
        themeColor={isOpen ? 'tint' : 'textSecondary'}
        style={[
          styles.bandLabel,
          styles.hoverLabelText,
          { flexShrink: 1, borderBottomColor: isOpen ? theme.tint : theme.border },
        ]}>
        {label}
      </ThemedText>
      <Icon name="info" size={12} themeColor={isOpen ? 'tint' : 'textSecondary'} strokeWidth={2} />
    </Pressable>
  );
}

function FederalBracketChart({
  baseFed,
  simFed,
  fedYear,
  filingLabel,
  extraLT,
  extraST,
  isSimulating,
  narrowMobile,
  showAll,
  onToggleAll,
}: {
  baseFed: FederalTax;
  simFed: FederalTax;
  fedYear: number;
  filingLabel: string;
  extraLT: number;
  extraST: number;
  isSimulating: boolean;
  narrowMobile: boolean;
  showAll: boolean;
  onToggleAll: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const viz = useVizColors();
  const [chartW, setChartW] = useState(0);
  const [hovered, setHovered] = useState<HoverInfo | null>(null);

  const stColor = viz.categorical[6];
  const ltColor = viz.series2;

  const axisMax = useMemo(() => computeFedAxisMax(baseFed, simFed), [baseFed, simFed]);
  const xOf = (v: number) => (chartW <= 0 ? 0 : Math.min(chartW, Math.max(0, (v / axisMax) * chartW)));

  const zeroUpTo = baseFed.capitalGainsBrackets[0]?.upTo ?? 0;
  const fifteenUpTo = baseFed.capitalGainsBrackets[1]?.upTo ?? Infinity;
  const niitTaxable = Math.max(0, simFed.niitThreshold - simFed.deduction);

  const baseOrdEnd = Math.min(baseFed.ordinaryIncome, simFed.ordinaryIncome);
  const simOrdAdded = Math.max(0, simFed.ordinaryIncome - baseFed.ordinaryIncome);
  const basePrefVisible = Math.min(baseFed.preferentialIncome, simFed.preferentialIncome);
  const simPrefAdded = Math.max(0, simFed.preferentialIncome - baseFed.preferentialIncome);

  const xBaseOrd = xOf(baseOrdEnd);
  const xSimOrdEnd = xOf(simFed.ordinaryIncome);
  const xBasePrefEnd = xOf(simFed.ordinaryIncome + basePrefVisible);
  const xTaxableEnd = xOf(simFed.taxableIncome);
  const xZeroEnd = xOf(zeroUpTo);
  const xNiitEnd = xOf(niitTaxable);
  const xFifteenEnd = fifteenUpTo < Infinity ? xOf(fifteenUpTo) : chartW;

  const ltcgCells = useMemo((): LtcgBandCell[] => {
    const cells: LtcgBandCell[] = [];
    const niitApplies = simFed.niitRoom === 0;
    if (niitTaxable > zeroUpTo && niitTaxable < fifteenUpTo) {
      cells.push(
        {
          key: '0%',
          from: 0,
          upTo: zeroUpTo,
          label: '0%',
          shortLabel: '0%',
          tone: 'zero',
          active: simFed.capitalGainsBracketRate === 0 && !niitApplies,
        },
        {
          key: '15%',
          from: zeroUpTo,
          upTo: niitTaxable,
          label: '15%',
          shortLabel: '15%',
          tone: 'normal',
          active: simFed.capitalGainsBracketRate === 0.15 && !niitApplies,
        },
        {
          key: '18.8%',
          from: niitTaxable,
          upTo: fifteenUpTo,
          label: '18.8% (NIIT)',
          shortLabel: '18.8%',
          tone: 'niit',
          active: simFed.capitalGainsBracketRate === 0.15 && niitApplies,
        },
        {
          key: '23.8%',
          from: fifteenUpTo,
          upTo: null,
          label: '23.8% (NIIT)',
          shortLabel: '23.8%',
          tone: 'top',
          active: simFed.capitalGainsBracketRate === 0.2,
        },
      );
    } else if (niitTaxable <= zeroUpTo) {
      cells.push(
        { key: '0%', from: 0, upTo: niitTaxable, label: '0%', shortLabel: '0%', tone: 'zero', active: simFed.capitalGainsBracketRate === 0 && !niitApplies },
        { key: '3.8%', from: niitTaxable, upTo: zeroUpTo, label: '3.8% (NIIT)', shortLabel: '3.8%', tone: 'niit', active: simFed.capitalGainsBracketRate === 0 && niitApplies },
        { key: '18.8%', from: zeroUpTo, upTo: fifteenUpTo, label: '18.8% (NIIT)', shortLabel: '18.8%', tone: 'niit', active: simFed.capitalGainsBracketRate === 0.15 },
        { key: '23.8%', from: fifteenUpTo, upTo: null, label: '23.8% (NIIT)', shortLabel: '23.8%', tone: 'top', active: simFed.capitalGainsBracketRate === 0.2 },
      );
    } else {
      cells.push(
        { key: '0%', from: 0, upTo: zeroUpTo, label: '0%', shortLabel: '0%', tone: 'zero', active: simFed.capitalGainsBracketRate === 0 },
        { key: '15%', from: zeroUpTo, upTo: fifteenUpTo, label: '15%', shortLabel: '15%', tone: 'normal', active: simFed.capitalGainsBracketRate === 0.15 },
        { key: '20%', from: fifteenUpTo, upTo: niitTaxable, label: '20%', shortLabel: '20%', tone: 'normal', active: simFed.capitalGainsBracketRate === 0.2 && !niitApplies },
        { key: '23.8%', from: niitTaxable, upTo: null, label: '23.8% (NIIT)', shortLabel: '23.8%', tone: 'top', active: simFed.capitalGainsBracketRate === 0.2 && niitApplies },
      );
    }
    return cells;
  }, [zeroUpTo, fifteenUpTo, niitTaxable, simFed.niitRoom, simFed.capitalGainsBracketRate]);

  // Determine which federal runway to show dashed after taxable income.
  const runway = useMemo(() => {
    if (simFed.zeroRateGainRoom > 0 && xZeroEnd > xTaxableEnd + 2) {
      return {
        key: 'fed-runway-zero',
        endX: xZeroEnd,
        amount: simFed.zeroRateGainRoom,
        fill: accents.green.bg,
        stroke: accents.green.fg,
        label: `${compact(simFed.zeroRateGainRoom)} at 0%`,
        title: '0% Federal LTCG room left',
        lines: [
          `Up to ${formatWholeCurrency(simFed.zeroRateGainRoom)} more long-term gains (or qualified dividends) fit below ${formatWholeCurrency(zeroUpTo)} taxable income at 0% federal tax.`,
          'Your state may still tax those gains as ordinary income.',
        ],
      };
    }
    if (simFed.niitRoom > 0 && xNiitEnd > xTaxableEnd + 2) {
      return {
        key: 'fed-runway-niit',
        endX: xNiitEnd,
        amount: simFed.niitRoom,
        fill: accents.blue.bg,
        stroke: accents.blue.fg,
        label: `${compact(simFed.niitRoom)} before NIIT`,
        title: 'Room before 3.8% NIIT surtax',
        lines: [
          `Up to ${formatWholeCurrency(simFed.niitRoom)} of additional income stays below the ${formatWholeCurrency(simFed.niitThreshold)} MAGI threshold (${formatWholeCurrency(niitTaxable)} taxable here) where the 3.8% Net Investment Income Tax begins.`,
          `Within this zone, long-term gains are taxed at ${pct(simFed.capitalGainsBracketRate)} federal instead of ${pct(simFed.capitalGainsBracketRate + 0.038)}.`,
        ],
      };
    }
    if (simFed.fifteenRateGainRoom > 0 && fifteenUpTo < axisMax && xFifteenEnd > xTaxableEnd + 2) {
      return {
        key: 'fed-runway-fifteen',
        endX: xFifteenEnd,
        amount: simFed.fifteenRateGainRoom,
        fill: accents.blue.bg,
        stroke: accents.blue.fg,
        label: `${compact(simFed.fifteenRateGainRoom)} at 15%`,
        title: '15% Federal LTCG room left',
        lines: [
          `Up to ${formatWholeCurrency(simFed.fifteenRateGainRoom)} more long-term gains remain below the 20% threshold at ${formatWholeCurrency(fifteenUpTo)} taxable.`,
        ],
      };
    }
    return null;
  }, [
    simFed.zeroRateGainRoom,
    simFed.niitRoom,
    simFed.fifteenRateGainRoom,
    simFed.niitThreshold,
    simFed.capitalGainsBracketRate,
    xZeroEnd,
    xNiitEnd,
    xFifteenEnd,
    xTaxableEnd,
    zeroUpTo,
    niitTaxable,
    fifteenUpTo,
    axisMax,
    accents.green.bg,
    accents.green.fg,
    accents.blue.bg,
    accents.blue.fg,
  ]);

  const segments: BarSegmentHit[] = [];
  if (xBaseOrd > 0.5) {
    segments.push({
      key: 'fed-seg-ord',
      left: 0,
      width: xBaseOrd,
      title: 'Ordinary income & existing ST',
      badge: pct(baseFed.bracketRate),
      swatchColor: viz.series1,
      lines: [
        `${formatWholeCurrency(baseOrdEnd)} ($0 – ${formatWholeCurrency(baseOrdEnd)} taxable).`,
        'Includes wages, RSU vests, self-employment, interest, ordinary dividends, and existing short-term gains minus deductions.',
        'Taxed by the Ordinary brackets row directly above (10%–37%).',
      ],
    });
  }
  if (simOrdAdded > 0 && xSimOrdEnd > xBaseOrd) {
    segments.push({
      key: 'fed-seg-sim-st',
      left: xBaseOrd,
      width: xSimOrdEnd - xBaseOrd,
      title: 'Test short-term gains (≤1 yr)',
      badge: `+${compact(simOrdAdded)}`,
      swatchColor: stColor,
      lines: [
        `+${formatWholeCurrency(simOrdAdded)} (${formatWholeCurrency(baseOrdEnd)} – ${formatWholeCurrency(simFed.ordinaryIncome)} taxable).`,
        'Taxed at Ordinary bracket rates above AND pushes existing long-term gains to the right.',
      ],
    });
  }
  if (xBasePrefEnd > xSimOrdEnd) {
    segments.push({
      key: 'fed-seg-pref',
      left: xSimOrdEnd,
      width: xBasePrefEnd - xSimOrdEnd,
      title: 'Long-term gains & qualified dividends',
      badge: compact(basePrefVisible),
      swatchColor: viz.categorical[2],
      lines: [
        `${formatWholeCurrency(basePrefVisible)} (${formatWholeCurrency(simFed.ordinaryIncome)} – ${formatWholeCurrency(simFed.ordinaryIncome + basePrefVisible)} taxable).`,
        'Stacks on top of ordinary income and uses the lower LTCG & qualified dividend rates below — NOT the ordinary brackets above.',
      ],
    });
  }
  if (simPrefAdded > 0 && xTaxableEnd > xBasePrefEnd) {
    segments.push({
      key: 'fed-seg-sim-lt',
      left: xBasePrefEnd,
      width: xTaxableEnd - xBasePrefEnd,
      title: 'Test long-term gains (>1 yr)',
      badge: `+${compact(simPrefAdded)}`,
      swatchColor: ltColor,
      lines: [
        `+${formatWholeCurrency(simPrefAdded)} (${formatWholeCurrency(simFed.ordinaryIncome + basePrefVisible)} – ${formatWholeCurrency(simFed.taxableIncome)} taxable).`,
        'Uses the LTCG & qualified dividend rates directly below (0% / 15% / 20%, plus 3.8% NIIT above the MAGI limit) — NOT the ordinary brackets above.',
      ],
    });
  }
  if (runway) {
    segments.push({
      key: runway.key,
      left: xTaxableEnd,
      width: Math.max(8, runway.endX - xTaxableEnd),
      title: runway.title,
      badge: compact(runway.amount),
      swatchColor: runway.stroke,
      lines: runway.lines,
    });
  }

  // Hoverable vertical boundary pins.
  const boundaries: BoundaryPin[] = [];
  for (let i = 0; i < simFed.brackets.length; i++) {
    const b = simFed.brackets[i]!;
    const next = simFed.brackets[i + 1];
    if (b.upTo === null || b.upTo >= axisMax || !next) continue;
    const edge = b.upTo;
    const diff = edge - simFed.ordinaryIncome;
    boundaries.push({
      key: `fed-ord-pin-${edge}`,
      edge,
      x: xOf(edge),
      top: 16,
      height: BAND_HEIGHT + 8,
      color: viz.series1,
      title: `Ordinary cutoff: ${formatWholeCurrency(edge)}`,
      badge: `${pct(b.rate)} → ${pct(next.rate)}`,
      lines: [
        `Ordinary income (including short-term gains) above ${formatWholeCurrency(edge)} taxable moves from ${pct(b.rate)} to ${pct(next.rate)}.`,
        diff > 0
          ? `${formatWholeCurrency(diff)} of ordinary/ST room left below this cutoff.`
          : `${formatWholeCurrency(-diff)} of your ordinary income is past this cutoff.`,
        'Note: Long-term gains do NOT jump at this line; they follow the bottom LTCG & NIIT boundaries.',
      ],
    });
  }
  if (zeroUpTo > 0 && zeroUpTo < axisMax) {
    const diff = zeroUpTo - simFed.taxableIncome;
    boundaries.push({
      key: 'fed-cg-zero-pin',
      edge: zeroUpTo,
      x: xZeroEnd,
      top: 16 + BAND_HEIGHT + BAR_HEIGHT - 2,
      height: BAND_HEIGHT + 10,
      color: accents.green.fg,
      title: `0% → 15% LTCG cutoff: ${formatWholeCurrency(zeroUpTo)}`,
      badge: '0% → 15%',
      lines: [
        `Total taxable income above ${formatWholeCurrency(zeroUpTo)} moves long-term gains and qualified dividends from 0% to 15%.`,
        diff > 0
          ? `${formatWholeCurrency(diff)} of 0% long-term gain room remaining.`
          : `${formatWholeCurrency(-diff)} of taxable income sits past the 0% ceiling.`,
      ],
    });
  }
  if (niitTaxable > 0 && niitTaxable < axisMax) {
    const diff = niitTaxable - simFed.taxableIncome;
    boundaries.push({
      key: 'fed-niit-pin',
      edge: niitTaxable,
      x: xNiitEnd,
      top: 16 + BAND_HEIGHT + BAR_HEIGHT - 2,
      height: BAND_HEIGHT + 10,
      color: ltColor,
      title: `3.8% NIIT starts: ${formatWholeCurrency(simFed.niitThreshold)} MAGI`,
      badge: '+3.8% NIIT',
      lines: [
        `Net Investment Income Tax (NIIT) adds 3.8% to investment income (gains, dividends, interest) when your MAGI exceeds ${formatWholeCurrency(simFed.niitThreshold)} (~${formatWholeCurrency(niitTaxable)} taxable here).`,
        diff > 0
          ? `${formatWholeCurrency(diff)} of headroom remaining before NIIT begins.`
          : `${formatWholeCurrency(-diff)} past the NIIT threshold (+3.8% applies to gains above it).`,
      ],
    });
  }
  if (fifteenUpTo < axisMax) {
    const diff = fifteenUpTo - simFed.taxableIncome;
    boundaries.push({
      key: 'fed-cg-fifteen-pin',
      edge: fifteenUpTo,
      x: xFifteenEnd,
      top: 16 + BAND_HEIGHT + BAR_HEIGHT - 2,
      height: BAND_HEIGHT + 10,
      color: theme.textSecondary,
      title: `15% → 20% LTCG cutoff: ${formatWholeCurrency(fifteenUpTo)}`,
      badge: '15% → 20%',
      lines: [
        `Total taxable income above ${formatWholeCurrency(fifteenUpTo)} moves long-term gains from 15% to 20% (+3.8% NIIT = 23.8%).`,
        diff > 0
          ? `${formatWholeCurrency(diff)} of 15% LTCG room remaining.`
          : `${formatWholeCurrency(-diff)} past the 20% threshold.`,
      ],
    });
  }

  const prioritizedFedEdges = [
    zeroUpTo,
    niitTaxable,
    fifteenUpTo,
    ...simFed.brackets.filter((b) => b.upTo !== null && b.upTo < axisMax).map((b) => b.upTo!),
    axisMax,
  ];

  const ordRoomText =
    simFed.bracketRoom === null
      ? 'Top bracket'
      : `${formatWholeCurrency(simFed.bracketRoom)} left in ${pct(simFed.bracketRate)}`;
  const ltcgRoomText =
    simFed.zeroRateGainRoom > 0
      ? `${formatWholeCurrency(simFed.zeroRateGainRoom)} at 0%`
      : simFed.niitRoom > 0
        ? `${formatWholeCurrency(simFed.niitRoom)} before 3.8% NIIT`
        : simFed.fifteenRateGainRoom > 0
          ? `${formatWholeCurrency(simFed.fifteenRateGainRoom)} at 15% (+3.8% NIIT)`
          : 'In 20% + 3.8% NIIT';

  const shownOrdSlices = showAll
    ? simFed.brackets
    : simFed.brackets.filter(
        (b, i) =>
          b.taxed > 0 ||
          (baseFed.brackets[i]?.taxed ?? 0) > 0 ||
          simFed.brackets[i - 1]?.taxed ||
          baseFed.brackets[i - 1]?.taxed,
      );

  const shownCgSlices = showAll
    ? simFed.capitalGainsBrackets
    : simFed.capitalGainsBrackets.filter(
        (b, i) => i < 2 || b.taxed > 0 || (baseFed.capitalGainsBrackets[i]?.taxed ?? 0) > 0,
      );

  const toggleHover = (info: HoverInfo) => {
    setHovered((prev) => (prev?.key === info.key ? null : info));
  };

  return (
    <View style={[styles.chartSection, hovered && styles.chartSectionElevated]}>
      <View style={styles.sectionHeader}>
        <View style={styles.headerTitleCol}>
          <ThemedText type="smallBold">
            Federal ({fedYear}
            {filingLabel ? ` · ${filingLabel}` : ''})
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Room left · Ordinary: {ordRoomText} · Long-term: {ltcgRoomText}
          </ThemedText>
        </View>
        <ThemedText type="smallBold" style={styles.numRight}>
          Taxable:{' '}
          {isSimulating && Math.round(simFed.taxableIncome) !== Math.round(baseFed.taxableIncome)
            ? `${formatWholeCurrency(baseFed.taxableIncome)} → ${formatWholeCurrency(simFed.taxableIncome)}`
            : formatWholeCurrency(baseFed.taxableIncome)}
        </ThemedText>
      </View>

      <View onLayout={(e) => setChartW(e.nativeEvent.layout.width)} style={[styles.chartBox, hovered && styles.chartBoxElevated]}>
        {chartW > 0 && (
          <>
            <HoverLabel
              label="Ordinary brackets"
              isOpen={hovered?.key === 'label-ord'}
              onEnter={() =>
                setHovered({
                  key: 'label-ord',
                  anchorX: 70,
                  top: 22,
                  title: 'Ordinary income brackets (10%–37%)',
                  lines: [
                    'Taxes wages, RSU vesting, self-employment profit, bank interest, ordinary dividends, and short-term capital gains (held ≤1 year).',
                    'Each dollar slice is taxed only at that bracket’s rate — moving into a higher bracket never increases tax on earlier dollars.',
                  ],
                })
              }
              onLeave={() => setHovered((p) => (p?.key === 'label-ord' ? null : p))}
              onToggle={() =>
                toggleHover({
                  key: 'label-ord',
                  anchorX: 70,
                  top: 22,
                  title: 'Ordinary income brackets (10%–37%)',
                  lines: [
                    'Taxes wages, RSU vesting, self-employment profit, bank interest, ordinary dividends, and short-term capital gains (held ≤1 year).',
                    'Each dollar slice is taxed only at that bracket’s rate — moving into a higher bracket never increases tax on earlier dollars.',
                  ],
                })
              }
            />

            <View style={[styles.bandWrap, { width: chartW }]}>
              <BracketBand
                slices={simFed.brackets}
                activeRate={simFed.bracketRate}
                axisMax={axisMax}
                width={chartW}
                highlightBg={accents.blue.bg}
                highlightFg={accents.blue.fg}
              />
              {boundaries
                .filter((pin) => pin.key.startsWith('fed-ord-pin-'))
                .map((pin) => {
                  const active = hovered?.key === pin.key;
                  return (
                    <Pressable
                      key={pin.key}
                      accessibilityRole="button"
                      accessibilityLabel={pin.title}
                      onHoverIn={() =>
                        setHovered({
                          key: pin.key,
                          anchorX: pin.x,
                          top: 19 + BAND_HEIGHT + 6,
                          title: pin.title,
                          badge: pin.badge,
                          swatchColor: pin.color,
                          lines: pin.lines,
                        })
                      }
                      onHoverOut={() => setHovered((p) => (p?.key === pin.key ? null : p))}
                      onPress={() =>
                        toggleHover({
                          key: pin.key,
                          anchorX: pin.x,
                          top: 19 + BAND_HEIGHT + 6,
                          title: pin.title,
                          badge: pin.badge,
                          swatchColor: pin.color,
                          lines: pin.lines,
                        })
                      }
                      style={[styles.pinHit, { left: pin.x - 7, top: -2, height: BAND_HEIGHT + 6 }]}>
                      <View
                        style={[
                          styles.pinLine,
                          {
                            backgroundColor: active ? theme.tint : pin.color,
                            width: active ? 2 : 1,
                            opacity: active ? 1 : 0.45,
                          },
                        ]}
                      />
                      <View
                        style={[
                          styles.pinDot,
                          {
                            backgroundColor: active ? theme.tint : theme.backgroundElement,
                            borderColor: active ? theme.tint : pin.color,
                          },
                        ]}
                      />
                    </Pressable>
                  );
                })}
            </View>

            <View style={[styles.barWrap, { width: chartW, height: BAR_HEIGHT }]}>
              <View style={[styles.barContainer, { backgroundColor: viz.grid }]}>
                <Svg width={chartW} height={BAR_HEIGHT}>
                  <Defs>
                    <Pattern
                      id="simHatchFedST"
                      width={8}
                      height={8}
                      patternUnits="userSpaceOnUse"
                      patternTransform="rotate(45)">
                      <Rect width={8} height={8} fill={stColor} />
                      <Line x1={0} y1={0} x2={0} y2={8} stroke="rgba(255,255,255,0.36)" strokeWidth={3} />
                    </Pattern>
                    <Pattern
                      id="simHatchFedLT"
                      width={8}
                      height={8}
                      patternUnits="userSpaceOnUse"
                      patternTransform="rotate(45)">
                      <Rect width={8} height={8} fill={ltColor} />
                      <Line x1={0} y1={0} x2={0} y2={8} stroke="rgba(255,255,255,0.36)" strokeWidth={3} />
                    </Pattern>
                  </Defs>

                  <Rect x={0} y={0} width={chartW} height={BAR_HEIGHT} fill={viz.grid} />

                  {xBaseOrd > 0.5 && <Rect x={0} y={0} width={xBaseOrd} height={BAR_HEIGHT} fill={viz.series1} />}

                  {simOrdAdded > 0 && xSimOrdEnd > xBaseOrd && (
                    <Rect x={xBaseOrd} y={0} width={xSimOrdEnd - xBaseOrd} height={BAR_HEIGHT} fill="url(#simHatchFedST)" />
                  )}

                  {xBasePrefEnd > xSimOrdEnd && (
                    <Rect
                      x={xSimOrdEnd}
                      y={0}
                      width={xBasePrefEnd - xSimOrdEnd}
                      height={BAR_HEIGHT}
                      fill={viz.categorical[2]}
                    />
                  )}

                  {simPrefAdded > 0 && xTaxableEnd > xBasePrefEnd && (
                    <Rect
                      x={xBasePrefEnd}
                      y={0}
                      width={xTaxableEnd - xBasePrefEnd}
                      height={BAR_HEIGHT}
                      fill="url(#simHatchFedLT)"
                    />
                  )}

                  {runway && (
                    <Rect
                      x={xTaxableEnd}
                      y={1}
                      width={Math.max(0, runway.endX - xTaxableEnd - 1)}
                      height={BAR_HEIGHT - 2}
                      fill={runway.fill}
                      stroke={runway.stroke}
                      strokeWidth={1.5}
                      strokeDasharray="4,3"
                      rx={3}
                    />
                  )}

                  {/* Ordinary bracket dividers ONLY where ordinary income actually sits. */}
                  {simFed.brackets.map((b) => {
                    if (b.upTo === null || b.upTo >= axisMax || b.upTo > simFed.ordinaryIncome) return null;
                    const bx = xOf(b.upTo);
                    return (
                      <Line
                        key={`ord-edge-${b.upTo}`}
                        x1={bx}
                        y1={0}
                        x2={bx}
                        y2={BAR_HEIGHT}
                        stroke={theme.backgroundElement}
                        strokeOpacity={0.65}
                        strokeWidth={1}
                      />
                    );
                  })}

                  {zeroUpTo > 0 && zeroUpTo < axisMax && (
                    <Line
                      x1={xZeroEnd}
                      y1={0}
                      x2={xZeroEnd}
                      y2={BAR_HEIGHT}
                      stroke={accents.green.fg}
                      strokeWidth={1.5}
                      strokeDasharray="3,2"
                    />
                  )}

                  {niitTaxable > 0 && niitTaxable < axisMax && (
                    <Line
                      x1={xNiitEnd}
                      y1={0}
                      x2={xNiitEnd}
                      y2={BAR_HEIGHT}
                      stroke={ltColor}
                      strokeWidth={1.5}
                      strokeDasharray="3,2"
                    />
                  )}

                  {fifteenUpTo < axisMax && (
                    <Line
                      x1={xFifteenEnd}
                      y1={0}
                      x2={xFifteenEnd}
                      y2={BAR_HEIGHT}
                      stroke={theme.textSecondary}
                      strokeWidth={1.5}
                      strokeDasharray="3,2"
                    />
                  )}
                </Svg>

                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  {xBaseOrd >= 52 && <BarLabel left={0} width={xBaseOrd} text={compact(baseOrdEnd)} light />}
                  {simOrdAdded > 0 && xSimOrdEnd - xBaseOrd >= 56 && (
                    <BarLabel left={xBaseOrd} width={xSimOrdEnd - xBaseOrd} text={`+${compact(simOrdAdded)}`} light />
                  )}
                  {xBasePrefEnd - xSimOrdEnd >= 52 && (
                    <BarLabel left={xSimOrdEnd} width={xBasePrefEnd - xSimOrdEnd} text={compact(basePrefVisible)} light />
                  )}
                  {simPrefAdded > 0 && xTaxableEnd - xBasePrefEnd >= 56 && (
                    <BarLabel left={xBasePrefEnd} width={xTaxableEnd - xBasePrefEnd} text={`+${compact(simPrefAdded)}`} light />
                  )}
                  {runway && runway.endX - xTaxableEnd >= 74 && (
                    <BarLabel left={xTaxableEnd} width={runway.endX - xTaxableEnd} text={runway.label} color={runway.stroke} />
                  )}
                </View>
              </View>

              <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
                {segments.map((seg) => (
                  <Pressable
                    key={seg.key}
                    accessibilityRole="button"
                    accessibilityLabel={seg.title}
                    onHoverIn={() =>
                      setHovered({
                        key: seg.key,
                        anchorX: seg.left + seg.width / 2,
                        top: 19 + BAND_HEIGHT + BAR_HEIGHT + 12,
                        title: seg.title,
                        badge: seg.badge,
                        swatchColor: seg.swatchColor,
                        lines: seg.lines,
                      })
                    }
                    onHoverOut={() => setHovered((p) => (p?.key === seg.key ? null : p))}
                    onPress={() =>
                      toggleHover({
                        key: seg.key,
                        anchorX: seg.left + seg.width / 2,
                        top: 19 + BAND_HEIGHT + BAR_HEIGHT + 12,
                        title: seg.title,
                        badge: seg.badge,
                        swatchColor: seg.swatchColor,
                        lines: seg.lines,
                      })
                    }
                    style={({ hovered: h }) => [
                      styles.segHit,
                      { left: seg.left, width: seg.width },
                      h && { backgroundColor: 'rgba(255,255,255,0.14)' },
                    ]}
                  />
                ))}
              </View>
            </View>

            {/* LTCG + NIIT Band */}
            <View style={[styles.bandWrap, { width: chartW }]}>
              <View style={[styles.band, { width: chartW, borderColor: theme.border, backgroundColor: theme.background }]}>
                {ltcgCells.map((c) => {
                  if (c.from >= axisMax) return null;
                  const left = xOf(c.from);
                  const right = xOf(c.upTo ?? axisMax);
                  const cellW = right - left;
                  if (cellW < 1) return null;
                  const bg =
                    c.tone === 'zero'
                      ? accents.green.bg
                      : c.tone === 'niit' || c.tone === 'top'
                        ? accents.orange.bg
                        : 'transparent';
                  const fg =
                    c.tone === 'zero'
                      ? accents.green.fg
                      : c.tone === 'niit' || c.tone === 'top'
                        ? accents.orange.fg
                        : theme.textSecondary;
                  const text = cellW >= 82 ? c.label : cellW >= 34 ? c.shortLabel : null;
                  return (
                    <View
                      key={c.key}
                      style={[
                        styles.bandCell,
                        { left, width: cellW, borderRightColor: theme.border, backgroundColor: bg },
                      ]}>
                      {text && (
                        <ThemedText
                          type={c.active || c.tone === 'zero' ? 'smallBold' : 'small'}
                          style={[styles.bandText, { color: fg }]}
                          numberOfLines={1}>
                          {text}
                        </ThemedText>
                      )}
                    </View>
                  );
                })}
              </View>
              {boundaries
                .filter((pin) => !pin.key.startsWith('fed-ord-pin-'))
                .map((pin) => {
                  const active = hovered?.key === pin.key;
                  return (
                    <Pressable
                      key={pin.key}
                      accessibilityRole="button"
                      accessibilityLabel={pin.title}
                      onHoverIn={() =>
                        setHovered({
                          key: pin.key,
                          anchorX: pin.x,
                          top: 19 + BAND_HEIGHT + BAR_HEIGHT + BAND_HEIGHT + 20,
                          title: pin.title,
                          badge: pin.badge,
                          swatchColor: pin.color,
                          lines: pin.lines,
                        })
                      }
                      onHoverOut={() => setHovered((p) => (p?.key === pin.key ? null : p))}
                      onPress={() =>
                        toggleHover({
                          key: pin.key,
                          anchorX: pin.x,
                          top: 19 + BAND_HEIGHT + BAR_HEIGHT + BAND_HEIGHT + 20,
                          title: pin.title,
                          badge: pin.badge,
                          swatchColor: pin.color,
                          lines: pin.lines,
                        })
                      }
                      style={[styles.pinHit, styles.pinHitBottom, { left: pin.x - 7, top: -4, height: BAND_HEIGHT + 6 }]}>
                      <View
                        style={[
                          styles.pinLine,
                          {
                            backgroundColor: active ? theme.tint : pin.color,
                            width: active ? 2 : 1,
                            opacity: active ? 1 : 0.55,
                          },
                        ]}
                      />
                      <View
                        style={[
                          styles.pinDot,
                          styles.pinDotBottom,
                          {
                            backgroundColor: active ? theme.tint : theme.backgroundElement,
                            borderColor: active ? theme.tint : pin.color,
                          },
                        ]}
                      />
                    </Pressable>
                  );
                })}
            </View>

            <HoverLabel
              label="Long-term gains & qualified dividends rates (+ 3.8% NIIT threshold)"
              isOpen={hovered?.key === 'label-ltcg'}
              onEnter={() =>
                setHovered({
                  key: 'label-ltcg',
                  anchorX: 140,
                  top: 18 + BAND_HEIGHT + BAR_HEIGHT + BAND_HEIGHT + 28,
                  title: 'Long-term gains, qualified dividends & NIIT',
                  lines: [
                    'Long-term capital gains (held >1 year) and qualified dividends stack on top of ordinary income and use 0%, 15%, or 20% federal tiers.',
                    `NIIT (Net Investment Income Tax): an extra 3.8% surtax applies to investment gains, dividends, and interest when MAGI exceeds ${formatWholeCurrency(simFed.niitThreshold)} (~${formatWholeCurrency(niitTaxable)} taxable here), turning 15% into 18.8%.`,
                  ],
                })
              }
              onLeave={() => setHovered((p) => (p?.key === 'label-ltcg' ? null : p))}
              onToggle={() =>
                toggleHover({
                  key: 'label-ltcg',
                  anchorX: 140,
                  top: 18 + BAND_HEIGHT + BAR_HEIGHT + BAND_HEIGHT + 28,
                  title: 'Long-term gains, qualified dividends & NIIT',
                  lines: [
                    'Long-term capital gains (held >1 year) and qualified dividends stack on top of ordinary income and use 0%, 15%, or 20% federal tiers.',
                    `NIIT (Net Investment Income Tax): an extra 3.8% surtax applies to investment gains, dividends, and interest when MAGI exceeds ${formatWholeCurrency(simFed.niitThreshold)} (~${formatWholeCurrency(niitTaxable)} taxable here), turning 15% into 18.8%.`,
                  ],
                })
              }
            />

            <AxisTicks prioritizedEdges={prioritizedFedEdges} axisMax={axisMax} width={chartW} />

            {hovered && <HoverCard info={hovered} chartWidth={chartW} />}
          </>
        )}
      </View>

      <View style={styles.breakdownCols}>
        <View style={[styles.breakdownBox, styles.breakdownCol, { borderColor: theme.border }]}>
          <TableHeader
            title="Ordinary brackets"
            isSimulating={isSimulating}
            narrowMobile={narrowMobile}
          />
          {shownOrdSlices.map((b, i) => {
            const baseTaxed = baseFed.brackets[i]?.taxed ?? 0;
            const current = Math.abs(b.rate - simFed.bracketRate) < 1e-6;
            const changed = isSimulating && Math.round(b.taxed) !== Math.round(baseTaxed);
            const range = b.upTo === null ? `over ${compact(b.from)}` : `${compact(b.from)}–${compact(b.upTo)}`;
            return (
              <ComparisonRow
                key={`fed-ord-${b.rate}`}
                rateLabel={pct(b.rate)}
                rangeLabel={range}
                currentAmount={baseTaxed}
                currentTax={baseTaxed * b.rate}
                simAmount={b.taxed}
                simTax={b.taxed * b.rate}
                isCurrentBracket={current}
                isSimulating={isSimulating}
                changed={changed}
                highlightColor={accents.blue.fg}
                changeColor={stColor}
                narrowMobile={narrowMobile}
              />
            );
          })}
        </View>

        <View style={[styles.breakdownBox, styles.breakdownCol, { borderColor: theme.border }]}>
          <TableHeader
            title="LTCG & qual. dividends"
            isSimulating={isSimulating}
            narrowMobile={narrowMobile}
          />
          {shownCgSlices.map((b, i) => {
            const baseTaxed = baseFed.capitalGainsBrackets[i]?.taxed ?? 0;
            const current = Math.abs(b.rate - simFed.capitalGainsBracketRate) < 1e-6;
            const changed = isSimulating && Math.round(b.taxed) !== Math.round(baseTaxed);
            const tierLabel = b.upTo === null ? `over ${compact(b.from)}` : `up to ${compact(b.upTo)}`;
            return (
              <ComparisonRow
                key={`fed-cg-${b.rate}`}
                rateLabel={pct(b.rate)}
                rangeLabel={tierLabel}
                currentAmount={baseTaxed}
                currentTax={baseTaxed * b.rate}
                simAmount={b.taxed}
                simTax={b.taxed * b.rate}
                isCurrentBracket={current}
                isSimulating={isSimulating}
                changed={changed}
                highlightColor={b.rate === 0 ? accents.green.fg : accents.blue.fg}
                changeColor={extraLT > 0 ? ltColor : stColor}
                narrowMobile={narrowMobile}
              />
            );
          })}
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={onToggleAll}
        style={({ hovered: h, pressed }) => [styles.toggleLink, (h || pressed) && { opacity: 0.75 }]}>
        <ThemedText type="small" themeColor="tint">
          {showAll ? 'Show active federal brackets' : 'Show all federal brackets'}
        </ThemedText>
      </Pressable>
    </View>
  );
}

function StateBracketSection({
  baseState,
  simState,
  baseFed,
  simFed,
  extraLT,
  extraST,
  isSimulating,
  narrowMobile,
  showAll,
  onToggleAll,
  onShowProfile,
}: {
  baseState: StateTax | null;
  simState: StateTax | null;
  baseFed: FederalTax;
  simFed: FederalTax;
  extraLT: number;
  extraST: number;
  isSimulating: boolean;
  narrowMobile: boolean;
  showAll: boolean;
  onToggleAll: () => void;
  onShowProfile: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const viz = useVizColors();
  const [chartW, setChartW] = useState(0);
  const [hovered, setHovered] = useState<HoverInfo | null>(null);
  const [pillOpen, setPillOpen] = useState(false);

  const stColor = viz.categorical[6];
  const ltColor = viz.series2;

  if (!baseState || !simState) {
    return (
      <View style={styles.statePromptRow}>
        <View style={styles.statePromptText}>
          <ThemedText type="smallBold">State brackets not included</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Add your US state in Profile to see state brackets and how gains affect state tax.
          </ThemedText>
        </View>
        <Button label="Set state in profile" variant="secondary" size="small" onPress={onShowProfile} />
      </View>
    );
  }

  const fullStateName = stateName(baseState.state) ?? baseState.state;

  if (baseState.method === 'none') {
    return (
      <View style={[styles.statusStrip, { backgroundColor: accents.green.bg, borderColor: theme.border }]}>
        <ThemedText type="smallBold" style={{ color: accents.green.fg }}>
          {fullStateName} ({baseState.state}) · No state income tax
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {baseState.state === 'WA'
            ? 'Washington does not tax wages, though long-term capital gains above $290,000 face a state capital gains tax (not modeled here).'
            : 'Ordinary income and capital gains have $0 state income tax.'}
        </ThemedText>
      </View>
    );
  }

  const bridgeParts = [`Federal AGI ${formatWholeCurrency(simFed.agi)}`];
  if (simState.hsaAddedBack > 0) {
    bridgeParts.push(`+ ${formatWholeCurrency(simState.hsaAddedBack)} HSA (taxed by ${simState.state})`);
  }
  if (simState.capitalLossAddedBack > 0) {
    bridgeParts.push(`+ ${formatWholeCurrency(simState.capitalLossAddedBack)} capital-loss add-back (${simState.state} disallows)`);
  }
  if (simState.deduction > 0) {
    bridgeParts.push(`− ${formatWholeCurrency(simState.deduction)} ${simState.state} deduction`);
  }
  const bridgeText = `${bridgeParts.join(' ')} = ${formatWholeCurrency(simState.taxableIncome)} ${simState.state} taxable`;

  if (baseState.method === 'flat' || baseState.brackets.length <= 1) {
    return (
      <View style={styles.chartSection}>
        <View style={styles.sectionHeader}>
          <View style={styles.stateTitleWrap}>
            <ThemedText type="smallBold">
              {fullStateName} ({baseState.state})
            </ThemedText>
            <View style={[styles.inlinePill, { backgroundColor: theme.backgroundSelected }]}>
              <ThemedText type="small" themeColor="textSecondary" style={styles.pillText}>
                Flat {pct(simState.bracketRate)} · all gains taxed same
              </ThemedText>
            </View>
          </View>
          <ThemedText type="smallBold" style={styles.numRight}>
            Taxable:{' '}
            {isSimulating && Math.round(simState.taxableIncome) !== Math.round(baseState.taxableIncome)
              ? `${formatWholeCurrency(baseState.taxableIncome)} → ${formatWholeCurrency(simState.taxableIncome)}`
              : formatWholeCurrency(baseState.taxableIncome)}
          </ThemedText>
        </View>
        <ThemedText type="small" themeColor="textSecondary">
          {bridgeText}
          {simState.surcharge ? ` · +${pct(simState.surcharge.rate)} surtax over ${compact(simState.surcharge.from)}` : ''}
        </ThemedText>
      </View>
    );
  }

  const axisMax = computeStateAxisMax(baseState, simState);
  const xOf = (v: number) => (chartW <= 0 ? 0 : Math.min(chartW, Math.max(0, (v / axisMax) * chartW)));

  const baseTaxable = baseState.taxableIncome;
  const simTaxable = simState.taxableIncome;
  const addedTaxable = Math.max(0, simTaxable - baseTaxable);
  const totalAddedInput = extraST + extraLT;
  const addedSt = totalAddedInput > 0 ? Math.round((addedTaxable * extraST) / totalAddedInput) : 0;
  const addedLt = Math.max(0, addedTaxable - addedSt);

  const basePref = Math.min(baseTaxable, baseFed.preferentialIncome);
  const baseOrd = Math.max(0, baseTaxable - basePref);

  const xBaseOrd = xOf(baseOrd);
  const xStEnd = xOf(baseOrd + addedSt);
  const xPrefEnd = xOf(baseOrd + addedSt + basePref);
  const xSimTotal = xOf(simTaxable);
  const xRoomEnd = simState.bracketRoom !== null ? xOf(simTaxable + simState.bracketRoom) : xSimTotal;

  const stateSegments: BarSegmentHit[] = [];
  if (xBaseOrd > 0.5) {
    stateSegments.push({
      key: 'st-seg-ord',
      left: 0,
      width: xBaseOrd,
      title: `${baseState.state} ordinary income & existing ST`,
      badge: compact(baseOrd),
      swatchColor: viz.series1,
      lines: [
        `${formatWholeCurrency(baseOrd)} ($0 – ${formatWholeCurrency(baseOrd)} state taxable).`,
        `${fullStateName} taxes wages, ordinary income, and capital gains on the same progressive bracket ladder.`,
      ],
    });
  }
  if (addedSt > 0 && xStEnd > xBaseOrd) {
    stateSegments.push({
      key: 'st-seg-sim-st',
      left: xBaseOrd,
      width: xStEnd - xBaseOrd,
      title: `Test short-term gains in ${baseState.state}`,
      badge: `+${compact(addedSt)}`,
      swatchColor: stColor,
      lines: [
        `+${formatWholeCurrency(addedSt)} added to ${baseState.state} taxable income.`,
        `Taxed across your ${baseState.state} ordinary brackets.`,
      ],
    });
  }
  if (xPrefEnd > xStEnd) {
    stateSegments.push({
      key: 'st-seg-pref',
      left: xStEnd,
      width: xPrefEnd - xStEnd,
      title: `Long-term gains & qual. dividends in ${baseState.state}`,
      badge: compact(basePref),
      swatchColor: viz.categorical[2],
      lines: [
        `${formatWholeCurrency(basePref)} of long-term gains and qualified dividends.`,
        `Unlike federal taxes, ${fullStateName} does not have a lower 0%/15% LTCG tier — it taxes these at ordinary ${baseState.state} rates.`,
      ],
    });
  }
  if (addedLt > 0 && xSimTotal > xPrefEnd) {
    stateSegments.push({
      key: 'st-seg-sim-lt',
      left: xPrefEnd,
      width: xSimTotal - xPrefEnd,
      title: `Test long-term gains in ${baseState.state}`,
      badge: `+${compact(addedLt)}`,
      swatchColor: ltColor,
      lines: [
        `+${formatWholeCurrency(addedLt)} added to ${baseState.state} taxable income.`,
        `${fullStateName} taxes long-term gains at ordinary brackets (${pct(simState.bracketRate)} marginal here).`,
      ],
    });
  }
  if (simState.bracketRoom !== null && simState.bracketRoom > 0 && xRoomEnd > xSimTotal + 2) {
    stateSegments.push({
      key: 'st-seg-room',
      left: xSimTotal,
      width: Math.max(8, xRoomEnd - xSimTotal),
      title: `Remaining ${baseState.state} ${pct(simState.bracketRate)} room`,
      badge: compact(simState.bracketRoom),
      swatchColor: accents.blue.fg,
      lines: [
        `${formatWholeCurrency(simState.bracketRoom)} more taxable income stays in the ${pct(simState.bracketRate)} ${baseState.state} bracket before moving up.`,
      ],
    });
  }

  const stateBoundaries: BoundaryPin[] = [];
  for (let i = 0; i < simState.brackets.length; i++) {
    const b = simState.brackets[i]!;
    const next = simState.brackets[i + 1];
    if (b.upTo === null || b.upTo >= axisMax || !next) continue;
    const edge = b.upTo;
    const diff = edge - simTaxable;
    stateBoundaries.push({
      key: `st-pin-${edge}`,
      edge,
      x: xOf(edge),
      top: 0,
      height: BAND_HEIGHT + 8,
      color: viz.series1,
      title: `${baseState.state} cutoff: ${formatWholeCurrency(edge)}`,
      badge: `${pct(b.rate)} → ${pct(next.rate)}`,
      lines: [
        `${fullStateName} taxable income above ${formatWholeCurrency(edge)} moves from ${pct(b.rate)} to ${pct(next.rate)}.`,
        diff > 0
          ? `${formatWholeCurrency(diff)} of room left below this cutoff.`
          : `${formatWholeCurrency(-diff)} past this cutoff.`,
      ],
    });
  }

  const prioritizedStateEdges = [
    ...simState.brackets.filter((b) => b.upTo !== null && b.upTo < axisMax).map((b) => b.upTo!),
    axisMax,
  ];

  const activeIdx = Math.max(
    0,
    simState.brackets.findIndex((b) => Math.abs(b.rate - simState.bracketRate) < 1e-6),
  );
  const fullLowerCount = simState.brackets.filter(
    (b, i) => i < activeIdx && b.upTo !== null && b.taxed >= b.upTo - b.from - 0.5,
  ).length;
  const collapseLower = !showAll && fullLowerCount > 2;
  const collapsedEndIdx = collapseLower ? Math.max(0, activeIdx - 1) : 0;
  const collapsedSlices = simState.brackets.slice(0, collapsedEndIdx);
  const collapsedBaseSlices = baseState.brackets.slice(0, collapsedEndIdx);
  const collapsedTaxed = collapsedSlices.reduce((s, b) => s + b.taxed, 0);
  const collapsedTax = collapsedSlices.reduce((s, b) => s + b.taxed * b.rate, 0);
  const collapsedBaseTaxed = collapsedBaseSlices.reduce((s, b) => s + b.taxed, 0);
  const collapsedBaseTax = collapsedBaseSlices.reduce((s, b) => s + b.taxed * b.rate, 0);

  const visibleSlices = showAll
    ? simState.brackets
    : simState.brackets.filter(
        (b, i) =>
          i >= collapsedEndIdx &&
          (i <= activeIdx + 1 || b.taxed > 0 || (baseState.brackets[i]?.taxed ?? 0) > 0),
      );

  const toggleHover = (info: HoverInfo) => {
    setHovered((prev) => (prev?.key === info.key ? null : info));
  };

  return (
    <View style={[styles.chartSection, (hovered || pillOpen) && styles.chartSectionElevated]}>
      <View style={styles.sectionHeader}>
        <View style={styles.stateTitleWrap}>
          <ThemedText type="smallBold">
            {fullStateName} ({baseState.state})
          </ThemedText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Explain state capital gains treatment"
            onHoverIn={() => setPillOpen(true)}
            onHoverOut={() => setPillOpen(false)}
            onPress={() => setPillOpen((v) => !v)}
            style={({ hovered: h }) => [
              styles.inlinePill,
              styles.inlinePillHover,
              { backgroundColor: h || pillOpen ? theme.backgroundSelected : theme.background },
              { borderColor: pillOpen ? theme.tint : theme.border },
            ]}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.pillText}>
              All gains taxed as ordinary
            </ThemedText>
            <Icon name="info" size={11} themeColor="textSecondary" strokeWidth={2} />
          </Pressable>
        </View>
        <ThemedText type="smallBold" style={styles.numRight}>
          Taxable:{' '}
          {isSimulating && Math.round(simTaxable) !== Math.round(baseTaxable)
            ? `${formatWholeCurrency(baseTaxable)} → ${formatWholeCurrency(simTaxable)}`
            : formatWholeCurrency(baseTaxable)}
        </ThemedText>
      </View>

      {pillOpen && (
        <View style={[styles.pillExplainer, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary">
            {fullStateName} does not have separate 0% / 15% / 20% long-term capital gains rates. All short-term and long-term gains stack on top of ordinary income and are taxed at standard {baseState.state} brackets.
          </ThemedText>
        </View>
      )}

      <ThemedText type="small" themeColor="textSecondary">
        {bridgeText}
      </ThemedText>

      <View onLayout={(e) => setChartW(e.nativeEvent.layout.width)} style={[styles.chartBox, hovered && styles.chartBoxElevated]}>
        {chartW > 0 && (
          <>
            <View style={[styles.bandWrap, { width: chartW }]}>
              <BracketBand
                slices={simState.brackets}
                activeRate={simState.bracketRate}
                axisMax={axisMax}
                width={chartW}
                highlightBg={accents.blue.bg}
                highlightFg={accents.blue.fg}
              />
              {stateBoundaries.map((pin) => {
                const active = hovered?.key === pin.key;
                return (
                  <Pressable
                    key={pin.key}
                    accessibilityRole="button"
                    accessibilityLabel={pin.title}
                    onHoverIn={() =>
                      setHovered({
                        key: pin.key,
                        anchorX: pin.x,
                        top: BAND_HEIGHT + 6,
                        title: pin.title,
                        badge: pin.badge,
                        swatchColor: pin.color,
                        lines: pin.lines,
                      })
                    }
                    onHoverOut={() => setHovered((p) => (p?.key === pin.key ? null : p))}
                    onPress={() =>
                      toggleHover({
                        key: pin.key,
                        anchorX: pin.x,
                        top: BAND_HEIGHT + 6,
                        title: pin.title,
                        badge: pin.badge,
                        swatchColor: pin.color,
                        lines: pin.lines,
                      })
                    }
                    style={[styles.pinHit, { left: pin.x - 7, top: -2, height: BAND_HEIGHT + 6 }]}>
                    <View
                      style={[
                        styles.pinLine,
                        {
                          backgroundColor: active ? theme.tint : pin.color,
                          width: active ? 2 : 1,
                          opacity: active ? 1 : 0.45,
                        },
                      ]}
                    />
                    <View
                      style={[
                        styles.pinDot,
                        {
                          backgroundColor: active ? theme.tint : theme.backgroundElement,
                          borderColor: active ? theme.tint : pin.color,
                        },
                      ]}
                    />
                  </Pressable>
                );
              })}
            </View>

            <View style={[styles.barWrap, { width: chartW, height: BAR_HEIGHT - 2 }]}>
              <View style={[styles.barContainer, styles.stateBarContainer, { backgroundColor: viz.grid }]}>
                <Svg width={chartW} height={BAR_HEIGHT - 2}>
                  <Defs>
                    <Pattern
                      id="simHatchStateST"
                      width={8}
                      height={8}
                      patternUnits="userSpaceOnUse"
                      patternTransform="rotate(45)">
                      <Rect width={8} height={8} fill={stColor} />
                      <Line x1={0} y1={0} x2={0} y2={8} stroke="rgba(255,255,255,0.36)" strokeWidth={3} />
                    </Pattern>
                    <Pattern
                      id="simHatchStateLT"
                      width={8}
                      height={8}
                      patternUnits="userSpaceOnUse"
                      patternTransform="rotate(45)">
                      <Rect width={8} height={8} fill={ltColor} />
                      <Line x1={0} y1={0} x2={0} y2={8} stroke="rgba(255,255,255,0.36)" strokeWidth={3} />
                    </Pattern>
                  </Defs>

                  <Rect x={0} y={0} width={chartW} height={BAR_HEIGHT - 2} fill={viz.grid} />

                  {xBaseOrd > 0.5 && <Rect x={0} y={0} width={xBaseOrd} height={BAR_HEIGHT - 2} fill={viz.series1} />}

                  {addedSt > 0 && xStEnd > xBaseOrd && (
                    <Rect x={xBaseOrd} y={0} width={xStEnd - xBaseOrd} height={BAR_HEIGHT - 2} fill="url(#simHatchStateST)" />
                  )}

                  {xPrefEnd > xStEnd && (
                    <Rect
                      x={xStEnd}
                      y={0}
                      width={xPrefEnd - xStEnd}
                      height={BAR_HEIGHT - 2}
                      fill={viz.categorical[2]}
                    />
                  )}

                  {addedLt > 0 && xSimTotal > xPrefEnd && (
                    <Rect
                      x={xPrefEnd}
                      y={0}
                      width={xSimTotal - xPrefEnd}
                      height={BAR_HEIGHT - 2}
                      fill="url(#simHatchStateLT)"
                    />
                  )}

                  {simState.bracketRoom !== null && simState.bracketRoom > 0 && xRoomEnd > xSimTotal + 2 && (
                    <Rect
                      x={xSimTotal}
                      y={1}
                      width={Math.max(0, xRoomEnd - xSimTotal - 1)}
                      height={BAR_HEIGHT - 4}
                      fill={accents.blue.bg}
                      stroke={accents.blue.fg}
                      strokeOpacity={0.55}
                      strokeWidth={1.25}
                      strokeDasharray="4,3"
                      rx={3}
                    />
                  )}

                  {simState.brackets.map((b) => {
                    if (b.upTo === null || b.upTo >= axisMax || b.upTo > simTaxable) return null;
                    const bx = xOf(b.upTo);
                    return (
                      <Line
                        key={`st-edge-${b.upTo}`}
                        x1={bx}
                        y1={0}
                        x2={bx}
                        y2={BAR_HEIGHT - 2}
                        stroke={theme.backgroundElement}
                        strokeOpacity={0.65}
                        strokeWidth={1}
                      />
                    );
                  })}
                </Svg>

                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  {xBaseOrd >= 52 && <BarLabel left={0} width={xBaseOrd} text={compact(baseOrd)} light />}
                  {addedSt > 0 && xStEnd - xBaseOrd >= 56 && (
                    <BarLabel left={xBaseOrd} width={xStEnd - xBaseOrd} text={`+${compact(addedSt)}`} light />
                  )}
                  {xPrefEnd - xStEnd >= 52 && (
                    <BarLabel left={xStEnd} width={xPrefEnd - xStEnd} text={compact(basePref)} light />
                  )}
                  {addedLt > 0 && xSimTotal - xPrefEnd >= 56 && (
                    <BarLabel left={xPrefEnd} width={xSimTotal - xPrefEnd} text={`+${compact(addedLt)}`} light />
                  )}
                  {simState.bracketRoom !== null && simState.bracketRoom > 0 && xRoomEnd - xSimTotal >= 72 && (
                    <BarLabel
                      left={xSimTotal}
                      width={xRoomEnd - xSimTotal}
                      text={`${compact(simState.bracketRoom)} room`}
                      color={accents.blue.fg}
                    />
                  )}
                </View>
              </View>

              <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
                {stateSegments.map((seg) => (
                  <Pressable
                    key={seg.key}
                    accessibilityRole="button"
                    accessibilityLabel={seg.title}
                    onHoverIn={() =>
                      setHovered({
                        key: seg.key,
                        anchorX: seg.left + seg.width / 2,
                        top: BAND_HEIGHT + BAR_HEIGHT + 8,
                        title: seg.title,
                        badge: seg.badge,
                        swatchColor: seg.swatchColor,
                        lines: seg.lines,
                      })
                    }
                    onHoverOut={() => setHovered((p) => (p?.key === seg.key ? null : p))}
                    onPress={() =>
                      toggleHover({
                        key: seg.key,
                        anchorX: seg.left + seg.width / 2,
                        top: BAND_HEIGHT + BAR_HEIGHT + 8,
                        title: seg.title,
                        badge: seg.badge,
                        swatchColor: seg.swatchColor,
                        lines: seg.lines,
                      })
                    }
                    style={({ hovered: h }) => [
                      styles.segHit,
                      { left: seg.left, width: seg.width },
                      h && { backgroundColor: 'rgba(255,255,255,0.14)' },
                    ]}
                  />
                ))}
              </View>
            </View>

            <AxisTicks prioritizedEdges={prioritizedStateEdges} axisMax={axisMax} width={chartW} />

            {hovered && <HoverCard info={hovered} chartWidth={chartW} />}
          </>
        )}
      </View>

      <View style={[styles.breakdownBox, { borderColor: theme.border }]}>
        <TableHeader
          title={`${baseState.state} brackets`}
          isSimulating={isSimulating}
          narrowMobile={narrowMobile}
        />
        {collapseLower && collapsedSlices.length > 0 && (
          <ComparisonRow
            rateLabel={`${pct(collapsedSlices[0]!.rate)}–${pct(collapsedSlices[collapsedSlices.length - 1]!.rate)}`}
            rangeLabel={`(full) $0–${compact(collapsedSlices[collapsedSlices.length - 1]!.upTo ?? 0)}`}
            currentAmount={collapsedBaseTaxed}
            currentTax={collapsedBaseTax}
            simAmount={collapsedTaxed}
            simTax={collapsedTax}
            isCurrentBracket={false}
            isSimulating={isSimulating}
            changed={isSimulating && Math.round(collapsedTaxed) !== Math.round(collapsedBaseTaxed)}
            highlightColor={accents.blue.fg}
            changeColor={extraLT > 0 ? ltColor : stColor}
            narrowMobile={narrowMobile}
          />
        )}

        {visibleSlices.map((b) => {
          const origIdx = simState.brackets.indexOf(b);
          const baseTaxed = baseState.brackets[origIdx]?.taxed ?? 0;
          const current = Math.abs(b.rate - simState.bracketRate) < 1e-6;
          const changed = isSimulating && Math.round(b.taxed) !== Math.round(baseTaxed);
          const range = b.upTo === null ? `over ${compact(b.from)}` : `${compact(b.from)}–${compact(b.upTo)}`;
          return (
            <ComparisonRow
              key={`st-${b.rate}-${b.from}`}
              rateLabel={pct(b.rate)}
              rangeLabel={range}
              currentAmount={baseTaxed}
              currentTax={baseTaxed * b.rate}
              simAmount={b.taxed}
              simTax={b.taxed * b.rate}
              isCurrentBracket={current}
              isSimulating={isSimulating}
              changed={changed}
              highlightColor={accents.blue.fg}
              changeColor={extraLT > 0 ? ltColor : stColor}
              narrowMobile={narrowMobile}
            />
          );
        })}
      </View>

      <View style={styles.stateFooterRow}>
        {(simState.brackets.length > 3 || showAll) && (
          <Pressable
            accessibilityRole="button"
            onPress={onToggleAll}
            style={({ hovered: h, pressed }) => [styles.toggleLink, (h || pressed) && { opacity: 0.75 }]}>
            <ThemedText type="small" themeColor="tint">
              {showAll ? `Show active ${baseState.state} brackets` : `Show all ${baseState.state} brackets`}
            </ThemedText>
          </Pressable>
        )}
        {(simState.credits > 0 || simState.surcharge) && (
          <ThemedText type="small" themeColor="textSecondary">
            {[
              simState.credits > 0 ? `Less ${formatWholeCurrency(simState.credits)} exemption credit` : null,
              simState.surcharge ? `+${pct(simState.surcharge.rate)} surtax over ${compact(simState.surcharge.from)}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </ThemedText>
        )}
      </View>
    </View>
  );
}

function TableHeader({
  title,
  isSimulating,
  narrowMobile,
}: {
  title: string;
  isSimulating: boolean;
  narrowMobile: boolean;
}) {
  return (
    <View style={styles.tableHeaderRow}>
      <ThemedText type="smallBold" style={styles.tableTitle}>
        {title}
      </ThemedText>
      {isSimulating ? (
        <View style={styles.compareCols}>
          <ThemedText type="small" themeColor="textSecondary" style={[styles.compareCol, narrowMobile && styles.compareColCompact]}>
            Current
          </ThemedText>
          <ThemedText type="smallBold" style={[styles.compareCol, narrowMobile && styles.compareColCompact]}>
            With test
          </ThemedText>
        </View>
      ) : (
        <View style={styles.compareCols}>
          <ThemedText type="small" themeColor="textSecondary" style={[styles.singleCol, narrowMobile && styles.singleColCompact]}>
            Taxed · Tax
          </ThemedText>
        </View>
      )}
    </View>
  );
}

function ComparisonRow({
  rateLabel,
  rangeLabel,
  currentAmount,
  currentTax,
  simAmount,
  simTax,
  isCurrentBracket,
  isSimulating,
  changed,
  highlightColor,
  changeColor,
  narrowMobile,
}: {
  rateLabel: string;
  rangeLabel: string;
  currentAmount: number;
  currentTax: number;
  simAmount: number;
  simTax: number;
  isCurrentBracket: boolean;
  isSimulating: boolean;
  changed: boolean;
  highlightColor: string;
  changeColor: string;
  narrowMobile: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.sliceRow, { borderTopColor: theme.border }]}>
      <View style={styles.sliceLeft}>
        <ThemedText
          type={isCurrentBracket ? 'smallBold' : 'small'}
          style={[styles.rateBadge, isCurrentBracket && { color: highlightColor }]}>
          {rateLabel}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={narrowMobile ? undefined : 1}>
          {rangeLabel}
        </ThemedText>
      </View>
      {isSimulating ? (
        <View style={styles.compareCols}>
          <View style={[styles.compareCol, narrowMobile && styles.compareColCompact]}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.numRight}>
              {formatWholeCurrency(currentAmount)}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={[styles.taxSub, styles.numRight]}>
              {formatWholeCurrency(currentTax)} tax
            </ThemedText>
          </View>
          <View style={[styles.compareCol, narrowMobile && styles.compareColCompact]}>
            <ThemedText
              type={changed || isCurrentBracket ? 'smallBold' : 'small'}
              style={[styles.numRight, changed && { color: changeColor }]}>
              {formatWholeCurrency(simAmount)}
            </ThemedText>
            <ThemedText
              type="small"
              themeColor="textSecondary"
              style={[styles.taxSub, styles.numRight, changed && { color: changeColor }]}>
              {formatWholeCurrency(simTax)} tax
            </ThemedText>
          </View>
        </View>
      ) : (
        <View style={[styles.sliceRight, narrowMobile && styles.sliceRightStacked]}>
          <ThemedText type={isCurrentBracket ? 'smallBold' : 'small'} style={styles.numRight}>
            {formatWholeCurrency(currentAmount)}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary" style={[styles.taxCol, narrowMobile && styles.taxColCompact]}>
            {formatWholeCurrency(currentTax)} tax
          </ThemedText>
        </View>
      )}
    </View>
  );
}

function BracketBand({
  slices,
  activeRate,
  axisMax,
  width,
  highlightBg,
  highlightFg,
}: {
  slices: BracketSlice[];
  activeRate: number;
  axisMax: number;
  width: number;
  highlightBg: string;
  highlightFg: string;
}) {
  const theme = useTheme();
  const xOf = (v: number) => Math.min(width, Math.max(0, (v / axisMax) * width));
  return (
    <View style={[styles.band, { width, borderColor: theme.border, backgroundColor: theme.background }]}>
      {slices.map((s) => {
        if (s.from >= axisMax) return null;
        const left = xOf(s.from);
        const right = xOf(s.upTo ?? axisMax);
        const cellW = right - left;
        if (cellW < 1) return null;
        const highlighted = Math.abs(s.rate - activeRate) < 1e-6;
        const label = pct(s.rate);
        const minLabelW = label.length > 3 ? 34 : 26;
        return (
          <View
            key={`${s.from}-${s.rate}`}
            style={[
              styles.bandCell,
              {
                left,
                width: cellW,
                borderRightColor: theme.border,
                backgroundColor: highlighted ? highlightBg : 'transparent',
              },
            ]}>
            {cellW >= minLabelW && (
              <ThemedText
                type={highlighted ? 'smallBold' : 'small'}
                style={[styles.bandText, { color: highlighted ? highlightFg : theme.textSecondary }]}
                numberOfLines={1}>
                {label}
              </ThemedText>
            )}
          </View>
        );
      })}
    </View>
  );
}

function BarLabel({
  left,
  width,
  text,
  light,
  color,
}: {
  left: number;
  width: number;
  text: string;
  light?: boolean;
  color?: string;
}) {
  return (
    <View style={[styles.barLabelBox, { left, width }]}>
      <ThemedText
        type="smallBold"
        numberOfLines={1}
        style={[styles.barLabelText, { color: light ? '#FFFFFF' : color }]}>
        {text}
      </ThemedText>
    </View>
  );
}

function AxisTicks({
  prioritizedEdges,
  axisMax,
  width,
}: {
  prioritizedEdges: number[];
  axisMax: number;
  width: number;
}) {
  const ticks = selectAxisTicks(prioritizedEdges, axisMax, width);
  const labelW = 58;
  return (
    <View style={[styles.axisRow, { width }]}>
      {ticks.map((v, idx) => {
        const pos = (v / axisMax) * width;
        const isFirst = idx === 0;
        const isLast = idx === ticks.length - 1 && pos >= width - 24;
        const left = isFirst ? 0 : isLast ? width - labelW : Math.min(Math.max(pos - labelW / 2, 0), width - labelW);
        return (
          <ThemedText
            key={v}
            type="small"
            themeColor="textSecondary"
            style={[
              styles.axisText,
              {
                left,
                width: labelW,
                textAlign: isFirst ? 'left' : isLast ? 'right' : 'center',
              },
            ]}
            numberOfLines={1}>
            {compact(v)}
          </ThemedText>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  simTray: { gap: Spacing.two, padding: Spacing.two + Spacing.one, borderRadius: Spacing.three, borderWidth: 1 },
  simHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  simGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  simGridCompact: { flexDirection: 'column' },
  simPanel: {
    gap: Spacing.one + 2,
    padding: Spacing.two + 2,
    borderRadius: Spacing.two + Spacing.one,
    borderWidth: 1,
  },
  simPanelWide: { flexGrow: 1, flexShrink: 1, flexBasis: 340 },
  simPanelTop: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  simPanelTitle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  panelDot: { width: 9, height: 9, borderRadius: 4.5 },
  simControlGroup: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.one + 2, maxWidth: '100%' },
  simControlGroupCompact: { gap: Spacing.one },
  stepBtn: {
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    borderRadius: Spacing.two,
    borderWidth: 1,
    minHeight: 30,
    justifyContent: 'center',
  },
  dollarInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.two,
    minHeight: 30,
  },
  dollarInput: {
    width: 64,
    paddingVertical: 3,
    paddingLeft: 1,
    fontSize: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  sliderWrap: { gap: 0 },
  sliderTouchArea: { height: 22, justifyContent: 'center', position: 'relative' },
  sliderTrack: { height: 6, borderRadius: 3, overflow: 'hidden', position: 'relative' },
  sliderFill: { height: '100%', borderRadius: 3 },
  sliderTick: { position: 'absolute', top: 0, bottom: 0, width: 2, opacity: 0.85 },
  sliderThumb: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2.5,
    top: 2,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  sliderLabels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -2 },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one + 2 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two + Spacing.one },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendSwatch: { width: 12, height: 12, borderRadius: 3 },
  headroomHeading: { marginBottom: Spacing.two },
  roomWrap: { gap: Spacing.two },
  roomGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  roomGridCompact: { flexDirection: 'column' },
  roomTile: {
    gap: 2,
    padding: Spacing.two + Spacing.one,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
  roomTileWide: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 190,
  },
  simResultBox: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.two + Spacing.one,
    borderWidth: 1,
  },
  simMetricsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  simMetric: { flexGrow: 1, flexBasis: 100, minWidth: 100, gap: 2 },
  whyList: { gap: 4, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  chartSection: { gap: Spacing.two, position: 'relative', zIndex: 1 },
  chartSectionElevated: { zIndex: 40 },
  sectionHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  headerTitleCol: { flexShrink: 1, minWidth: 0, gap: 2 },
  stateTitleWrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  inlinePill: { paddingHorizontal: Spacing.two, paddingVertical: 2, borderRadius: Spacing.four },
  inlinePillHover: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1 },
  pillText: { fontSize: 12, lineHeight: 16 },
  pillExplainer: {
    padding: Spacing.two + 2,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
  chartBox: { gap: Spacing.one, position: 'relative', zIndex: 1 },
  chartBoxElevated: { zIndex: 40 },
  bandLabel: { fontSize: 11, lineHeight: 15 },
  hoverLabelBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 4,
  },
  hoverLabelText: {
    borderBottomWidth: 1,
    borderStyle: 'dotted',
  },
  band: {
    height: BAND_HEIGHT,
    borderRadius: 6,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  bandCell: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  bandText: { fontSize: 11, lineHeight: 14, fontVariant: ['tabular-nums'] },
  bandWrap: { position: 'relative', height: BAND_HEIGHT },
  barWrap: { position: 'relative' },
  barContainer: {
    height: BAR_HEIGHT,
    borderRadius: 8,
    overflow: 'hidden',
    position: 'relative',
  },
  stateBarContainer: { height: BAR_HEIGHT - 2 },
  segHit: { position: 'absolute', top: 0, bottom: 0 },
  pinHit: {
    position: 'absolute',
    width: 14,
    zIndex: 18,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  pinHitBottom: {
    justifyContent: 'flex-end',
  },
  pinLine: { position: 'absolute', top: 0, bottom: 0 },
  pinDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderWidth: 1.5,
    marginTop: -2,
  },
  pinDotBottom: {
    marginTop: 0,
    marginBottom: -2,
  },
  hoverCard: {
    position: 'absolute',
    zIndex: 60,
    gap: 4,
    padding: Spacing.two + 2,
    borderRadius: Spacing.two + 2,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  hoverCardHead: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  hoverSwatch: { width: 10, height: 10, borderRadius: 2.5 },
  hoverTitle: { flex: 1, minWidth: 120 },
  hoverBadge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 8 },
  hoverBadgeText: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'] },
  hoverLine: { fontSize: 12, lineHeight: 17 },
  barLabelBox: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  barLabelText: { fontSize: 12, lineHeight: 15, fontVariant: ['tabular-nums'] },
  axisRow: { height: 18, position: 'relative' },
  axisText: { position: 'absolute', top: 0, fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'] },
  breakdownCols: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three, paddingTop: Spacing.one },
  breakdownBox: {
    borderWidth: 1,
    borderRadius: Spacing.two + Spacing.one,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    gap: Spacing.one,
  },
  breakdownCol: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 300,
  },
  tableHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingBottom: 2,
  },
  tableTitle: { flexShrink: 1 },
  compareCols: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexShrink: 0 },
  compareCol: { width: 92, alignItems: 'flex-end' },
  compareColCompact: { width: 74 },
  singleCol: { minWidth: 120, textAlign: 'right' },
  singleColCompact: { minWidth: 84 },
  sliceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingVertical: Spacing.one + 2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sliceLeft: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: Spacing.two, rowGap: 0, flexShrink: 1, minWidth: 0 },
  rateBadge: { minWidth: 38, fontVariant: ['tabular-nums'] },
  sliceRight: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexShrink: 0 },
  sliceRightStacked: { flexDirection: 'column', alignItems: 'flex-end', gap: 0 },
  taxCol: { minWidth: 68, textAlign: 'right', fontVariant: ['tabular-nums'] },
  taxColCompact: { minWidth: 0, fontSize: 12, lineHeight: 16 },
  taxSub: { fontSize: 11, lineHeight: 15 },
  numRight: { textAlign: 'right', fontVariant: ['tabular-nums'] },
  numLeft: { fontVariant: ['tabular-nums'] },
  toggleLink: { alignSelf: 'flex-start', paddingVertical: 2 },
  sectionDivider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: Spacing.three },
  statePromptRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  statePromptText: { flex: 1, minWidth: 200, gap: 2 },
  statusStrip: {
    gap: 2,
    padding: Spacing.three,
    borderRadius: Spacing.two + Spacing.one,
    borderWidth: 1,
  },
  stateFooterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
});
