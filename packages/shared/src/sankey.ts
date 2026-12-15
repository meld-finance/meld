import type { BudgetStatus, CashflowPeriod } from './overview';

export type SankeyColumn = 0 | 1 | 2;

export type SankeyNodeKind =
  | 'income'
  | 'income_other'
  | 'deficit'
  | 'bucket_budgeted'
  | 'bucket_unbudgeted'
  | 'savings'
  | 'category'
  | 'category_other';

export type SankeyBudgetState = 'ok' | 'near' | 'over';

export type SankeyBreakdownItem = {
  key: string;
  label: string;
  amount: number;
  category?: string;
  subcategory?: string | null;
  count?: number;
  budgetTarget?: number | null;
  budgetState?: SankeyBudgetState | null;
};

export type SankeyNodeData = {
  id: string;
  column: SankeyColumn;
  kind: SankeyNodeKind;
  group?: 'budgeted' | 'unbudgeted';
  category?: string;
  subcategory?: string | null;
  amount: number;
  share: number;
  incomeShare: number | null;
  budgetTarget: number | null;
  monthlyTarget: number | null;
  budgetState: SankeyBudgetState | null;
  count?: number;
  previous?: number;
  breakdown: SankeyBreakdownItem[];
  foldedCount?: number;
};

export type SankeyLinkData = {
  id: string;
  source: string;
  target: string;
  amount: number;
  share: number;
};

export type BudgetSankeyGraph = {
  nodes: SankeyNodeData[];
  links: SankeyLinkData[];
  totalFlow: number;
  incomeTotal: number;
  spendingTotal: number;
  budgetedTotal: number;
  unbudgetedTotal: number;
  netSavings: number;
  deficit: number;
  totalBudgetTarget: number;
  totalMonthlyTarget: number;
  hasBudgets: boolean;
  budgetMonths: number;
  overBudgetCount: number;
};

export type SankeyActiveTarget = { type: 'node'; id: string } | { type: 'link'; id: string } | null;

export type SankeyLayoutNode = SankeyNodeData & {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  centerY: number;
};

export type SankeyLayoutLink = SankeyLinkData & {
  x0: number;
  x1: number;
  sy0: number;
  sy1: number;
  ty0: number;
  ty1: number;
  path: string;
};

export type SankeyLayout = {
  width: number;
  height: number;
  compact: boolean;
  hasCol2: boolean;
  leftGutter: number;
  rightGutter: number;
  nodeWidth: number;
  colX: [number, number, number];
  nodes: SankeyLayoutNode[];
  links: SankeyLayoutLink[];
};

export type BuildBudgetSankeyInput = {
  period: Pick<CashflowPeriod, 'income' | 'spending' | 'categories' | 'incomeCategories'>;
  budgets: readonly Pick<BudgetStatus, 'category' | 'monthlyTarget' | 'spent'>[];
  budgetMonths?: number;
  maxIncomeNodes?: number;
  maxBudgetedCategories?: number;
  maxUnbudgetedCategories?: number;
};

export type LayoutBudgetSankeyOptions = {
  width: number;
  compact?: boolean;
  nodeWidth?: number;
  barScaleHeight?: number;
  minBarHeight?: number;
  baseGap?: number;
  groupGap?: number;
  minLabelPitch?: number;
  minBucketPitch?: number;
  padTop?: number;
  padBottom?: number;
};

const WARN_AT = 0.85;
const round2 = (n: number) => Math.round(n * 100) / 100;
const round6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000;
const fmt1 = (n: number) => n.toFixed(1);

/** Matches BudgetMeter severity thresholds (`WARN_AT = 0.85`). */
export function sankeyBudgetState(spent: number, target: number | null): SankeyBudgetState | null {
  if (target === null || target <= 0) return null;
  if (spent > target) return 'over';
  return spent >= target * WARN_AT ? 'near' : 'ok';
}

function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Number of months covered by `[from, to]` for scaling monthly budget targets onto YTD or annual views. */
export function budgetPeriodMonths(from: string, to: string, mode?: 'month' | 'lastYear' | 'ytd'): number {
  if (mode === 'month') return 1;
  if (mode === 'lastYear') return 12;
  const [fromY, fromM, fromD] = from.split('-').map(Number) as [number, number, number];
  const [toY, toM, toD] = to.split('-').map(Number) as [number, number, number];
  if (!Number.isFinite(fromY) || !Number.isFinite(toY)) return 1;
  if (fromY === toY && fromM === toM) return 1;
  const months =
    (toY - fromY) * 12 +
    (toM - fromM) -
    (fromD - 1) / daysInUtcMonth(fromY, fromM) +
    toD / daysInUtcMonth(toY, toM);
  return Math.max(1, months);
}

/** Never folds a single trailing item into "Other": keeps `cap - 1` when `items.length > cap`. */
function splitWithTail<T>(items: readonly T[], cap: number): { head: T[]; tail: T[] } {
  const effectiveCap = Math.max(2, cap);
  if (items.length <= effectiveCap) {
    return { head: [...items], tail: [] };
  }
  const keep = effectiveCap - 1;
  return { head: items.slice(0, keep), tail: items.slice(keep) };
}

/** Builds a flow-conserving 3-column Sankey graph: Income -> Budgeted / Unbudgeted / Net savings -> Categories. */
export function buildBudgetSankey({
  period,
  budgets,
  budgetMonths = 1,
  maxIncomeNodes = 5,
  maxBudgetedCategories = 6,
  maxUnbudgetedCategories = 5,
}: BuildBudgetSankeyInput): BudgetSankeyGraph {
  const effectiveMonths = Math.max(1, budgetMonths);

  const positiveIncome = period.incomeCategories
    .filter((ic) => ic.amount > 0)
    .slice()
    .sort((a, b) => b.amount - a.amount);

  if (positiveIncome.length === 0 && period.income > 0) {
    positiveIncome.push({
      subcategory: null,
      amount: round2(period.income),
      previous: 0,
      count: 0,
      sources: [],
    });
  }

  const incomeTotal = round2(positiveIncome.reduce((s, ic) => s + ic.amount, 0));

  const budgetByCategory = new Map<string, Pick<BudgetStatus, 'category' | 'monthlyTarget' | 'spent'>>();
  for (const b of budgets) {
    if (b.monthlyTarget > 0) budgetByCategory.set(b.category, b);
  }
  const hasBudgets = budgetByCategory.size > 0;

  const positiveCategories = period.categories
    .filter((c) => c.amount > 0)
    .slice()
    .sort((a, b) => b.amount - a.amount);

  const spendByCategory = new Map(positiveCategories.map((c) => [c.category, c.amount]));
  const budgetedCats = positiveCategories.filter((c) => budgetByCategory.has(c.category));
  const unbudgetedCats = positiveCategories.filter((c) => !budgetByCategory.has(c.category));

  const budgetedTotal = round2(budgetedCats.reduce((s, c) => s + c.amount, 0));
  const unbudgetedTotal = round2(unbudgetedCats.reduce((s, c) => s + c.amount, 0));
  const spendingTotal = round2(budgetedTotal + unbudgetedTotal);

  const totalMonthlyTarget = round2([...budgetByCategory.values()].reduce((s, b) => s + b.monthlyTarget, 0));
  const totalBudgetTarget = round2(totalMonthlyTarget * effectiveMonths);

  let overBudgetCount = 0;
  for (const b of budgetByCategory.values()) {
    const spent = spendByCategory.get(b.category) ?? 0;
    const target = round2(b.monthlyTarget * effectiveMonths);
    if (sankeyBudgetState(spent, target) === 'over') overBudgetCount += 1;
  }

  const netSavings = round2(Math.max(0, incomeTotal - spendingTotal));
  const deficit = round2(Math.max(0, spendingTotal - incomeTotal));
  const totalFlow = round2(Math.max(incomeTotal, spendingTotal));

  if (totalFlow <= 0) {
    return {
      nodes: [],
      links: [],
      totalFlow: 0,
      incomeTotal,
      spendingTotal,
      budgetedTotal,
      unbudgetedTotal,
      netSavings,
      deficit,
      totalBudgetTarget,
      totalMonthlyTarget,
      hasBudgets,
      budgetMonths: effectiveMonths,
      overBudgetCount,
    };
  }

  const shareOfFlow = (amount: number) => amount / totalFlow;
  const shareOfIncome = (amount: number) => (incomeTotal > 0 ? amount / incomeTotal : null);

  // Column 0: inflows (income subcategories + optional Other + optional From savings deficit)
  const nodes: SankeyNodeData[] = [];
  const { head: incomeHead, tail: incomeTail } = splitWithTail(positiveIncome, maxIncomeNodes);
  for (const ic of incomeHead) {
    const subKey = ic.subcategory ?? '__none';
    const sources = ic.sources
      .filter((s) => s.amount > 0)
      .slice()
      .sort((a, b) => b.amount - a.amount);
    nodes.push({
      id: `income:${subKey}`,
      column: 0,
      kind: 'income',
      category: 'INCOME',
      subcategory: ic.subcategory,
      amount: round2(ic.amount),
      share: shareOfFlow(ic.amount),
      incomeShare: shareOfIncome(ic.amount),
      budgetTarget: null,
      monthlyTarget: null,
      budgetState: null,
      count: ic.count,
      previous: ic.previous,
      breakdown: sources.map((s) => ({
        key: s.source,
        label: s.source,
        amount: round2(s.amount),
        count: s.count,
      })),
    });
  }

  if (incomeTail.length > 0) {
    const tailAmount = round2(incomeTail.reduce((s, ic) => s + ic.amount, 0));
    const tailCount = incomeTail.reduce((s, ic) => s + ic.count, 0);
    const tailPrev = round2(incomeTail.reduce((s, ic) => s + ic.previous, 0));
    nodes.push({
      id: 'income:other',
      column: 0,
      kind: 'income_other',
      category: 'INCOME',
      amount: tailAmount,
      share: shareOfFlow(tailAmount),
      incomeShare: shareOfIncome(tailAmount),
      budgetTarget: null,
      monthlyTarget: null,
      budgetState: null,
      count: tailCount,
      previous: tailPrev,
      foldedCount: incomeTail.length,
      breakdown: incomeTail.map((ic) => ({
        key: ic.subcategory ?? '__none',
        label: ic.subcategory ?? 'INCOME',
        amount: round2(ic.amount),
        category: 'INCOME',
        subcategory: ic.subcategory,
        count: ic.count,
      })),
    });
  }

  if (deficit > 0) {
    nodes.push({
      id: 'inflow:deficit',
      column: 0,
      kind: 'deficit',
      amount: deficit,
      share: shareOfFlow(deficit),
      incomeShare: null,
      budgetTarget: null,
      monthlyTarget: null,
      budgetState: null,
      breakdown: [],
    });
  }

  // Column 1: allocation buckets (Budgeted, Unbudgeted, Net savings)
  const col1Nodes: SankeyNodeData[] = [];
  if (budgetedTotal > 0) {
    col1Nodes.push({
      id: 'bucket:budgeted',
      column: 1,
      kind: 'bucket_budgeted',
      amount: budgetedTotal,
      share: shareOfFlow(budgetedTotal),
      incomeShare: shareOfIncome(budgetedTotal),
      budgetTarget: totalBudgetTarget,
      monthlyTarget: totalMonthlyTarget,
      budgetState: sankeyBudgetState(budgetedTotal, totalBudgetTarget),
      breakdown: budgetedCats.map((c) => {
        const monthlyTarget = budgetByCategory.get(c.category)!.monthlyTarget;
        const target = round2(monthlyTarget * effectiveMonths);
        return {
          key: c.category,
          label: c.category,
          amount: round2(c.amount),
          category: c.category,
          count: c.count,
          budgetTarget: target,
          budgetState: sankeyBudgetState(c.amount, target),
        };
      }),
    });
  }

  if (unbudgetedTotal > 0) {
    col1Nodes.push({
      id: 'bucket:unbudgeted',
      column: 1,
      kind: 'bucket_unbudgeted',
      amount: unbudgetedTotal,
      share: shareOfFlow(unbudgetedTotal),
      incomeShare: shareOfIncome(unbudgetedTotal),
      budgetTarget: null,
      monthlyTarget: null,
      budgetState: null,
      breakdown: unbudgetedCats.map((c) => ({
        key: c.category,
        label: c.category,
        amount: round2(c.amount),
        category: c.category,
        count: c.count,
      })),
    });
  }

  if (netSavings > 0) {
    col1Nodes.push({
      id: 'bucket:savings',
      column: 1,
      kind: 'savings',
      amount: netSavings,
      share: shareOfFlow(netSavings),
      incomeShare: shareOfIncome(netSavings),
      budgetTarget: null,
      monthlyTarget: null,
      budgetState: null,
      breakdown: [],
    });
  }
  nodes.push(...col1Nodes);

  // Column 2: budgeted categories (top), then unbudgeted categories (bottom)
  const col2Nodes: SankeyNodeData[] = [];
  const makeCategoryNode = (
    c: (typeof positiveCategories)[number],
    group: 'budgeted' | 'unbudgeted',
  ): SankeyNodeData => {
    const monthlyTarget = group === 'budgeted' ? budgetByCategory.get(c.category)!.monthlyTarget : null;
    const budgetTarget = monthlyTarget !== null ? round2(monthlyTarget * effectiveMonths) : null;
    const subs = c.subcategories
      .filter((s) => s.amount > 0)
      .slice()
      .sort((a, b) => b.amount - a.amount);
    return {
      id: `cat:${c.category}`,
      column: 2,
      kind: 'category',
      group,
      category: c.category,
      amount: round2(c.amount),
      share: shareOfFlow(c.amount),
      incomeShare: shareOfIncome(c.amount),
      budgetTarget,
      monthlyTarget,
      budgetState: sankeyBudgetState(c.amount, budgetTarget),
      count: c.count,
      previous: c.previous,
      breakdown: subs.map((s) => ({
        key: s.subcategory ?? '__none',
        label: s.subcategory ?? '__none',
        amount: round2(s.amount),
        category: c.category,
        subcategory: s.subcategory,
        count: s.count,
      })),
    };
  };

  const { head: budHead, tail: budTail } = splitWithTail(budgetedCats, maxBudgetedCategories);
  for (const c of budHead) col2Nodes.push(makeCategoryNode(c, 'budgeted'));
  if (budTail.length > 0) {
    const tailAmount = round2(budTail.reduce((s, c) => s + c.amount, 0));
    const tailMonthly = round2(
      budTail.reduce((s, c) => s + budgetByCategory.get(c.category)!.monthlyTarget, 0),
    );
    const tailTarget = round2(tailMonthly * effectiveMonths);
    const tailCount = budTail.reduce((s, c) => s + c.count, 0);
    const tailPrev = round2(budTail.reduce((s, c) => s + c.previous, 0));
    col2Nodes.push({
      id: 'cat:other_budgeted',
      column: 2,
      kind: 'category_other',
      group: 'budgeted',
      amount: tailAmount,
      share: shareOfFlow(tailAmount),
      incomeShare: shareOfIncome(tailAmount),
      budgetTarget: tailTarget,
      monthlyTarget: tailMonthly,
      budgetState: sankeyBudgetState(tailAmount, tailTarget),
      count: tailCount,
      previous: tailPrev,
      foldedCount: budTail.length,
      breakdown: budTail.map((c) => {
        const mTarget = budgetByCategory.get(c.category)!.monthlyTarget;
        const target = round2(mTarget * effectiveMonths);
        return {
          key: c.category,
          label: c.category,
          amount: round2(c.amount),
          category: c.category,
          count: c.count,
          budgetTarget: target,
          budgetState: sankeyBudgetState(c.amount, target),
        };
      }),
    });
  }

  const { head: unbudHead, tail: unbudTail } = splitWithTail(unbudgetedCats, maxUnbudgetedCategories);
  for (const c of unbudHead) col2Nodes.push(makeCategoryNode(c, 'unbudgeted'));
  if (unbudTail.length > 0) {
    const tailAmount = round2(unbudTail.reduce((s, c) => s + c.amount, 0));
    const tailCount = unbudTail.reduce((s, c) => s + c.count, 0);
    const tailPrev = round2(unbudTail.reduce((s, c) => s + c.previous, 0));
    col2Nodes.push({
      id: 'cat:other_unbudgeted',
      column: 2,
      kind: 'category_other',
      group: 'unbudgeted',
      amount: tailAmount,
      share: shareOfFlow(tailAmount),
      incomeShare: shareOfIncome(tailAmount),
      budgetTarget: null,
      monthlyTarget: null,
      budgetState: null,
      count: tailCount,
      previous: tailPrev,
      foldedCount: unbudTail.length,
      breakdown: unbudTail.map((c) => ({
        key: c.category,
        label: c.category,
        amount: round2(c.amount),
        category: c.category,
        count: c.count,
      })),
    });
  }
  nodes.push(...col2Nodes);

  // Links: Col 0 -> Col 1 (proportional distribution), Col 1 -> Col 2 (exact bucket membership)
  const links: SankeyLinkData[] = [];
  const col0Nodes = nodes.filter((n) => n.column === 0);

  for (const src of col0Nodes) {
    for (const dst of col1Nodes) {
      const amount = round6(src.amount * (dst.amount / totalFlow));
      if (amount <= 0) continue;
      links.push({
        id: `${src.id}->${dst.id}`,
        source: src.id,
        target: dst.id,
        amount,
        share: amount / totalFlow,
      });
    }
  }

  for (const cat of col2Nodes) {
    const source = cat.group === 'budgeted' ? 'bucket:budgeted' : 'bucket:unbudgeted';
    links.push({
      id: `${source}->${cat.id}`,
      source,
      target: cat.id,
      amount: cat.amount,
      share: cat.amount / totalFlow,
    });
  }

  return {
    nodes,
    links,
    totalFlow,
    incomeTotal,
    spendingTotal,
    budgetedTotal,
    unbudgetedTotal,
    netSavings,
    deficit,
    totalBudgetTarget,
    totalMonthlyTarget,
    hasBudgets,
    budgetMonths: effectiveMonths,
    overBudgetCount,
  };
}

/** Cubic horizontal Bezier ribbon path from `(x0, sy0..sy1)` to `(x1, ty0..ty1)`. */
export function sankeyRibbonPath(
  x0: number,
  sy0: number,
  sy1: number,
  x1: number,
  ty0: number,
  ty1: number,
): string {
  const cx = (x0 + x1) / 2;
  return [
    `M ${fmt1(x0)} ${fmt1(sy0)}`,
    `C ${fmt1(cx)} ${fmt1(sy0)}, ${fmt1(cx)} ${fmt1(ty0)}, ${fmt1(x1)} ${fmt1(ty0)}`,
    `L ${fmt1(x1)} ${fmt1(ty1)}`,
    `C ${fmt1(cx)} ${fmt1(ty1)}, ${fmt1(cx)} ${fmt1(sy1)}, ${fmt1(x0)} ${fmt1(sy1)}`,
    'Z',
  ].join(' ');
}

function packLinkIntervals<T extends { id: string; amount: number }>(
  items: readonly T[],
  y0: number,
  y1: number,
  minThickness = 1.5,
): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  if (items.length === 0) return out;
  const totalH = Math.max(0, y1 - y0);
  if (items.length === 1) {
    out.set(items[0]!.id, [y0, y1]);
    return out;
  }
  const totalAmt = items.reduce((s, l) => s + l.amount, 0) || 1;
  const effectiveMin = Math.min(totalH, minThickness);
  let cursor = y0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const rawSpan = i === items.length - 1 ? y1 - cursor : (item.amount / totalAmt) * totalH;
    const rawStart = cursor;
    const rawEnd = cursor + rawSpan;
    cursor = rawEnd;
    if (rawSpan >= effectiveMin) {
      out.set(item.id, [rawStart, rawEnd]);
      continue;
    }
    const mid = (rawStart + rawEnd) / 2;
    let start = mid - effectiveMin / 2;
    let end = mid + effectiveMin / 2;
    if (start < y0) {
      start = y0;
      end = y0 + effectiveMin;
    }
    if (end > y1) {
      end = y1;
      start = y1 - effectiveMin;
    }
    out.set(item.id, [start, end]);
  }
  return out;
}

/** Computes responsive node rectangles and non-overlapping Bezier ribbon paths. */
export function layoutBudgetSankey(graph: BudgetSankeyGraph, opts: LayoutBudgetSankeyOptions): SankeyLayout {
  const width = Math.max(0, opts.width);
  const compact = opts.compact ?? width < 640;
  const nodeWidth = opts.nodeWidth ?? 10;
  const hasCol2 = graph.nodes.some((n) => n.column === 2);

  if (graph.nodes.length === 0 || graph.totalFlow <= 0 || width <= 0) {
    return {
      width,
      height: 0,
      compact,
      hasCol2,
      leftGutter: 0,
      rightGutter: 0,
      nodeWidth,
      colX: [0, 0, 0],
      nodes: [],
      links: [],
    };
  }

  const barScaleHeight = opts.barScaleHeight ?? (compact ? 190 : 280);
  const minBarHeight = opts.minBarHeight ?? 4;
  const baseGap = opts.baseGap ?? (compact ? 6 : 10);
  const groupGap = opts.groupGap ?? (compact ? 14 : 22);
  const minLabelPitch = opts.minLabelPitch ?? (compact ? 14 : 38);
  const minBucketPitch = opts.minBucketPitch ?? (compact ? 34 : 62);
  const padTop = opts.padTop ?? (compact ? 12 : 24);
  const padBottom = opts.padBottom ?? (compact ? 12 : 26);

  const leftGutter = compact ? 0 : Math.round(Math.min(176, Math.max(118, width * 0.16)));
  const rightGutter = compact ? 0 : Math.round(Math.min(256, Math.max(204, width * 0.25)));
  const col0X = leftGutter;
  const col2X = compact
    ? Math.max(nodeWidth * 3, width - nodeWidth)
    : Math.max(col0X + nodeWidth * 4, width - rightGutter - nodeWidth);
  const col1X = hasCol2 ? Math.round((col0X + col2X) / 2) : col2X;
  const colX: [number, number, number] = [col0X, col1X, col2X];

  const barH = (n: SankeyNodeData) => Math.max(minBarHeight, (n.amount / graph.totalFlow) * barScaleHeight);

  // Place Column 2 top-to-bottom with pitch spacing so 2-line desktop labels never collide.
  const col2Raw = graph.nodes.filter((n) => n.column === 2);
  type PlacedBox = { node: SankeyNodeData; x0: number; x1: number; y0: number; y1: number; centerY: number };
  const placedCol2: PlacedBox[] = [];
  for (let i = 0; i < col2Raw.length; i++) {
    const n = col2Raw[i]!;
    const h = barH(n);
    let y0 = 0;
    if (i > 0) {
      const prev = placedCol2[i - 1]!;
      const prevH = prev.y1 - prev.y0;
      const minGap = prev.node.group !== n.group ? groupGap : baseGap;
      const pitchGap = minLabelPitch - (prevH / 2 + h / 2);
      y0 = prev.y1 + Math.max(minGap, pitchGap);
    }
    const y1 = y0 + h;
    placedCol2.push({ node: n, x0: col2X, x1: col2X + nodeWidth, y0, y1, centerY: (y0 + y1) / 2 });
  }

  const spanForGroup = (group: 'budgeted' | 'unbudgeted') => {
    const items = placedCol2.filter((b) => b.node.group === group);
    if (items.length === 0) return null;
    return { y0: items[0]!.y0, y1: items.at(-1)!.y1 };
  };
  const budSpan = spanForGroup('budgeted');
  const unbudSpan = spanForGroup('unbudgeted');
  const col2MaxY = placedCol2.at(-1)?.y1 ?? 0;

  // Place Column 1 aligned to its Col 2 group span, keeping Net savings strictly below all spending nodes/ribbons.
  const col1Raw = graph.nodes.filter((n) => n.column === 1);
  const placedCol1: PlacedBox[] = [];
  let lastSpendingBucketY1 = 0;
  for (const n of col1Raw) {
    const h = barH(n);
    const prev = placedCol1.at(-1);
    let y0 = 0;
    if (n.kind === 'bucket_budgeted') {
      const idealCenter = budSpan ? (budSpan.y0 + budSpan.y1) / 2 : h / 2;
      y0 = Math.max(0, idealCenter - h / 2);
      lastSpendingBucketY1 = y0 + h;
    } else if (n.kind === 'bucket_unbudgeted') {
      const idealCenter = unbudSpan ? (unbudSpan.y0 + unbudSpan.y1) / 2 : h / 2;
      y0 = Math.max(0, idealCenter - h / 2);
      if (prev) {
        y0 = Math.max(y0, prev.y1 + groupGap, prev.centerY + minBucketPitch - h / 2);
      }
      lastSpendingBucketY1 = y0 + h;
    } else {
      const pillClearance = compact ? 0 : Math.max(0, 24 - h / 2);
      y0 = hasCol2 ? Math.max(col2MaxY, lastSpendingBucketY1) + groupGap + pillClearance : 0;
      if (prev) {
        y0 = Math.max(y0, prev.y1 + groupGap, prev.centerY + minBucketPitch - h / 2);
      }
    }
    const y1 = y0 + h;
    placedCol1.push({ node: n, x0: col1X, x1: col1X + nodeWidth, y0, y1, centerY: (y0 + y1) / 2 });
  }
  const col1MaxY = placedCol1.at(-1)?.y1 ?? 0;

  // Place Column 0 top-to-bottom.
  const col0Raw = graph.nodes.filter((n) => n.column === 0);
  const placedCol0: PlacedBox[] = [];
  for (let i = 0; i < col0Raw.length; i++) {
    const n = col0Raw[i]!;
    const h = barH(n);
    let y0 = 0;
    if (i > 0) {
      const prev = placedCol0[i - 1]!;
      const prevH = prev.y1 - prev.y0;
      const minGap = n.kind === 'deficit' ? groupGap : baseGap;
      const pitchGap = minLabelPitch - (prevH / 2 + h / 2);
      y0 = prev.y1 + Math.max(minGap, pitchGap);
    }
    const y1 = y0 + h;
    placedCol0.push({ node: n, x0: col0X, x1: col0X + nodeWidth, y0, y1, centerY: (y0 + y1) / 2 });
  }
  const col0Height = placedCol0.at(-1)?.y1 ?? 0;

  const rightMaxY = Math.max(col1MaxY, col2MaxY);
  const contentHeight = Math.max(col0Height, rightMaxY);
  const col0Shift = contentHeight > col0Height ? (contentHeight - col0Height) / 2 : 0;
  const rightShift = contentHeight > rightMaxY ? (contentHeight - rightMaxY) / 2 : 0;

  const nodes: SankeyLayoutNode[] = [
    ...placedCol0.map((b) => ({
      ...b.node,
      x0: b.x0,
      x1: b.x1,
      y0: b.y0 + padTop + col0Shift,
      y1: b.y1 + padTop + col0Shift,
      centerY: b.centerY + padTop + col0Shift,
    })),
    ...placedCol1.map((b) => ({
      ...b.node,
      x0: b.x0,
      x1: b.x1,
      y0: b.y0 + padTop + rightShift,
      y1: b.y1 + padTop + rightShift,
      centerY: b.centerY + padTop + rightShift,
    })),
    ...placedCol2.map((b) => ({
      ...b.node,
      x0: b.x0,
      x1: b.x1,
      y0: b.y0 + padTop + rightShift,
      y1: b.y1 + padTop + rightShift,
      centerY: b.centerY + padTop + rightShift,
    })),
  ];

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const outBySource = new Map<string, SankeyLinkData[]>();
  const inByTarget = new Map<string, SankeyLinkData[]>();
  for (const link of graph.links) {
    const outList = outBySource.get(link.source) ?? [];
    outList.push(link);
    outBySource.set(link.source, outList);

    const inList = inByTarget.get(link.target) ?? [];
    inList.push(link);
    inByTarget.set(link.target, inList);
  }

  const srcIntervals = new Map<string, [number, number]>();
  for (const [srcId, list] of outBySource) {
    const src = nodeById.get(srcId)!;
    const sorted = list.slice().sort((a, b) => nodeById.get(a.target)!.y0 - nodeById.get(b.target)!.y0);
    for (const [id, span] of packLinkIntervals(sorted, src.y0, src.y1)) srcIntervals.set(id, span);
  }

  const dstIntervals = new Map<string, [number, number]>();
  for (const [dstId, list] of inByTarget) {
    const dst = nodeById.get(dstId)!;
    const sorted = list.slice().sort((a, b) => nodeById.get(a.source)!.y0 - nodeById.get(b.source)!.y0);
    for (const [id, span] of packLinkIntervals(sorted, dst.y0, dst.y1)) dstIntervals.set(id, span);
  }

  const links: SankeyLayoutLink[] = graph.links.map((link) => {
    const src = nodeById.get(link.source)!;
    const dst = nodeById.get(link.target)!;
    const [sy0, sy1] = srcIntervals.get(link.id)!;
    const [ty0, ty1] = dstIntervals.get(link.id)!;
    return {
      ...link,
      x0: src.x1,
      x1: dst.x0,
      sy0,
      sy1,
      ty0,
      ty1,
      path: sankeyRibbonPath(src.x1, sy0, sy1, dst.x0, ty0, ty1),
    };
  });

  return {
    width,
    height: Math.ceil(contentHeight + padTop + padBottom),
    compact,
    hasCol2,
    leftGutter,
    rightGutter,
    nodeWidth,
    colX,
    nodes,
    links,
  };
}

/** Returns all node and link IDs connected to the hovered/selected node or ribbon. */
export function connectedSankeyIds(
  graph: BudgetSankeyGraph,
  target: SankeyActiveTarget,
): { nodeIds: Set<string>; linkIds: Set<string> } {
  const nodeIds = new Set<string>();
  const linkIds = new Set<string>();
  if (!target) return { nodeIds, linkIds };

  if (target.type === 'link') {
    const link = graph.links.find((l) => l.id === target.id);
    if (link) {
      linkIds.add(link.id);
      nodeIds.add(link.source);
      nodeIds.add(link.target);
    }
    return { nodeIds, linkIds };
  }

  const node = graph.nodes.find((n) => n.id === target.id);
  if (!node) return { nodeIds, linkIds };
  nodeIds.add(node.id);

  if (node.column === 0) {
    for (const l of graph.links) {
      if (l.source === node.id) {
        linkIds.add(l.id);
        nodeIds.add(l.target);
      }
    }
    return { nodeIds, linkIds };
  }

  if (node.column === 1) {
    for (const l of graph.links) {
      if (l.target === node.id) {
        linkIds.add(l.id);
        nodeIds.add(l.source);
      } else if (l.source === node.id) {
        linkIds.add(l.id);
        nodeIds.add(l.target);
      }
    }
    return { nodeIds, linkIds };
  }

  // Column 2 category: trace back through its Col 1 bucket to all Col 0 inflows.
  for (const l of graph.links) {
    if (l.target === node.id) {
      linkIds.add(l.id);
      nodeIds.add(l.source);
      for (const up of graph.links) {
        if (up.target === l.source) {
          linkIds.add(up.id);
          nodeIds.add(up.source);
        }
      }
    }
  }
  return { nodeIds, linkIds };
}

/** Solves `B_x(t) = u` for horizontal cubic Bezier `(0, 0.5, 0.5, 1)` where `B_x(t) = 1.5t - 1.5t^2 + t^3`. */
function solveHorizontalCubicT(u: number): number {
  let t = u;
  for (let i = 0; i < 5; i++) {
    const fx = 1.5 * t - 1.5 * t * t + t * t * t - u;
    const dfx = 1.5 - 3 * t + 3 * t * t;
    if (Math.abs(dfx) < 1e-6) break;
    t = Math.min(1, Math.max(0, t - fx / dfx));
  }
  return t;
}

/** Hit-tests node rectangles first, then Bezier ribbons (narrowest first). */
export function hitTestSankey(layout: SankeyLayout, x: number, y: number): SankeyActiveTarget {
  for (const n of layout.nodes) {
    if (x >= n.x0 - 4 && x <= n.x1 + 4 && y >= n.y0 - 4 && y <= n.y1 + 4) {
      return { type: 'node', id: n.id };
    }
  }

  const orderedLinks = layout.links
    .slice()
    .sort((a, b) => (a.sy1 - a.sy0 + (a.ty1 - a.ty0)) - (b.sy1 - b.sy0 + (b.ty1 - b.ty0)));

  for (const link of orderedLinks) {
    if (x < link.x0 || x > link.x1 || link.x1 <= link.x0) continue;
    const u = (x - link.x0) / (link.x1 - link.x0);
    const t = solveHorizontalCubicT(u);
    const s = 3 * t * t - 2 * t * t * t;
    const topY = link.sy0 + (link.ty0 - link.sy0) * s;
    const botY = link.sy1 + (link.ty1 - link.sy1) * s;
    if (y >= topY - 3 && y <= botY + 3) {
      return { type: 'link', id: link.id };
    }
  }

  return null;
}
