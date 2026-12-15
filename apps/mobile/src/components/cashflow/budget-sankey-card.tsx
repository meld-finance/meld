import {
  budgetPeriodMonths,
  buildBudgetSankey,
  type BudgetSankeyGraph,
  type BudgetStatus,
  type CashflowPeriod,
  type SankeyActiveTarget,
  type SankeyNodeData,
} from '@meld/shared';
import { Link } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import {
  SankeyHovercard,
  type SankeyHovercardBudget,
  type SankeyHovercardItem,
} from '@/components/cashflow/sankey-hovercard';
import { SankeyChart, type SankeyNodeMeta } from '@/components/charts/sankey';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatSharePct, type Period, type PeriodMode } from '@/lib/cashflow';
import { formatCategory, formatSubcategory, formatWholeCurrency, plural } from '@/lib/format';

const MAX_HOVER_ROWS = 6;
const MAX_INSPECTOR_ROWS = 5;

export type BudgetSankeyCardProps = {
  period: CashflowPeriod;
  budgets: readonly BudgetStatus[];
  p: Period;
  mode: PeriodMode;
  slots: Map<string, number>;
  context: 'budgets' | 'overview';
  onSelectCategory: (category: string, subcategory?: string) => void;
  onSelectIncome: (subcategory?: string) => void;
  onOpenBudgets?: () => void;
  onEditBudget?: (category: string) => void;
  style?: ViewStyle;
};

type HoverState = { target: NonNullable<SankeyActiveTarget>; anchor: { x: number; y: number } } | null;

function formatBudgetStatusLine(spent: number, target: number, state: 'ok' | 'near' | 'over'): string {
  const diff = spent - target;
  if (state === 'over') {
    return `Over budget · ${formatWholeCurrency(diff)} over (${formatWholeCurrency(spent)} of ${formatWholeCurrency(target)})`;
  }
  if (state === 'near') {
    return `Near limit · ${formatWholeCurrency(-diff)} left (${formatWholeCurrency(spent)} of ${formatWholeCurrency(target)})`;
  }
  return `${formatWholeCurrency(-diff)} left (${formatWholeCurrency(spent)} of ${formatWholeCurrency(target)})`;
}

function formatBreakdownLabel(item: BudgetSankeyGraph['nodes'][number]['breakdown'][number], parent: SankeyNodeData): string {
  if (parent.kind === 'income') return item.label;
  if (parent.kind === 'income_other') return formatSubcategory(item.subcategory ?? null, 'INCOME');
  if (parent.kind === 'category') return formatSubcategory(item.subcategory ?? null, parent.category ?? null);
  return formatCategory(item.category ?? item.label);
}

/** Interactive 3-column Money Flow Sankey card shared across Cash Flow Overview and Budgets. */
export function BudgetSankeyCard({
  period,
  budgets,
  p,
  mode,
  slots,
  context,
  onSelectCategory,
  onSelectIncome,
  onOpenBudgets,
  onEditBudget,
  style,
}: BudgetSankeyCardProps) {
  const theme = useTheme();
  const viz = useVizColors();
  const accents = useAccents();
  const windowWidth = useWindowDimensions().width;

  const [isCompact, setIsCompact] = useState(windowWidth < 640);
  const [hovered, setHovered] = useState<HoverState>(null);
  const [chipHovered, setChipHovered] = useState<SankeyActiveTarget>(null);
  const [selectedTarget, setSelectedTarget] = useState<SankeyActiveTarget>(null);
  const [expandedOtherId, setExpandedOtherId] = useState<string | null>(null);

  const budgetMonths = useMemo(() => budgetPeriodMonths(p.from, p.to, mode), [p.from, p.to, mode]);
  const graph = useMemo(
    () => buildBudgetSankey({ period, budgets, budgetMonths }),
    [period, budgets, budgetMonths],
  );

  const nodeMeta = useMemo(() => {
    const map = new Map<string, SankeyNodeMeta>();
    const incomePalette = [viz.trend, accents.teal.fg, accents.blue.fg, accents.purple.fg, accents.orange.fg];
    let incomeIdx = 0;
    const shareDenom = graph.incomeTotal > 0 ? graph.incomeTotal : graph.totalFlow;
    const shareNoun = graph.incomeTotal > 0 ? 'income' : 'spending';

    for (const n of graph.nodes) {
      if (n.kind === 'income') {
        const color = incomePalette[incomeIdx++ % incomePalette.length]!;
        const label = formatSubcategory(n.subcategory ?? null, 'INCOME');
        const sublabel = formatSharePct(n.amount, graph.totalFlow);
        map.set(n.id, {
          label,
          sublabel,
          sublabelTone: 'secondary',
          color,
          accessibilityLabel: `${label}: ${formatWholeCurrency(n.amount)} (${sublabel})`,
          interactive: true,
        });
      } else if (n.kind === 'income_other') {
        const count = n.foldedCount ?? n.breakdown.length;
        const sublabel = `${count} types · ${formatSharePct(n.amount, graph.totalFlow)}`;
        map.set(n.id, {
          label: 'Other income',
          sublabel,
          sublabelTone: 'secondary',
          color: viz.other,
          accessibilityLabel: `Other income: ${formatWholeCurrency(n.amount)} (${sublabel})`,
          interactive: true,
        });
      } else if (n.kind === 'deficit') {
        const sublabel = `Deficit · ${formatSharePct(n.amount, graph.totalFlow)}`;
        map.set(n.id, {
          label: 'From savings',
          sublabel,
          sublabelTone: 'negative',
          color: theme.negative,
          accessibilityLabel: `From savings: ${formatWholeCurrency(n.amount)} (${sublabel})`,
          interactive: false,
        });
      } else if (n.kind === 'bucket_budgeted') {
        const pctTarget = n.budgetTarget && n.budgetTarget > 0 ? Math.round((n.amount / n.budgetTarget) * 100) : null;
        const sublabel =
          pctTarget !== null && n.budgetTarget
            ? `${pctTarget}% of ${formatWholeCurrency(n.budgetTarget)}`
            : formatSharePct(n.amount, graph.totalFlow);
        map.set(n.id, {
          label: 'Budgeted',
          sublabel,
          sublabelTone: n.budgetState === 'over' ? 'negative' : n.budgetState === 'near' ? 'warning' : 'secondary',
          color: viz.series1,
          accessibilityLabel: `Budgeted spending: ${formatWholeCurrency(n.amount)} (${sublabel})`,
          interactive: context === 'overview' && Boolean(onOpenBudgets),
        });
      } else if (n.kind === 'bucket_unbudgeted') {
        const label = graph.hasBudgets ? 'Unbudgeted' : 'Spending';
        const sublabel = `${formatSharePct(n.amount, shareDenom)} of ${shareNoun}`;
        map.set(n.id, {
          label,
          sublabel,
          sublabelTone: 'secondary',
          color: graph.hasBudgets ? theme.textSecondary : viz.series1,
          accessibilityLabel: `${label}: ${formatWholeCurrency(n.amount)} (${sublabel})`,
          interactive: context === 'overview' && Boolean(onOpenBudgets),
        });
      } else if (n.kind === 'savings') {
        const sublabel = graph.incomeTotal > 0 ? `${formatSharePct(n.amount, graph.incomeTotal)} saved` : undefined;
        map.set(n.id, {
          label: 'Net savings',
          sublabel,
          sublabelTone: 'positive',
          color: viz.trend,
          accessibilityLabel: `Net savings: ${formatWholeCurrency(n.amount)}${sublabel ? ` (${sublabel})` : ''}`,
          interactive: false,
        });
      } else if (n.kind === 'category') {
        const slot = slots.get(n.category ?? '');
        const color = slot !== undefined ? viz.categorical[slot]! : viz.other;
        const label = formatCategory(n.category ?? null);
        let sublabel: string;
        let sublabelTone: SankeyNodeMeta['sublabelTone'] = 'secondary';

        if (n.budgetTarget !== null && n.budgetTarget > 0) {
          if (n.budgetState === 'over') {
            sublabel = `${formatWholeCurrency(n.amount - n.budgetTarget)} over ${formatWholeCurrency(n.budgetTarget)}`;
            sublabelTone = 'negative';
          } else {
            sublabel = `${Math.round((n.amount / n.budgetTarget) * 100)}% of ${formatWholeCurrency(n.budgetTarget)}`;
            sublabelTone = n.budgetState === 'near' ? 'warning' : 'secondary';
          }
        } else {
          sublabel = `${formatSharePct(n.amount, shareDenom)} of ${shareNoun}`;
        }

        map.set(n.id, {
          label,
          sublabel,
          sublabelTone,
          color,
          accessibilityLabel: `${label}: ${formatWholeCurrency(n.amount)} (${sublabel})`,
          interactive: true,
        });
      } else {
        const count = n.foldedCount ?? n.breakdown.length;
        const label = n.group === 'budgeted' ? 'Other budgeted' : 'Other spending';
        const sublabel =
          n.budgetTarget !== null && n.budgetTarget > 0
            ? `${count} categories · ${Math.round((n.amount / n.budgetTarget) * 100)}% of ${formatWholeCurrency(n.budgetTarget)}`
            : `${count} categories · ${formatSharePct(n.amount, graph.totalFlow)}`;
        map.set(n.id, {
          label,
          sublabel,
          sublabelTone: n.budgetState === 'over' ? 'negative' : n.budgetState === 'near' ? 'warning' : 'secondary',
          color: viz.other,
          accessibilityLabel: `${label}: ${formatWholeCurrency(n.amount)} (${sublabel})`,
          interactive: true,
        });
      }
    }

    return map;
  }, [graph, slots, viz, accents, theme, context, onOpenBudgets]);

  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const linkById = useMemo(() => new Map(graph.links.map((l) => [l.id, l])), [graph.links]);

  const activeTarget: SankeyActiveTarget = isCompact
    ? selectedTarget
    : hovered?.target ?? chipHovered ?? null;

  const buildNodeDetails = (node: SankeyNodeData, maxRows: number) => {
    const meta = nodeMeta.get(node.id);
    const budget: SankeyHovercardBudget | null =
      node.budgetTarget !== null && node.budgetTarget > 0 && node.budgetState
        ? {
            spent: node.amount,
            target: node.budgetTarget,
            state: node.budgetState,
            statusText: formatBudgetStatusLine(node.amount, node.budgetTarget, node.budgetState),
            paceNote:
              graph.budgetMonths > 1.05 && node.monthlyTarget
                ? `${formatWholeCurrency(node.monthlyTarget)}/mo × ${graph.budgetMonths.toFixed(1)} mo (${p.label})`
                : undefined,
          }
        : null;

    const isUnlabeledSubs =
      node.kind === 'category' &&
      (node.breakdown.length === 0 || (node.breakdown.length === 1 && node.breakdown[0]!.subcategory === null));

    const items: SankeyHovercardItem[] = isUnlabeledSubs
      ? []
      : node.breakdown.slice(0, maxRows).map((item) => ({
          key: item.key,
          label: formatBreakdownLabel(item, node),
          share: formatSharePct(item.amount, node.amount),
          amount: item.amount,
        }));

    let emptyText: string | undefined;
    if (isUnlabeledSubs) {
      emptyText = `${plural(node.count ?? 0, 'transaction')} · No subcategories`;
    } else if (node.kind === 'savings') {
      emptyText =
        graph.incomeTotal > 0
          ? `${formatSharePct(node.amount, graph.incomeTotal)} of net income unspent in ${p.label}`
          : undefined;
    } else if (node.kind === 'deficit') {
      emptyText = `Spending exceeded net income by ${formatWholeCurrency(node.amount)} in ${p.label}`;
    }

    let footerText: string | undefined;
    if (node.kind === 'category') footerText = 'Click to view merchants & transactions';
    else if (node.kind === 'income') footerText = 'Click to view deposits';
    else if (node.kind === 'category_other' || node.kind === 'income_other') {
      footerText = expandedOtherId === node.id ? 'Click to collapse' : 'Click to expand list';
    } else if (
      (node.kind === 'bucket_budgeted' || node.kind === 'bucket_unbudgeted') &&
      context === 'overview' &&
      onOpenBudgets
    ) {
      footerText = 'Click to manage budgets';
    }

    const moreLabel =
      node.kind === 'category'
        ? 'subcategories'
        : node.kind === 'income'
          ? 'sources'
          : node.kind === 'income_other'
            ? 'types'
            : 'categories';

    return {
      color: meta?.color ?? viz.other,
      title: meta?.label ?? node.id,
      share: formatSharePct(node.amount, graph.totalFlow),
      total: node.amount,
      budget,
      items,
      moreCount: isUnlabeledSubs ? 0 : Math.max(0, node.breakdown.length - maxRows),
      moreLabel,
      emptyText,
      footerText,
    };
  };

  const hoverDetails = (() => {
    if (isCompact || !hovered) return null;
    if (hovered.target.type === 'node') {
      const node = nodeById.get(hovered.target.id);
      return node ? buildNodeDetails(node, MAX_HOVER_ROWS) : null;
    }
    const link = linkById.get(hovered.target.id);
    if (!link) return null;
    const src = nodeById.get(link.source);
    const dst = nodeById.get(link.target);
    if (!src || !dst) return null;
    const srcMeta = nodeMeta.get(src.id);
    const dstMeta = nodeMeta.get(dst.id);

    const detailOwner = dst.column === 2 ? dst : src.column === 0 && src.breakdown.length > 0 ? src : dst;
    const ownerDetails = buildNodeDetails(detailOwner, MAX_HOVER_ROWS);

    return {
      color: dstMeta?.color ?? srcMeta?.color ?? viz.other,
      title: `${srcMeta?.label ?? src.id} → ${dstMeta?.label ?? dst.id}`,
      share: formatSharePct(link.amount, graph.totalFlow),
      total: link.amount,
      budget: dst.column === 2 ? ownerDetails.budget : null,
      items: detailOwner.column === 2 || src.column === 0 ? ownerDetails.items : [],
      moreCount: detailOwner.column === 2 || src.column === 0 ? ownerDetails.moreCount : 0,
      moreLabel: ownerDetails.moreLabel,
      emptyText: dst.kind === 'savings' ? ownerDetails.emptyText : undefined,
      footerText:
        dst.kind === 'category'
          ? 'Click to view merchants & transactions'
          : src.kind === 'income' && dst.column === 1
            ? 'Click to view deposits'
            : undefined,
    };
  })();

  function activateNodeAction(node: SankeyNodeData) {
    if (node.kind === 'category' && node.category) {
      onSelectCategory(node.category);
    } else if (node.kind === 'income') {
      onSelectIncome(node.subcategory ?? undefined);
    } else if (node.kind === 'category_other' || node.kind === 'income_other') {
      setExpandedOtherId((prev) => (prev === node.id ? null : node.id));
    } else if ((node.kind === 'bucket_budgeted' || node.kind === 'bucket_unbudgeted') && context === 'overview') {
      onOpenBudgets?.();
    }
  }

  function handleSelectTarget(target: NonNullable<SankeyActiveTarget>) {
    if (isCompact) {
      if (target.type === 'node') {
        const node = nodeById.get(target.id);
        setSelectedTarget((prev) => (prev?.type === 'node' && prev.id === target.id ? null : target));
        if (node && (node.kind === 'category_other' || node.kind === 'income_other')) {
          setExpandedOtherId(null);
        }
      } else {
        const link = linkById.get(target.id);
        if (link) {
          const dst = nodeById.get(link.target);
          if (dst) setSelectedTarget({ type: 'node', id: dst.id });
        }
      }
      return;
    }

    if (target.type === 'node') {
      const node = nodeById.get(target.id);
      if (node) activateNodeAction(node);
      return;
    }

    const link = linkById.get(target.id);
    if (!link) return;
    const dst = nodeById.get(link.target);
    const src = nodeById.get(link.source);
    if (dst && (dst.kind === 'category' || dst.kind === 'category_other')) {
      activateNodeAction(dst);
    } else if (src && (src.kind === 'income' || src.kind === 'income_other')) {
      activateNodeAction(src);
    }
  }

  const expandedOtherNode = expandedOtherId ? nodeById.get(expandedOtherId) : undefined;
  const inspectedNode = isCompact && selectedTarget?.type === 'node' ? nodeById.get(selectedTarget.id) : undefined;
  const inspectedDetails = inspectedNode ? buildNodeDetails(inspectedNode, MAX_INSPECTOR_ROWS) : null;

  const summaryChips = useMemo(() => {
    const chips: {
      key: string;
      label: string;
      amount: number;
      pctText?: string;
      color: string;
      target: SankeyActiveTarget;
    }[] = [
      {
        key: 'income',
        label: 'Income',
        amount: graph.incomeTotal,
        color: viz.trend,
        target:
          graph.nodes.filter((n) => n.column === 0 && n.kind !== 'deficit').length === 1
            ? { type: 'node', id: graph.nodes.find((n) => n.column === 0 && n.kind !== 'deficit')!.id }
            : null,
      },
    ];
    if (graph.hasBudgets) {
      chips.push({
        key: 'budgeted',
        label: 'Budgeted',
        amount: graph.budgetedTotal,
        pctText: graph.incomeTotal > 0 ? formatSharePct(graph.budgetedTotal, graph.incomeTotal) : undefined,
        color: viz.series1,
        target: graph.budgetedTotal > 0 ? { type: 'node', id: 'bucket:budgeted' } : null,
      });
    }
    if (graph.unbudgetedTotal > 0 || !graph.hasBudgets) {
      chips.push({
        key: 'unbudgeted',
        label: graph.hasBudgets ? 'Unbudgeted' : 'Spending',
        amount: graph.unbudgetedTotal,
        pctText: graph.incomeTotal > 0 ? formatSharePct(graph.unbudgetedTotal, graph.incomeTotal) : undefined,
        color: graph.hasBudgets ? theme.textSecondary : viz.series1,
        target: graph.unbudgetedTotal > 0 ? { type: 'node', id: 'bucket:unbudgeted' } : null,
      });
    }
    if (graph.deficit > 0) {
      chips.push({
        key: 'deficit',
        label: 'From savings',
        amount: graph.deficit,
        pctText: formatSharePct(graph.deficit, graph.totalFlow),
        color: theme.negative,
        target: { type: 'node', id: 'inflow:deficit' },
      });
    } else {
      chips.push({
        key: 'savings',
        label: 'Net savings',
        amount: graph.netSavings,
        pctText: graph.incomeTotal > 0 ? formatSharePct(graph.netSavings, graph.incomeTotal) : undefined,
        color: viz.trend,
        target: graph.netSavings > 0 ? { type: 'node', id: 'bucket:savings' } : null,
      });
    }
    return chips;
  }, [graph, viz, theme]);

  const title = context === 'budgets' ? 'Monthly Money Flow' : 'Money Flow';
  const subtitle =
    graph.deficit > 0
      ? `${p.label} · Spending exceeded net income by ${formatWholeCurrency(graph.deficit)}`
      : `${p.label} · How income splits across budgets, spending, and savings`;

  const tipBody = [
    'Traces net cash-flow income (after taxes and payroll deductions) across budgeted spending, unbudgeted spending, and net savings — then into your spending categories.',
    'Transfers between your own accounts and credit card payments are excluded so card purchases are not counted twice.',
    'When spending exceeds net income for a period, a From savings inflow balances the diagram.',
    graph.budgetMonths > 1.05
      ? `On multi-month views (${p.label}), monthly budget targets scale by ${graph.budgetMonths.toFixed(1)} months to show your cumulative pace.`
      : null,
  ]
    .filter(Boolean)
    .join('\n\n');

  return (
    <Card
      title={title}
      subtitle={subtitle}
      tip={{ title: 'How Money Flow works', body: tipBody }}
      style={style}
      action={
        context === 'overview' && onOpenBudgets ? (
          <Button label="Manage budgets →" variant="secondary" size="small" onPress={onOpenBudgets} />
        ) : undefined
      }>
      {graph.totalFlow <= 0 ? (
        <View style={styles.empty}>
          <ThemedText type="small" themeColor="textSecondary">
            No cash-flow income or spending recorded in {p.label}.
          </ThemedText>
          <Link href={{ pathname: '/spending', params: { tab: 'transactions' } }}>
            <ThemedText type="small" themeColor="tint">
              Transactions →
            </ThemedText>
          </Link>
        </View>
      ) : (
        <>
          <View style={styles.summaryStrip}>
            {summaryChips.map((chip) => {
              const chipSelected =
                chip.target !== null &&
                activeTarget?.type === chip.target.type &&
                activeTarget.id === chip.target.id;
              return (
                <Pressable
                  key={chip.key}
                  disabled={!chip.target}
                  onHoverIn={() => {
                    if (chip.target && !isCompact) setChipHovered(chip.target);
                  }}
                  onHoverOut={() => {
                    const target = chip.target;
                    if (target && !isCompact) {
                      setChipHovered((prev) =>
                        prev && prev.type === target.type && prev.id === target.id ? null : prev,
                      );
                    }
                  }}
                  onPress={() => {
                    if (chip.target) handleSelectTarget(chip.target);
                  }}
                  style={[
                    styles.summaryChip,
                    isCompact && styles.summaryChipCompact,
                    {
                      backgroundColor: chipSelected ? theme.backgroundSelected : theme.background,
                      borderColor: chipSelected ? chip.color : theme.border,
                    },
                  ]}>
                  {isCompact ? (
                    <>
                      <View style={styles.chipTopCompact}>
                        <View style={[styles.dot, { backgroundColor: chip.color }]} />
                        <ThemedText type="small" themeColor="textSecondary" style={styles.chipLabelCompact}>
                          {chip.label}
                        </ThemedText>
                      </View>
                      <View style={styles.chipBottomCompact}>
                        <ThemedText type="smallBold" style={styles.tabular}>
                          {formatWholeCurrency(chip.amount)}
                        </ThemedText>
                        {chip.pctText && (
                          <ThemedText type="small" themeColor="textSecondary" style={styles.chipLabelCompact}>
                            {chip.pctText}
                          </ThemedText>
                        )}
                      </View>
                    </>
                  ) : (
                    <>
                      <View style={[styles.dot, { backgroundColor: chip.color }]} />
                      <ThemedText type="small" themeColor="textSecondary">
                        {chip.label}
                      </ThemedText>
                      <ThemedText type="smallBold" style={styles.tabular}>
                        {formatWholeCurrency(chip.amount)}
                      </ThemedText>
                      {chip.pctText && (
                        <ThemedText type="small" themeColor="textSecondary" style={styles.tabular}>
                          {chip.pctText}
                        </ThemedText>
                      )}
                    </>
                  )}
                </Pressable>
              );
            })}
          </View>

          <SankeyChart
            graph={graph}
            nodeMeta={nodeMeta}
            columnHeaders={['Income', 'Allocation', 'Categories']}
            activeTarget={activeTarget}
            onLayoutModeChange={setIsCompact}
            onHoverTarget={(target, anchor) => {
              if (!target || !anchor) {
                setHovered(null);
                return;
              }
              setHovered({ target, anchor });
            }}
            onSelectTarget={handleSelectTarget}
          />

          {expandedOtherNode && !isCompact && (
            <View style={[styles.drawer, { backgroundColor: theme.background, borderColor: theme.border }]}>
              <View style={styles.drawerHeader}>
                <View style={styles.drawerTitleRow}>
                  <View style={[styles.dot, { backgroundColor: nodeMeta.get(expandedOtherNode.id)?.color ?? viz.other }]} />
                  <ThemedText type="smallBold">
                    {nodeMeta.get(expandedOtherNode.id)?.label} ({expandedOtherNode.breakdown.length})
                  </ThemedText>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Close expanded list"
                  onPress={() => setExpandedOtherId(null)}
                  style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
                  <Icon name="close" size={16} themeColor="textSecondary" />
                </Pressable>
              </View>
              {expandedOtherNode.breakdown.map((item) => {
                const label = formatBreakdownLabel(item, expandedOtherNode);
                const share = formatSharePct(item.amount, graph.totalFlow);
                const canDrill = Boolean(item.category);
                return (
                  <View key={item.key} style={[styles.drawerRow, { borderTopColor: theme.border }]}>
                    <Pressable
                      disabled={!canDrill}
                      onPress={() => {
                        if (expandedOtherNode.kind === 'income_other') {
                          onSelectIncome(item.subcategory ?? undefined);
                        } else if (item.category) {
                          onSelectCategory(item.category);
                        }
                      }}
                      style={({ hovered: rowHovered, pressed }) => [
                        styles.drawerRowMain,
                        rowHovered && { backgroundColor: theme.backgroundSelected },
                        pressed && styles.pressed,
                      ]}>
                      <ThemedText type="small" style={styles.grow} numberOfLines={1}>
                        {label}
                      </ThemedText>
                      {item.budgetTarget ? (
                        <ThemedText
                          type="small"
                          themeColor={
                            item.budgetState === 'over'
                              ? 'negative'
                              : item.budgetState === 'near'
                                ? 'warning'
                                : 'textSecondary'
                          }
                          style={styles.tabular}>
                          {Math.round((item.amount / item.budgetTarget) * 100)}% of {formatWholeCurrency(item.budgetTarget)}
                        </ThemedText>
                      ) : null}
                      <ThemedText type="small" themeColor="textSecondary" style={styles.shareCol}>
                        {share}
                      </ThemedText>
                      <ThemedText type="smallBold" style={styles.amountCol}>
                        {formatWholeCurrency(item.amount)}
                      </ThemedText>
                    </Pressable>
                    {context === 'budgets' && onEditBudget && expandedOtherNode.kind === 'category_other' && item.category && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => onEditBudget(item.category!)}
                        style={({ pressed }) => [styles.editLink, pressed && styles.pressed]}>
                        <ThemedText type="small" themeColor="tint">
                          {item.budgetTarget ? 'Edit' : 'Set budget'}
                        </ThemedText>
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </View>
          )}

          {isCompact && inspectedNode && inspectedDetails && (
            <View style={[styles.drawer, { backgroundColor: theme.background, borderColor: theme.border }]}>
              <View style={styles.drawerHeader}>
                <View style={styles.drawerTitleRow}>
                  <View style={[styles.dot, { backgroundColor: inspectedDetails.color }]} />
                  <ThemedText type="smallBold" style={styles.grow} numberOfLines={1}>
                    {inspectedDetails.title}
                  </ThemedText>
                  <ThemedText type="smallBold" style={styles.tabular}>
                    {formatWholeCurrency(inspectedDetails.total)}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary" style={styles.tabular}>
                    {inspectedDetails.share}
                  </ThemedText>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Close details"
                  onPress={() => setSelectedTarget(null)}
                  style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
                  <Icon name="close" size={16} themeColor="textSecondary" />
                </Pressable>
              </View>

              {inspectedDetails.budget && (
                <View style={styles.inspectorBudget}>
                  <View style={[styles.track, { backgroundColor: viz.track }]}>
                    <View
                      style={[
                        styles.fill,
                        {
                          width: `${Math.min(inspectedDetails.budget.spent / inspectedDetails.budget.target, 1) * 100}%`,
                          backgroundColor:
                            inspectedDetails.budget.state === 'over'
                              ? viz.critical
                              : inspectedDetails.budget.state === 'near'
                                ? viz.warning
                                : viz.series1,
                        },
                      ]}
                    />
                  </View>
                  <ThemedText
                    type="small"
                    themeColor={
                      inspectedDetails.budget.state === 'over'
                        ? 'negative'
                        : inspectedDetails.budget.state === 'near'
                          ? 'warning'
                          : 'textSecondary'
                    }>
                    {inspectedDetails.budget.statusText}
                  </ThemedText>
                </View>
              )}

              {inspectedNode.kind === 'category_other' || inspectedNode.kind === 'income_other' ? (
                inspectedNode.breakdown.map((item) => {
                  const label = formatBreakdownLabel(item, inspectedNode);
                  return (
                    <View key={item.key} style={[styles.drawerRow, { borderTopColor: theme.border }]}>
                      <Pressable
                        onPress={() => {
                          if (inspectedNode.kind === 'income_other') {
                            onSelectIncome(item.subcategory ?? undefined);
                          } else if (item.category) {
                            onSelectCategory(item.category);
                          }
                        }}
                        style={({ pressed }) => [styles.drawerRowMain, pressed && styles.pressed]}>
                        <ThemedText type="small" style={styles.grow} numberOfLines={1}>
                          {label}
                        </ThemedText>
                        <ThemedText type="smallBold" style={styles.tabular}>
                          {formatWholeCurrency(item.amount)}
                        </ThemedText>
                      </Pressable>
                      {context === 'budgets' && onEditBudget && inspectedNode.kind === 'category_other' && item.category && (
                        <Pressable
                          onPress={() => onEditBudget(item.category!)}
                          style={({ pressed }) => [styles.editLink, pressed && styles.pressed]}>
                          <ThemedText type="small" themeColor="tint">
                            {item.budgetTarget ? 'Edit' : 'Set budget'}
                          </ThemedText>
                        </Pressable>
                      )}
                    </View>
                  );
                })
              ) : inspectedDetails.items.length > 0 ? (
                <View style={styles.inspectorList}>
                  {inspectedDetails.items.map((item) => (
                    <View key={item.key} style={styles.inspectorRow}>
                      <ThemedText type="small" style={styles.grow} numberOfLines={1}>
                        {item.label}
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary" style={styles.shareCol}>
                        {item.share}
                      </ThemedText>
                      <ThemedText type="small" style={styles.amountCol}>
                        {formatWholeCurrency(item.amount)}
                      </ThemedText>
                    </View>
                  ))}
                  {inspectedDetails.moreCount > 0 && (
                    <ThemedText type="small" themeColor="textSecondary">
                      +{inspectedDetails.moreCount} more {inspectedDetails.moreLabel}
                    </ThemedText>
                  )}
                </View>
              ) : inspectedDetails.emptyText ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {inspectedDetails.emptyText}
                </ThemedText>
              ) : null}

              <View style={styles.inspectorActions}>
                {(inspectedNode.kind === 'category' || inspectedNode.kind === 'income') && (
                  <Button
                    label={inspectedNode.kind === 'income' ? 'View deposits →' : 'View details →'}
                    variant="secondary"
                    size="small"
                    onPress={() => activateNodeAction(inspectedNode)}
                  />
                )}
                {context === 'budgets' && onEditBudget && inspectedNode.kind === 'category' && inspectedNode.category && (
                  <Button
                    label={inspectedNode.budgetTarget ? 'Edit budget' : 'Set budget'}
                    variant="secondary"
                    size="small"
                    onPress={() => onEditBudget(inspectedNode.category!)}
                  />
                )}
                {(inspectedNode.kind === 'bucket_budgeted' || inspectedNode.kind === 'bucket_unbudgeted') &&
                  context === 'overview' &&
                  onOpenBudgets && (
                    <Button label="Manage budgets →" variant="secondary" size="small" onPress={onOpenBudgets} />
                  )}
              </View>
            </View>
          )}

          {isCompact && (
            <View style={styles.compactLegend}>
              {([
                { title: 'Income', col: 0 as const },
                { title: 'Allocation', col: 1 as const },
                { title: 'Categories', col: 2 as const },
              ]).map((group) => {
                const nodes = graph.nodes.filter((n) => n.column === group.col);
                if (nodes.length === 0) return null;
                return (
                  <View key={group.title} style={styles.legendGroup}>
                    <ThemedText type="smallBold" themeColor="textSecondary">
                      {group.title}
                    </ThemedText>
                    {nodes.map((node) => {
                      const meta = nodeMeta.get(node.id);
                      if (!meta) return null;
                      const isSelected = selectedTarget?.type === 'node' && selectedTarget.id === node.id;
                      const badgeText =
                        node.budgetState === 'over'
                          ? 'Over'
                          : node.budgetState === 'near'
                            ? 'Near'
                            : node.budgetTarget && node.budgetTarget > 0
                              ? `${Math.round((node.amount / node.budgetTarget) * 100)}%`
                              : null;
                      return (
                        <Pressable
                          key={node.id}
                          accessibilityRole="button"
                          accessibilityLabel={meta.accessibilityLabel}
                          onPress={() => handleSelectTarget({ type: 'node', id: node.id })}
                          style={({ pressed }) => [
                            styles.legendRow,
                            isSelected && { backgroundColor: theme.backgroundSelected },
                            pressed && styles.pressed,
                          ]}>
                          <View style={[styles.dot, { backgroundColor: meta.color }]} />
                          <ThemedText type="small" style={styles.grow} numberOfLines={1}>
                            {meta.label}
                          </ThemedText>
                          {badgeText && (
                            <ThemedText
                              type="small"
                              themeColor={
                                node.budgetState === 'over'
                                  ? 'negative'
                                  : node.budgetState === 'near'
                                    ? 'warning'
                                    : 'textSecondary'
                              }
                              style={styles.badgeText}>
                              {badgeText}
                            </ThemedText>
                          )}
                          <ThemedText type="small" themeColor="textSecondary" style={styles.shareCol}>
                            {formatSharePct(node.amount, graph.totalFlow)}
                          </ThemedText>
                          <ThemedText type="smallBold" style={styles.amountCol}>
                            {formatWholeCurrency(node.amount)}
                          </ThemedText>
                        </Pressable>
                      );
                    })}
                  </View>
                );
              })}
            </View>
          )}

          {context === 'budgets' && !graph.hasBudgets && graph.spendingTotal > 0 && (
            <ThemedText type="small" themeColor="textSecondary">
              Set monthly targets below to split budgeted vs. unbudgeted spending.
            </ThemedText>
          )}

          {!isCompact && (
            <SankeyHovercard
              visible={Boolean(hoverDetails)}
              anchor={hovered?.anchor ?? null}
              color={hoverDetails?.color ?? viz.other}
              title={hoverDetails?.title ?? ''}
              share={hoverDetails?.share ?? ''}
              total={hoverDetails?.total ?? 0}
              budget={hoverDetails?.budget}
              items={hoverDetails?.items ?? []}
              moreCount={hoverDetails?.moreCount}
              moreLabel={hoverDetails?.moreLabel}
              emptyText={hoverDetails?.emptyText}
              footerText={hoverDetails?.footerText}
              onDismiss={() => setHovered(null)}
            />
          )}
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  empty: { gap: Spacing.two },
  summaryStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  summaryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + Spacing.half,
    borderWidth: 1,
    borderRadius: Spacing.three,
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  summaryChipCompact: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    flexGrow: 1,
    flexBasis: '46%',
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.two + Spacing.half,
    borderRadius: Spacing.two + Spacing.half,
    gap: 2,
  },
  chipTopCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + Spacing.half,
  },
  chipBottomCompact: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: Spacing.one + Spacing.half,
  },
  chipLabelCompact: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  dot: { width: 9, height: 9, borderRadius: 4.5, flexShrink: 0 },
  tabular: { fontVariant: ['tabular-nums'] },
  drawer: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  drawerTitleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  closeBtn: {
    padding: Spacing.one,
    borderRadius: Spacing.two,
  },
  drawerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.one + Spacing.half,
  },
  drawerRowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderRadius: Spacing.two,
    paddingVertical: Spacing.half,
    paddingHorizontal: Spacing.one,
  },
  editLink: {
    paddingVertical: Spacing.half,
    paddingHorizontal: Spacing.one,
  },
  inspectorBudget: {
    gap: Spacing.one,
  },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 3 },
  inspectorList: {
    gap: Spacing.one,
  },
  inspectorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  inspectorActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    paddingTop: Spacing.one,
  },
  compactLegend: {
    gap: Spacing.three,
  },
  legendGroup: {
    gap: Spacing.one,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderRadius: Spacing.two,
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.one,
    marginHorizontal: -Spacing.one,
  },
  badgeText: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  grow: { flex: 1, minWidth: 0 },
  shareCol: { width: 42, textAlign: 'right', fontVariant: ['tabular-nums'] },
  amountCol: { minWidth: 70, textAlign: 'right', fontVariant: ['tabular-nums'] },
  pressed: { opacity: 0.7 },
});
