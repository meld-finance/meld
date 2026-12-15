import {
  budgetPeriodMonths,
  buildBudgetSankey,
  connectedSankeyIds,
  hitTestSankey,
  layoutBudgetSankey,
  sankeyBudgetState,
  type BudgetStatus,
  type CashflowPeriod,
} from '@meld/shared';
import { describe, expect, it } from 'vitest';

type PeriodInput = Pick<CashflowPeriod, 'income' | 'spending' | 'categories' | 'incomeCategories'>;

function makeCat(
  category: string,
  amount: number,
  subcategories: { subcategory: string | null; amount: number; count?: number }[] = [],
) {
  return {
    category,
    amount,
    previous: 0,
    count: subcategories.reduce((s, x) => s + (x.count ?? 1), 0) || 1,
    driver: null,
    subcategories: subcategories.map((s) => ({
      subcategory: s.subcategory,
      amount: s.amount,
      previous: 0,
      count: s.count ?? 1,
    })),
  };
}

function makeIncome(
  subcategory: string | null,
  amount: number,
  sources: { source: string; amount: number; count?: number }[] = [],
) {
  return {
    subcategory,
    amount,
    previous: 0,
    count: sources.reduce((s, x) => s + (x.count ?? 1), 0) || 1,
    sources: sources.map((s) => ({
      source: s.source,
      amount: s.amount,
      previous: 0,
      count: s.count ?? 1,
    })),
  };
}

function makeBudget(category: string, monthlyTarget: number, spent = 0): Pick<BudgetStatus, 'category' | 'monthlyTarget' | 'spent'> {
  return { category, monthlyTarget, spent };
}

describe('sankeyBudgetState', () => {
  it('matches BudgetMeter severity thresholds', () => {
    expect(sankeyBudgetState(500, null)).toBeNull();
    expect(sankeyBudgetState(500, 0)).toBeNull();
    expect(sankeyBudgetState(849.99, 1000)).toBe('ok');
    expect(sankeyBudgetState(850, 1000)).toBe('near');
    expect(sankeyBudgetState(1000, 1000)).toBe('near');
    expect(sankeyBudgetState(1000.01, 1000)).toBe('over');
  });
});

describe('budgetPeriodMonths', () => {
  it('computes exact months for month, lastYear, YTD, single-month, and leap-year ranges', () => {
    expect(budgetPeriodMonths('2026-12-01', '2026-12-14', 'month')).toBe(1);
    expect(budgetPeriodMonths('2025-01-01', '2025-12-31', 'lastYear')).toBe(12);
    expect(budgetPeriodMonths('2026-01-01', '2026-01-20', 'ytd')).toBe(1);
    expect(budgetPeriodMonths('2026-01-01', '2026-12-31')).toBe(12);
    // Jan 1 through Dec 14 => 11 + 14/31 ≈ 11.4516
    expect(budgetPeriodMonths('2026-01-01', '2026-12-14', 'ytd')).toBeCloseTo(11 + 14 / 31, 4);
    // Leap-year Feb: Jan 1 through Feb 15, 2024 => 1 + 15/29
    expect(budgetPeriodMonths('2024-01-01', '2024-02-15', 'ytd')).toBeCloseTo(1 + 15 / 29, 4);
  });
});

describe('buildBudgetSankey', () => {
  it('conserves exact flow across all columns for a normal surplus household', () => {
    const period: PeriodInput = {
      income: 10_600,
      spending: 8_400,
      incomeCategories: [
        makeIncome('INCOME_WAGES', 10_580, [{ source: 'Acme Corp', amount: 10_580, count: 2 }]),
        makeIncome('INCOME_INTEREST_EARNED', 20, [{ source: 'Ally Savings', amount: 20, count: 1 }]),
      ],
      categories: [
        makeCat('LOAN_PAYMENTS', 3_600, [{ subcategory: 'LOAN_PAYMENTS_MORTGAGE_PAYMENT', amount: 3_600 }]),
        makeCat('FOOD_AND_DRINK', 1_900, [
          { subcategory: 'FOOD_AND_DRINK_GROCERIES', amount: 1_300 },
          { subcategory: 'FOOD_AND_DRINK_RESTAURANT', amount: 600 },
        ]),
        makeCat('GENERAL_SERVICES', 1_650),
        makeCat('GENERAL_MERCHANDISE', 620),
        makeCat('TRANSPORTATION', 280),
        makeCat('ENTERTAINMENT', 350),
      ],
    };
    const budgets = [
      makeBudget('FOOD_AND_DRINK', 1_800, 1_900),
      makeBudget('GENERAL_MERCHANDISE', 550, 620),
      makeBudget('TRANSPORTATION', 300, 280),
      makeBudget('ENTERTAINMENT', 60, 350),
    ];

    const graph = buildBudgetSankey({ period, budgets });
    expect(graph.totalFlow).toBe(10_600);
    expect(graph.incomeTotal).toBe(10_600);
    expect(graph.budgetedTotal).toBe(3_150);
    expect(graph.unbudgetedTotal).toBe(5_250);
    expect(graph.spendingTotal).toBe(8_400);
    expect(graph.netSavings).toBe(2_200);
    expect(graph.deficit).toBe(0);
    expect(graph.hasBudgets).toBe(true);
    expect(graph.overBudgetCount).toBe(3);

    const col0Sum = graph.nodes.filter((n) => n.column === 0).reduce((s, n) => s + n.amount, 0);
    const col1Sum = graph.nodes.filter((n) => n.column === 1).reduce((s, n) => s + n.amount, 0);
    const col2Sum = graph.nodes.filter((n) => n.column === 2).reduce((s, n) => s + n.amount, 0);
    expect(col0Sum).toBeCloseTo(graph.totalFlow, 2);
    expect(col1Sum).toBeCloseTo(graph.totalFlow, 2);
    expect(col2Sum).toBeCloseTo(graph.spendingTotal, 2);

    for (const node of graph.nodes) {
      const incoming = graph.links.filter((l) => l.target === node.id).reduce((s, l) => s + l.amount, 0);
      const outgoing = graph.links.filter((l) => l.source === node.id).reduce((s, l) => s + l.amount, 0);
      if (node.column === 0) {
        expect(outgoing).toBeCloseTo(node.amount, 2);
      } else if (node.column === 1) {
        expect(incoming).toBeCloseTo(node.amount, 2);
        if (node.kind !== 'savings') {
          expect(outgoing).toBeCloseTo(node.amount, 2);
        } else {
          expect(outgoing).toBe(0);
        }
      } else {
        expect(incoming).toBeCloseTo(node.amount, 2);
      }
    }
  });

  it('adds a From savings deficit inflow and omits Net savings when spending exceeds income', () => {
    const period: PeriodInput = {
      income: 4_000,
      spending: 5_200,
      incomeCategories: [makeIncome('INCOME_WAGES', 4_000)],
      categories: [makeCat('RENT_AND_UTILITIES', 3_000), makeCat('FOOD_AND_DRINK', 2_200)],
    };
    const graph = buildBudgetSankey({ period, budgets: [makeBudget('FOOD_AND_DRINK', 1_800, 2_200)] });

    expect(graph.totalFlow).toBe(5_200);
    expect(graph.deficit).toBe(1_200);
    expect(graph.netSavings).toBe(0);
    expect(graph.nodes.some((n) => n.id === 'inflow:deficit' && n.amount === 1_200)).toBe(true);
    expect(graph.nodes.some((n) => n.kind === 'savings')).toBe(false);

    const col0Sum = graph.nodes.filter((n) => n.column === 0).reduce((s, n) => s + n.amount, 0);
    expect(col0Sum).toBeCloseTo(5_200, 2);
  });

  it('handles zero budgets cleanly without a Budgeted bucket', () => {
    const period: PeriodInput = {
      income: 6_000,
      spending: 4_200,
      incomeCategories: [makeIncome('INCOME_WAGES', 6_000)],
      categories: [makeCat('FOOD_AND_DRINK', 1_200), makeCat('RENT_AND_UTILITIES', 3_000)],
    };
    const graph = buildBudgetSankey({ period, budgets: [] });

    expect(graph.hasBudgets).toBe(false);
    expect(graph.nodes.some((n) => n.kind === 'bucket_budgeted')).toBe(false);
    expect(graph.nodes.some((n) => n.kind === 'bucket_unbudgeted' && n.amount === 4_200)).toBe(true);
    expect(graph.nodes.some((n) => n.kind === 'savings' && n.amount === 1_800)).toBe(true);
  });

  it('handles 100% budgeted spending without an Unbudgeted bucket', () => {
    const period: PeriodInput = {
      income: 5_000,
      spending: 3_000,
      incomeCategories: [makeIncome('INCOME_WAGES', 5_000)],
      categories: [makeCat('FOOD_AND_DRINK', 1_200), makeCat('RENT_AND_UTILITIES', 1_800)],
    };
    const graph = buildBudgetSankey({
      period,
      budgets: [makeBudget('FOOD_AND_DRINK', 1_500), makeBudget('RENT_AND_UTILITIES', 1_800)],
    });

    expect(graph.unbudgetedTotal).toBe(0);
    expect(graph.nodes.some((n) => n.kind === 'bucket_unbudgeted')).toBe(false);
    expect(graph.nodes.some((n) => n.kind === 'bucket_budgeted' && n.amount === 3_000)).toBe(true);
  });

  it('handles 100% savings when spending is zero', () => {
    const period: PeriodInput = {
      income: 3_500,
      spending: 0,
      incomeCategories: [makeIncome('INCOME_WAGES', 3_500)],
      categories: [],
    };
    const graph = buildBudgetSankey({ period, budgets: [] });

    expect(graph.totalFlow).toBe(3_500);
    expect(graph.nodes.filter((n) => n.column === 2)).toHaveLength(0);
    expect(graph.nodes.filter((n) => n.column === 1).map((n) => n.id)).toEqual(['bucket:savings']);
  });

  it('returns an empty graph when both income and spending are zero', () => {
    const graph = buildBudgetSankey({
      period: { income: 0, spending: 0, incomeCategories: [], categories: [] },
      budgets: [],
    });
    expect(graph.totalFlow).toBe(0);
    expect(graph.nodes).toHaveLength(0);
    expect(graph.links).toHaveLength(0);
  });

  it('never folds a single trailing item into Other, and folds 2+ trailing items accurately', () => {
    const make6Cats = () => [
      makeCat('A', 600),
      makeCat('B', 500),
      makeCat('C', 400),
      makeCat('D', 300),
      makeCat('E', 200),
      makeCat('F', 100),
    ];

    // Cap = 6: 6 items fit without folding (never folds 1 item).
    const noFold = buildBudgetSankey({
      period: { income: 3_000, spending: 2_100, incomeCategories: [makeIncome('INCOME_WAGES', 3_000)], categories: make6Cats() },
      budgets: make6Cats().map((c) => makeBudget(c.category, 500)),
      maxBudgetedCategories: 6,
    });
    expect(noFold.nodes.some((n) => n.id === 'cat:other_budgeted')).toBe(false);
    expect(noFold.nodes.filter((n) => n.column === 2)).toHaveLength(6);

    // Add a 7th category -> keeps 5 named + folds 2 into cat:other_budgeted with summed target & breakdown.
    const with7 = [...make6Cats(), makeCat('G', 50)];
    const folded = buildBudgetSankey({
      period: { income: 3_000, spending: 2_150, incomeCategories: [makeIncome('INCOME_WAGES', 3_000)], categories: with7 },
      budgets: with7.map((c) => makeBudget(c.category, 500)),
      maxBudgetedCategories: 6,
    });
    const otherNode = folded.nodes.find((n) => n.id === 'cat:other_budgeted');
    expect(otherNode).toBeDefined();
    expect(otherNode?.amount).toBe(150);
    expect(otherNode?.budgetTarget).toBe(1_000);
    expect(otherNode?.foldedCount).toBe(2);
    expect(otherNode?.breakdown.map((b) => b.category)).toEqual(['F', 'G']);
  });

  it('excludes net-refund categories cleanly without breaking conservation and scales multi-month targets', () => {
    const period: PeriodInput = {
      income: 120_000,
      spending: 25_000,
      incomeCategories: [makeIncome('INCOME_WAGES', 120_000)],
      categories: [
        makeCat('FOOD_AND_DRINK', 22_000),
        makeCat('TRANSPORTATION', 3_000),
        makeCat('TRAVEL', 0),
        makeCat('ENTERTAINMENT', -120),
      ],
    };
    const budgets = [makeBudget('FOOD_AND_DRINK', 1_800), makeBudget('TRANSPORTATION', 300)];
    const graph = buildBudgetSankey({ period, budgets, budgetMonths: 12 });

    expect(graph.totalBudgetTarget).toBe(25_200);
    expect(graph.overBudgetCount).toBe(1); // Food: 22,000 > 21,600; Transportation: 3,000 <= 3,600
    expect(graph.nodes.some((n) => n.category === 'TRAVEL' || n.category === 'ENTERTAINMENT')).toBe(false);
    expect(graph.spendingTotal).toBe(25_000);
    expect(graph.netSavings).toBe(95_000);
  });
});

describe('layoutBudgetSankey, connectedSankeyIds & hitTestSankey', () => {
  it('prevents label overlap, places Net savings below all Col 2 categories, and keeps ribbons inside bar bounds', () => {
    const period: PeriodInput = {
      income: 20_000,
      spending: 11_050,
      incomeCategories: [
        makeIncome('INCOME_WAGES', 19_950),
        makeIncome('INCOME_INTEREST_EARNED', 30),
        makeIncome('INCOME_DIVIDENDS', 20),
      ],
      categories: [
        makeCat('FOOD_AND_DRINK', 10_000),
        makeCat('GENERAL_MERCHANDISE', 1_000),
        makeCat('A', 10),
        makeCat('B', 10),
        makeCat('C', 10),
        makeCat('D', 10),
        makeCat('E', 10),
      ],
    };
    const budgets = [makeBudget('FOOD_AND_DRINK', 8_000), makeBudget('GENERAL_MERCHANDISE', 1_200)];
    const graph = buildBudgetSankey({ period, budgets });

    const desktop = layoutBudgetSankey(graph, { width: 920 });
    expect(desktop.compact).toBe(false);

    // Check minimum pitch in Col 0, Col 1, and Col 2
    for (const col of [0, 2] as const) {
      const nodes = desktop.nodes.filter((n) => n.column === col);
      for (let i = 1; i < nodes.length; i++) {
        expect(nodes[i]!.centerY - nodes[i - 1]!.centerY).toBeGreaterThanOrEqual(37.9);
      }
    }
    const col1 = desktop.nodes.filter((n) => n.column === 1);
    for (let i = 1; i < col1.length; i++) {
      expect(col1[i]!.centerY - col1[i - 1]!.centerY).toBeGreaterThanOrEqual(61.9);
    }

    const savings = desktop.nodes.find((n) => n.kind === 'savings')!;
    const lastCol2 = desktop.nodes.filter((n) => n.column === 2).at(-1)!;
    expect(savings.y0).toBeGreaterThan(lastCol2.y1);

    const byId = new Map(desktop.nodes.map((n) => [n.id, n]));
    for (const l of desktop.links) {
      const src = byId.get(l.source)!;
      const dst = byId.get(l.target)!;
      expect(l.sy0).toBeGreaterThanOrEqual(src.y0 - 0.01);
      expect(l.sy1).toBeLessThanOrEqual(src.y1 + 0.01);
      expect(l.ty0).toBeGreaterThanOrEqual(dst.y0 - 0.01);
      expect(l.ty1).toBeLessThanOrEqual(dst.y1 + 0.01);
    }

    // Compact layout fits within [0, 294]
    const mobile = layoutBudgetSankey(graph, { width: 294 });
    expect(mobile.compact).toBe(true);
    for (const n of mobile.nodes) {
      expect(n.x0).toBeGreaterThanOrEqual(0);
      expect(n.x1).toBeLessThanOrEqual(294);
    }

    // connectedSankeyIds traces Col 2 back through Col 1 to Col 0
    const catConn = connectedSankeyIds(graph, { type: 'node', id: 'cat:FOOD_AND_DRINK' });
    expect(catConn.nodeIds.has('cat:FOOD_AND_DRINK')).toBe(true);
    expect(catConn.nodeIds.has('bucket:budgeted')).toBe(true);
    expect(catConn.nodeIds.has('income:INCOME_WAGES')).toBe(true);
    expect(catConn.nodeIds.has('bucket:savings')).toBe(false);

    const col0Conn = connectedSankeyIds(graph, { type: 'node', id: 'income:INCOME_WAGES' });
    expect(col0Conn.nodeIds.has('bucket:budgeted')).toBe(true);
    expect(col0Conn.nodeIds.has('bucket:savings')).toBe(true);

    const firstLink = desktop.links[0]!;
    const linkConn = connectedSankeyIds(graph, { type: 'link', id: firstLink.id });
    expect(linkConn.linkIds).toEqual(new Set([firstLink.id]));
    expect(linkConn.nodeIds).toEqual(new Set([firstLink.source, firstLink.target]));

    // hitTestSankey hits node rect, ribbon midpoint, and returns null in empty space
    const foodNode = byId.get('cat:FOOD_AND_DRINK')!;
    expect(hitTestSankey(desktop, (foodNode.x0 + foodNode.x1) / 2, foodNode.centerY)).toEqual({
      type: 'node',
      id: 'cat:FOOD_AND_DRINK',
    });

    const foodLink = desktop.links.find((l) => l.target === 'cat:FOOD_AND_DRINK')!;
    const midX = (foodLink.x0 + foodLink.x1) / 2;
    const midY = (foodLink.sy0 + foodLink.sy1 + foodLink.ty0 + foodLink.ty1) / 4;
    expect(hitTestSankey(desktop, midX, midY)).toEqual({ type: 'link', id: foodLink.id });

    expect(hitTestSankey(desktop, -20, -20)).toBeNull();
  });
});
