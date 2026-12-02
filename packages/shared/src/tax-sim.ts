import type { TaxEstimate, TaxInputs } from './tax-calc';
import { stateName } from './tax-tables';

const wholeCurrency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const compactCurrency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
});

function money(n: number): string {
  const rounded = Math.round(n);
  if (Object.is(rounded, -0) || rounded === 0) return '$0';
  return `${rounded < 0 ? '−' : ''}${wholeCurrency.format(Math.abs(rounded))}`;
}

/** Compact dollar formatting for preset chips and chart axis ticks ($19K, $1.2M, $0). */
export function compact(n: number): string {
  const rounded = Math.round(n);
  if (rounded === 0) return '$0';
  return compactCurrency.format(rounded).replace(/\.0([KMB])$/, '$1');
}

/** Formats a decimal tax rate as a trimmed percentage (0.093 -> "9.3%"). */
export function pct(n: number): string {
  return `${(Math.round(n * 1000) / 10).toLocaleString('en-US')}%`;
}

/** Formats a signed whole-dollar delta (+$1,500, −$300, $0). */
export function signedDelta(n: number): string {
  const rounded = Math.round(n);
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${wholeCurrency.format(Math.abs(rounded))}`;
}

/** Joins non-zero short-term and long-term dollar amounts for display. */
export function formatStLtSplit(st: number, lt: number, style: 'short' | 'long' = 'short'): string {
  const stRounded = Math.round(st);
  const ltRounded = Math.round(lt);
  const sep = style === 'short' ? ' · ' : ', ';
  const stLabel = style === 'short' ? 'ST' : 'short-term';
  const ltLabel = style === 'short' ? 'LT' : 'long-term';
  return [
    stRounded > 0 ? `${money(stRounded)} ${stLabel}` : null,
    ltRounded > 0 ? `${money(ltRounded)} ${ltLabel}` : null,
  ]
    .filter(Boolean)
    .join(sep);
}

export type GainPreset = { label: string; amount: number };

function buildPresetList(
  lossCarryforward: number,
  otherExtra: number,
  addSpecific: (add: (label: string, amount: number) => void) => void,
): GainPreset[] {
  const list: GainPreset[] = [{ label: 'Current', amount: 0 }];
  const add = (label: string, amount: number) => {
    const rounded = Math.round(amount);
    if (rounded <= 0) return;
    if (list.some((p) => Math.abs(p.amount - rounded) <= 500)) return;
    list.push({ label, amount: rounded });
  };

  const remainingCarry = Math.max(0, lossCarryforward - otherExtra);
  if (remainingCarry > 500) {
    add(
      otherExtra > 0 ? `Absorb remaining · ${compact(remainingCarry)}` : `Absorb carryforward · ${compact(remainingCarry)}`,
      remainingCarry,
    );
  }

  addSpecific(add);

  for (const amt of [10_000, 25_000, 50_000, 100_000]) {
    if (list.length >= 4) break;
    if (list.every((p) => Math.abs(p.amount - amt) >= 5_000)) {
      list.push({ label: `+${compact(amt)}`, amount: amt });
    }
  }
  return list.sort((a, b) => a.amount - b.amount).slice(0, 4);
}

/** Builds up to 4 long-term gain preset buttons, deducting simulated ST gains from the shared carryforward buffer. */
export function computeLtPresets({
  lossCarryforward,
  otherExtraST,
  zeroRoom,
  niitRoom,
  stateCode,
  stateRate,
  stateRoom,
}: {
  lossCarryforward: number;
  otherExtraST: number;
  zeroRoom: number;
  niitRoom: number;
  stateCode: string | null;
  stateRate: number;
  stateRoom: number | null;
}): GainPreset[] {
  return buildPresetList(lossCarryforward, otherExtraST, (add) => {
    if (zeroRoom > 500) add(`Fill 0% Fed · ${compact(zeroRoom)}`, zeroRoom);
    if (stateCode && stateRoom !== null && stateRoom > 500 && stateRoom < 250_000) {
      add(`Fill ${stateCode} ${pct(stateRate)} · ${compact(stateRoom)}`, stateRoom);
    }
    if (niitRoom > 500 && niitRoom < 400_000) add(`Before 3.8% NIIT · ${compact(niitRoom)}`, niitRoom);
  });
}

/** Builds up to 4 short-term gain preset buttons, deducting simulated LT gains from the shared carryforward buffer. */
export function computeStPresets({
  lossCarryforward,
  otherExtraLT,
  ordRoom,
  ordRate,
  prefIncome,
  zeroRoom,
  stateCode,
  stateRate,
  stateRoom,
}: {
  lossCarryforward: number;
  otherExtraLT: number;
  ordRoom: number | null;
  ordRate: number;
  prefIncome: number;
  zeroRoom: number;
  stateCode: string | null;
  stateRate: number;
  stateRoom: number | null;
}): GainPreset[] {
  return buildPresetList(lossCarryforward, otherExtraLT, (add) => {
    if (stateCode && stateRoom !== null && stateRoom > 500 && stateRoom < 250_000) {
      add(`Fill ${stateCode} ${pct(stateRate)} · ${compact(stateRoom)}`, stateRoom);
    }
    if (prefIncome > 0 && zeroRoom > 500) add(`Before LTCG 15% · ${compact(zeroRoom)}`, zeroRoom);
    if (ordRoom !== null && ordRoom > 500 && ordRoom < 300_000) add(`Fill Fed ${pct(ordRate)} · ${compact(ordRoom)}`, ordRoom);
  });
}

function ltcgSlices(ord: number, pref: number, zeroUpTo: number, fifteenUpTo: number) {
  const at0 = Math.min(pref, Math.max(0, zeroUpTo - ord));
  const at15 = Math.min(pref - at0, Math.max(0, fifteenUpTo - Math.max(ord, zeroUpTo)));
  const at20 = Math.max(0, pref - at0 - at15);
  return { at0, at15, at20, tax: 0.15 * at15 + 0.2 * at20 };
}

function appendLossBullets({
  bullets,
  extraLT,
  extraST,
  baseEst,
  simEst,
  calcInputs,
}: {
  bullets: string[];
  extraLT: number;
  extraST: number;
  baseEst: TaxEstimate;
  simEst: TaxEstimate;
  calcInputs: TaxInputs;
}) {
  const baseNetLoss = baseEst.income.capitalLossDeduction + baseEst.income.capitalLossCarryforward;
  const simNetLoss = simEst.income.capitalLossDeduction + simEst.income.capitalLossCarryforward;
  const totalLossesAbsorbed = Math.max(0, Math.round(baseNetLoss - simNetLoss));

  const stLossUsed = Math.max(
    0,
    Math.round(Math.max(0, -baseEst.income.shortTermGains) - Math.max(0, -simEst.income.shortTermGains)),
  );
  const ltLossUsed = Math.max(
    0,
    Math.round(Math.max(0, -baseEst.income.longTermGains) - Math.max(0, -simEst.income.longTermGains)),
  );
  const netNewST = Math.max(
    0,
    Math.round(Math.max(0, simEst.income.shortTermGains) - Math.max(0, baseEst.income.shortTermGains)),
  );
  const netNewLT = Math.max(
    0,
    Math.round(Math.max(0, simEst.income.longTermGains) - Math.max(0, baseEst.income.longTermGains)),
  );
  const lostDeduction = Math.max(0, Math.round(baseEst.income.capitalLossDeduction - simEst.income.capitalLossDeduction));

  const hasPriorCarry = (calcInputs.shortTermLossCarryforward ?? 0) > 0 || (calcInputs.longTermLossCarryforward ?? 0) > 0;
  const hasCurrentLoss = calcInputs.shortTermGains < 0 || calcInputs.longTermGains < 0;
  const lossNoun =
    hasPriorCarry && hasCurrentLoss
      ? 'capital losses & carryforwards'
      : hasPriorCarry
        ? 'prior-year loss carryforwards'
        : 'existing capital losses';

  if (totalLossesAbsorbed > 1) {
    const usedParts = formatStLtSplit(stLossUsed, ltLossUsed, 'short');
    const suffix =
      netNewST > 0 && netNewLT > 0
        ? `, leaving ${money(netNewST)} net ST gain and ${money(netNewLT)} net LT gain.`
        : netNewST > 0
          ? `, leaving ${money(netNewST)} net ST gain.`
          : netNewLT > 0
            ? `, leaving ${money(netNewLT)} net LT gain.`
            : lostDeduction === 0 && simEst.income.capitalLossDeduction > 0
              ? `, leaving $0 net taxable capital gains (your ${money(simEst.income.capitalLossDeduction)} ordinary-income deduction stays intact).`
              : ', leaving $0 net taxable capital gains.';
    bullets.push(`Offset by ${money(totalLossesAbsorbed)} of ${lossNoun}${usedParts ? ` (${usedParts})` : ''}${suffix}`);
  } else if (extraST > 0 && extraLT === 0 && netNewLT > 1 && netNewST < extraST - 1) {
    bullets.push(
      `Existing short-term losses absorb ${money(netNewLT)} of your added short-term gains first, freeing ${money(netNewLT)} of your long-term gains to be taxed at lower LTCG rates instead of ordinary rates.`,
    );
  } else if (extraLT > 0 && extraST === 0 && netNewST > 1 && netNewLT < extraLT - 1) {
    bullets.push(
      `Existing long-term losses absorb ${money(netNewST)} of your added long-term gains first, stopping them from offsetting ${money(netNewST)} of your short-term gains (which are now taxed at ordinary rates).`,
    );
  }

  if (lostDeduction > 1) {
    if (simEst.income.capitalLossDeduction > 0.5) {
      bullets.push(
        `Reduces your ordinary-income capital loss deduction by ${money(lostDeduction)} (from ${money(baseEst.income.capitalLossDeduction)} to ${money(simEst.income.capitalLossDeduction)}).`,
      );
    } else {
      bullets.push(
        `Also removes your ${money(lostDeduction)} ordinary-income capital loss deduction (because you no longer have a net capital loss).`,
      );
    }
  }

  if (simEst.income.capitalLossCarryforward > 0.5) {
    const remParts = formatStLtSplit(
      simEst.income.shortTermLossCarryforwardOut,
      simEst.income.longTermLossCarryforwardOut,
      'short',
    );
    bullets.push(
      `${money(simEst.income.capitalLossCarryforward)} of capital loss still carries forward to ${calcInputs.year + 1}${remParts ? ` (${remParts})` : ''}.`,
    );
  }

  return { netNewST, netNewLT, lostDeduction };
}

function appendFederalTaxBullets({
  bullets,
  baseEst,
  simEst,
  netNewST,
  lostDeduction,
}: {
  bullets: string[];
  baseEst: TaxEstimate;
  simEst: TaxEstimate;
  netNewST: number;
  lostDeduction: number;
}) {
  const baseFed = baseEst.federal;
  const simFed = simEst.federal;

  const ordParts = simFed.brackets
    .map((slice, i) => {
      const delta = slice.taxed - (baseFed.brackets[i]?.taxed ?? 0);
      if (delta <= 0.5) return null;
      return `${money(delta)} in ${pct(slice.rate)} (+${money(delta * slice.rate)})`;
    })
    .filter(Boolean);
  if (ordParts.length > 0) {
    const ordLabel =
      netNewST > 1 && lostDeduction > 1
        ? `Ordinary income rates (${money(netNewST)} net ST gain + ${money(lostDeduction)} lost loss deduction)`
        : lostDeduction > 1 && netNewST <= 1
          ? 'Lost capital-loss deduction (ordinary rates)'
          : 'Short-term gains (ordinary rates)';
    bullets.push(`${ordLabel}: ${ordParts.join(' · ')}.`);
  }

  const zeroUpTo = baseFed.capitalGainsBrackets[0]?.upTo ?? 0;
  const fifteenUpTo = baseFed.capitalGainsBrackets[1]?.upTo ?? 0;
  const baseLtcg = ltcgSlices(baseFed.ordinaryIncome, baseFed.preferentialIncome, zeroUpTo, fifteenUpTo);
  const existingPref = Math.min(baseFed.preferentialIncome, simFed.preferentialIncome);
  const shiftedExistingLtcg = ltcgSlices(simFed.ordinaryIncome, existingPref, zeroUpTo, fifteenUpTo);
  const finalLtcg = ltcgSlices(simFed.ordinaryIncome, simFed.preferentialIncome, zeroUpTo, fifteenUpTo);

  const stackingBump = shiftedExistingLtcg.tax - baseLtcg.tax;
  if (stackingBump > 0.5) {
    const shifted = Math.max(
      Math.max(0, baseLtcg.at0 - shiftedExistingLtcg.at0),
      Math.max(0, shiftedExistingLtcg.at20 - baseLtcg.at20),
    );
    const cause = netNewST > 1 ? 'higher ordinary income (ST gains)' : 'higher ordinary income';
    bullets.push(
      `Stacking effect: ${cause} pushes ${money(shifted)} of existing long-term gains/qualified dividends into a higher LTCG tier (+${money(stackingBump)} federal tax).`,
    );
  }

  const cgParts = (
    [
      [0, finalLtcg.at0 - shiftedExistingLtcg.at0],
      [0.15, finalLtcg.at15 - shiftedExistingLtcg.at15],
      [0.2, finalLtcg.at20 - shiftedExistingLtcg.at20],
    ] as const
  )
    .filter(([, delta]) => delta > 0.5)
    .map(([rate, delta]) => `${money(delta)} at ${pct(rate)} (+${money(delta * rate)})`);
  if (cgParts.length > 0) {
    bullets.push(`Long-term gains (LTCG tiers): ${cgParts.join(' · ')}.`);
  }

  const niitDelta = simFed.netInvestmentIncomeTax - baseFed.netInvestmentIncomeTax;
  if (niitDelta > 0.5) {
    const niitBase = Math.round(niitDelta / 0.038);
    bullets.push(
      `3.8% Net Investment Income Tax (NIIT): adds ${money(niitDelta)} (3.8% on ${money(niitBase)} above ${money(simFed.niitThreshold)} MAGI).`,
    );
  }

  const ctcDelta = simFed.childTaxCredit - baseFed.childTaxCredit;
  if (ctcDelta > 0.5) {
    bullets.push(`Unused Child Tax Credit absorbs ${money(ctcDelta)} of the added federal tax.`);
  } else if (ctcDelta < -0.5) {
    bullets.push(`Reduces Child Tax Credit by ${money(-ctcDelta)} due to the MAGI phase-out.`);
  }

  if (simFed.deduction > baseFed.deduction + 1) {
    const ordSavings = baseFed.ordinaryTax - simFed.ordinaryTax;
    const savingsNote = ordSavings > 0.5 ? ` (saves ${money(ordSavings)} federal ordinary tax)` : '';
    bullets.push(
      `Higher state tax increases your federal itemized deduction by ${money(simFed.deduction - baseFed.deduction)}${savingsNote}.`,
    );
  }
}

function appendStateTaxBullets(bullets: string[], baseEst: TaxEstimate, simEst: TaxEstimate) {
  const baseState = baseEst.state;
  const simState = simEst.state;
  if (!baseState || !simState) return;

  const stateDelta = simState.total - baseState.total;
  if (simState.method === 'none') {
    bullets.push(
      `${simState.state}: $0 state tax (${stateName(simState.state) ?? simState.state} has no state income tax${simState.state === 'WA' ? '; note WA taxes LTCG over $290K' : ''}).`,
    );
    return;
  }

  if (simState.method === 'flat' || simState.brackets.length <= 1) {
    if (Math.abs(stateDelta) < 0.5) {
      bullets.push(`${simState.state}: $0 added state tax (offset by current-year losses).`);
    } else if (simState.capitalLossAddedBack > baseState.capitalLossAddedBack + 0.5) {
      bullets.push(
        `${simState.state}: flat ${pct(simState.bracketRate)} on current-year gains (${signedDelta(stateDelta)} — ${simState.state} does not allow federal carryforwards or ordinary-income loss offsets).`,
      );
    } else {
      bullets.push(`${simState.state}: flat ${pct(simState.bracketRate)} on gains (${signedDelta(stateDelta)}).`);
    }
    return;
  }

  const stateParts = simState.brackets
    .map((slice, i) => {
      const delta = slice.taxed - (baseState.brackets[i]?.taxed ?? 0);
      if (delta <= 0.5) return null;
      return `${money(delta)} in ${pct(slice.rate)} (+${money(delta * slice.rate)})`;
    })
    .filter(Boolean);
  const extras: string[] = [];
  if (simState.credits < baseState.credits - 0.5) {
    extras.push(`reduces state credit by ${money(baseState.credits - simState.credits)}`);
  }
  if (simState.surcharge && simState.taxableIncome > simState.surcharge.from && baseState.taxableIncome <= simState.surcharge.from) {
    extras.push(`crosses ${pct(simState.surcharge.rate)} surtax at ${money(simState.surcharge.from)}`);
  }
  if (stateParts.length > 0) {
    bullets.push(
      `${simState.state} brackets (all gains taxed as ordinary): ${stateParts.join(' · ')}${extras.length ? ` (${extras.join(', ')})` : ''}.`,
    );
  } else if (Math.abs(stateDelta) >= 0.5) {
    bullets.push(`${simState.state}: ${signedDelta(stateDelta)} state tax.`);
  }
}

/** Builds plain-English breakdown bullets explaining every federal and state tax impact from simulated extra gains. */
export function buildTaxSimulationBullets({
  extraLT,
  extraST,
  baseEst,
  simEst,
  calcInputs,
}: {
  extraLT: number;
  extraST: number;
  baseEst: TaxEstimate;
  simEst: TaxEstimate;
  calcInputs: TaxInputs;
}): string[] {
  const bullets: string[] = [];
  const { netNewST, lostDeduction } = appendLossBullets({ bullets, extraLT, extraST, baseEst, simEst, calcInputs });
  appendFederalTaxBullets({ bullets, baseEst, simEst, netNewST, lostDeduction });
  appendStateTaxBullets(bullets, baseEst, simEst);
  return bullets;
}
