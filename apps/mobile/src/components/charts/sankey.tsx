import {
  connectedSankeyIds,
  hitTestSankey,
  layoutBudgetSankey,
  type BudgetSankeyGraph,
  type SankeyActiveTarget,
  type SankeyLayoutNode,
} from '@meld/shared';
import { useEffect, useId, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { formatWholeCurrency } from '@/lib/format';

export type SankeyNodeMeta = {
  label: string;
  sublabel?: string;
  sublabelTone?: 'secondary' | 'positive' | 'warning' | 'negative';
  color: string;
  accessibilityLabel: string;
  interactive: boolean;
};

type Props = {
  graph: BudgetSankeyGraph;
  nodeMeta: Map<string, SankeyNodeMeta>;
  columnHeaders?: [string, string, string];
  activeTarget: SankeyActiveTarget;
  onHoverTarget?: (target: SankeyActiveTarget, anchor?: { x: number; y: number }) => void;
  onSelectTarget?: (target: NonNullable<SankeyActiveTarget>) => void;
  onLayoutModeChange?: (compact: boolean) => void;
};

function isSameTarget(a: SankeyActiveTarget, b: SankeyActiveTarget): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.type === b.type && a.id === b.id;
}

/** Responsive 3-column SVG Sankey with gradient Bezier ribbons and native text overlays. */
export function SankeyChart({
  graph,
  nodeMeta,
  columnHeaders,
  activeTarget,
  onHoverTarget,
  onSelectTarget,
  onLayoutModeChange,
}: Props) {
  const theme = useTheme();
  const isDark = useColorScheme() === 'dark';
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [width, setWidth] = useState(0);

  const layout = useMemo(() => layoutBudgetSankey(graph, { width }), [graph, width]);
  const connected = useMemo(() => connectedSankeyIds(graph, activeTarget), [graph, activeTarget]);
  const hasActive = activeTarget !== null;

  const svgWrapRef = useRef<ComponentRef<typeof View>>(null);
  const labelRefs = useRef(new Map<string, ComponentRef<typeof Pressable>>());
  const hoveredOverlayRef = useRef<string | null>(null);
  const lastSvgHitRef = useRef<{ target: SankeyActiveTarget; x: number; y: number }>({
    target: null,
    x: 0,
    y: 0,
  });

  const layoutRef = useRef(layout);
  const nodeMetaRef = useRef(nodeMeta);
  const onHoverRef = useRef(onHoverTarget);
  const onSelectRef = useRef(onSelectTarget);
  const onLayoutModeRef = useRef(onLayoutModeChange);

  useEffect(() => {
    layoutRef.current = layout;
    nodeMetaRef.current = nodeMeta;
    onHoverRef.current = onHoverTarget;
    onSelectRef.current = onSelectTarget;
    onLayoutModeRef.current = onLayoutModeChange;
  });

  useEffect(() => {
    if (width > 0) {
      onLayoutModeRef.current?.(layout.compact);
    }
  }, [width, layout.compact]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (!onHoverRef.current && !onSelectRef.current) return;
    const el = svgWrapRef.current as unknown as HTMLElement | null;
    if (!el?.addEventListener) return;

    const hitAt = (clientX: number, clientY: number) => {
      const rect = el.getBoundingClientRect();
      return hitTestSankey(layoutRef.current, clientX - rect.left, clientY - rect.top);
    };

    const onMove = (e: MouseEvent) => {
      if (hoveredOverlayRef.current) return;
      const target = hitAt(e.clientX, e.clientY);
      const prev = lastSvgHitRef.current;
      if (isSameTarget(target, prev.target) && (!target || Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 8)) {
        return;
      }
      lastSvgHitRef.current = { target, x: e.clientX, y: e.clientY };
      onHoverRef.current?.(target, target ? { x: e.clientX, y: e.clientY } : undefined);
    };

    const onLeave = () => {
      if (lastSvgHitRef.current.target === null) return;
      lastSvgHitRef.current = { target: null, x: 0, y: 0 };
      if (!hoveredOverlayRef.current) {
        onHoverRef.current?.(null);
      }
    };

    const onClick = (e: MouseEvent) => {
      const target = hitAt(e.clientX, e.clientY);
      if (target) onSelectRef.current?.(target);
    };

    el.addEventListener('mousemove', onMove);
    el.addEventListener('mouseleave', onLeave);
    el.addEventListener('click', onClick);
    return () => {
      el.removeEventListener('mousemove', onMove);
      el.removeEventListener('mouseleave', onLeave);
      el.removeEventListener('click', onClick);
    };
  }, [layout.width, layout.height]);

  const metaFor = (id: string): SankeyNodeMeta =>
    nodeMeta.get(id) ?? {
      label: id,
      color: theme.tint,
      accessibilityLabel: id,
      interactive: false,
    };

  const defaultRibbonOpacity = isDark ? 0.3 : 0.24;
  const activeRibbonOpacity = isDark ? 0.64 : 0.56;
  const dimmedRibbonOpacity = isDark ? 0.1 : 0.07;

  // Draw dimmed/base ribbons first and highlighted ribbons on top.
  const layoutLinks = layout.links;
  const orderedLinks = useMemo(() => {
    if (!hasActive) return layoutLinks.map((link, idx) => ({ link, idx, isLit: false }));
    const base: { link: (typeof layoutLinks)[number]; idx: number; isLit: boolean }[] = [];
    const lit: { link: (typeof layoutLinks)[number]; idx: number; isLit: boolean }[] = [];
    layoutLinks.forEach((link, idx) => {
      if (connected.linkIds.has(link.id)) lit.push({ link, idx, isLit: true });
      else base.push({ link, idx, isLit: false });
    });
    return [...base, ...lit];
  }, [layoutLinks, hasActive, connected.linkIds]);

  const isActiveInteractive = useMemo(() => {
    if (!activeTarget) return false;
    if (activeTarget.type === 'link') return true;
    return nodeMeta.get(activeTarget.id)?.interactive ?? false;
  }, [activeTarget, nodeMeta]);

  const pillWidth = layout.hasCol2
    ? Math.min(236, Math.max(128, Math.floor((layout.colX[2] - layout.colX[0] - layout.nodeWidth) * 0.44)))
    : Math.max(140, layout.rightGutter - 10);

  const handleLabelHoverIn = (node: SankeyLayoutNode) => {
    hoveredOverlayRef.current = node.id;
    const target: SankeyActiveTarget = { type: 'node', id: node.id };
    const pressable = labelRefs.current.get(node.id);
    if (pressable?.measureInWindow) {
      pressable.measureInWindow((x, y, w, h) => {
        if (hoveredOverlayRef.current !== node.id) return;
        const anchorX = node.column === 2 ? x : x + w;
        onHoverRef.current?.(target, { x: anchorX, y: y + h / 2 });
      });
    } else {
      onHoverRef.current?.(target);
    }
  };

  const handleLabelHoverOut = (nodeId: string) => {
    if (hoveredOverlayRef.current === nodeId) {
      hoveredOverlayRef.current = null;
      onHoverRef.current?.(null);
    }
  };

  const sublabelColorFor = (tone?: SankeyNodeMeta['sublabelTone']) => {
    if (tone === 'negative') return 'negative';
    if (tone === 'warning') return 'warning';
    if (tone === 'positive') return 'positive';
    return 'textSecondary';
  };

  return (
    <View style={styles.root} onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}>
      {layout.height > 0 && columnHeaders && (
        layout.compact ? (
          <View style={styles.compactHeaderRow}>
            <ThemedText type="small" themeColor="textSecondary">
              {columnHeaders[0]}
            </ThemedText>
            {layout.hasCol2 && (
              <ThemedText type="small" themeColor="textSecondary">
                {columnHeaders[1]}
              </ThemedText>
            )}
            <ThemedText type="small" themeColor="textSecondary">
              {layout.hasCol2 ? columnHeaders[2] : columnHeaders[1]}
            </ThemedText>
          </View>
        ) : (
          <View style={styles.desktopHeaderRow}>
            <ThemedText
              type="small"
              themeColor="textSecondary"
              style={[
                styles.headerCol0,
                { width: Math.max(60, layout.leftGutter - 10) },
              ]}>
              {columnHeaders[0]}
            </ThemedText>
            {layout.hasCol2 && (
              <ThemedText
                type="small"
                themeColor="textSecondary"
                style={[
                  styles.headerCol1,
                  {
                    width: pillWidth,
                    left: Math.round(layout.colX[1] + layout.nodeWidth / 2 - pillWidth / 2),
                  },
                ]}>
                {columnHeaders[1]}
              </ThemedText>
            )}
            <ThemedText
              type="small"
              themeColor="textSecondary"
              style={[
                styles.headerCol2,
                { left: layout.colX[2] + layout.nodeWidth + 10 },
              ]}>
              {layout.hasCol2 ? columnHeaders[2] : columnHeaders[1]}
            </ThemedText>
          </View>
        )
      )}

      {layout.height > 0 && (
        <View style={[styles.canvas, { height: layout.height }]}>
          <View
            ref={svgWrapRef}
            style={[
              styles.svgWrap,
              { height: layout.height },
              Platform.OS === 'web' && isActiveInteractive && onSelectTarget
                ? ({ cursor: 'pointer' } as object)
                : undefined,
            ]}>
            <Svg width={layout.width} height={layout.height}>
              <Defs>
                {layout.links.map((link, idx) => {
                  const srcColor = metaFor(link.source).color;
                  const dstColor = metaFor(link.target).color;
                  return (
                    <LinearGradient
                      key={`${uid}-grad-${idx}`}
                      id={`${uid}-link-${idx}`}
                      gradientUnits="userSpaceOnUse"
                      x1={link.x0}
                      y1={0}
                      x2={link.x1}
                      y2={0}>
                      <Stop offset="0" stopColor={srcColor} stopOpacity={1} />
                      <Stop offset="1" stopColor={dstColor} stopOpacity={1} />
                    </LinearGradient>
                  );
                })}
              </Defs>

              {orderedLinks.map(({ link, idx, isLit }) => (
                <Path
                  key={link.id}
                  d={link.path}
                  fill={`url(#${uid}-link-${idx})`}
                  fillOpacity={!hasActive ? defaultRibbonOpacity : isLit ? activeRibbonOpacity : dimmedRibbonOpacity}
                />
              ))}

              {layout.nodes.map((node) => {
                const meta = metaFor(node.id);
                const isLit = !hasActive || connected.nodeIds.has(node.id);
                return (
                  <Rect
                    key={node.id}
                    x={node.x0}
                    y={node.y0}
                    width={layout.nodeWidth}
                    height={Math.max(1, node.y1 - node.y0)}
                    rx={3}
                    fill={meta.color}
                    fillOpacity={isLit ? 1 : 0.3}
                  />
                );
              })}
            </Svg>
          </View>

          <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
            {layout.nodes.map((node) => {
              const meta = metaFor(node.id);
              const isSelected = activeTarget?.type === 'node' && activeTarget.id === node.id;
              const isLit = !hasActive || connected.nodeIds.has(node.id);

              if (layout.compact) {
                const hitH = Math.max(28, node.y1 - node.y0);
                const hitLeft = Math.max(0, Math.min(layout.width - 28, node.x0 + layout.nodeWidth / 2 - 14));
                const hitTop = Math.max(0, Math.min(layout.height - hitH, node.centerY - hitH / 2));
                return (
                  <Pressable
                    key={node.id}
                    accessibilityRole="button"
                    accessibilityLabel={meta.accessibilityLabel}
                    onPress={() => onSelectTarget?.({ type: 'node', id: node.id })}
                    style={[styles.compactHit, { left: hitLeft, top: hitTop, width: 28, height: hitH }]}
                  />
                );
              }

              if (node.column === 0) {
                const labelW = Math.max(60, layout.leftGutter - 10);
                return (
                  <Pressable
                    key={node.id}
                    ref={(el) => {
                      if (el) labelRefs.current.set(node.id, el);
                      else labelRefs.current.delete(node.id);
                    }}
                    accessibilityRole={meta.interactive ? 'button' : 'summary'}
                    accessibilityLabel={meta.accessibilityLabel}
                    onHoverIn={() => handleLabelHoverIn(node)}
                    onHoverOut={() => handleLabelHoverOut(node.id)}
                    onPress={() => onSelectTarget?.({ type: 'node', id: node.id })}
                    style={[
                      styles.labelCol0,
                      {
                        left: 0,
                        width: labelW,
                        top: node.centerY - 20,
                        height: 40,
                        opacity: isLit ? 1 : 0.42,
                      },
                    ]}>
                    <ThemedText
                      type={isSelected ? 'smallBold' : 'small'}
                      numberOfLines={1}
                      style={styles.col0Name}>
                      {meta.label}
                    </ThemedText>
                    <View style={styles.col0SubRow}>
                      <ThemedText type="smallBold" style={styles.tabular}>
                        {formatWholeCurrency(node.amount)}
                      </ThemedText>
                      {meta.sublabel && (
                        <ThemedText type="small" themeColor={sublabelColorFor(meta.sublabelTone)} style={styles.tabular}>
                          {meta.sublabel}
                        </ThemedText>
                      )}
                    </View>
                  </Pressable>
                );
              }

              if (node.column === 1) {
                const pillLeft = layout.hasCol2
                  ? Math.round(node.x0 + layout.nodeWidth / 2 - pillWidth / 2)
                  : node.x1 + 10;
                return (
                  <Pressable
                    key={node.id}
                    ref={(el) => {
                      if (el) labelRefs.current.set(node.id, el);
                      else labelRefs.current.delete(node.id);
                    }}
                    accessibilityRole={meta.interactive ? 'button' : 'summary'}
                    accessibilityLabel={meta.accessibilityLabel}
                    onHoverIn={() => handleLabelHoverIn(node)}
                    onHoverOut={() => handleLabelHoverOut(node.id)}
                    onPress={() => onSelectTarget?.({ type: 'node', id: node.id })}
                    style={[
                      styles.pill,
                      {
                        left: pillLeft,
                        width: pillWidth,
                        top: node.centerY - 23,
                        backgroundColor: isSelected ? theme.backgroundSelected : theme.backgroundElement,
                        borderColor: isSelected ? meta.color : theme.border,
                        shadowOpacity: isDark ? 0.25 : 0.08,
                        opacity: isLit ? 1 : 0.45,
                      },
                    ]}>
                    <View style={styles.pillTop}>
                      <View style={[styles.dot, { backgroundColor: meta.color }]} />
                      <ThemedText type="smallBold" numberOfLines={1} style={styles.pillTitle}>
                        {meta.label}
                      </ThemedText>
                    </View>
                    <ThemedText
                      type="small"
                      themeColor={sublabelColorFor(meta.sublabelTone)}
                      numberOfLines={1}
                      style={styles.pillSub}>
                      {formatWholeCurrency(node.amount)}
                      {meta.sublabel ? ` · ${meta.sublabel}` : ''}
                    </ThemedText>
                  </Pressable>
                );
              }

              // Column 2: category label + amount + status/share sublabel
              const rightLeft = layout.colX[2] + layout.nodeWidth + 10;
              const rightW = Math.max(80, layout.rightGutter - 10);
              return (
                <Pressable
                  key={node.id}
                  ref={(el) => {
                    if (el) labelRefs.current.set(node.id, el);
                    else labelRefs.current.delete(node.id);
                  }}
                  accessibilityRole={meta.interactive ? 'button' : 'summary'}
                  accessibilityLabel={meta.accessibilityLabel}
                  onHoverIn={() => handleLabelHoverIn(node)}
                  onHoverOut={() => handleLabelHoverOut(node.id)}
                  onPress={() => onSelectTarget?.({ type: 'node', id: node.id })}
                  style={[
                    styles.labelCol2,
                    {
                      left: rightLeft,
                      width: rightW,
                      top: node.centerY - 20,
                      height: 40,
                      opacity: isLit ? 1 : 0.42,
                    },
                  ]}>
                  <View style={styles.col2TopRow}>
                    <ThemedText
                      type={isSelected ? 'smallBold' : 'small'}
                      numberOfLines={1}
                      style={styles.col2Name}>
                      {meta.label}
                    </ThemedText>
                    <ThemedText type="smallBold" style={styles.tabular}>
                      {formatWholeCurrency(node.amount)}
                    </ThemedText>
                  </View>
                  {meta.sublabel && (
                    <ThemedText
                      type="small"
                      themeColor={sublabelColorFor(meta.sublabelTone)}
                      numberOfLines={1}
                      style={styles.sublabelText}>
                      {meta.sublabel}
                    </ThemedText>
                  )}
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { width: '100%' },
  compactHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.one,
  },
  desktopHeaderRow: {
    position: 'relative',
    height: 20,
    marginBottom: Spacing.half,
  },
  headerCol0: {
    position: 'absolute',
    left: 0,
    top: 0,
    textAlign: 'right',
    fontSize: 12,
  },
  headerCol1: {
    position: 'absolute',
    top: 0,
    textAlign: 'center',
    fontSize: 12,
  },
  headerCol2: {
    position: 'absolute',
    top: 0,
    fontSize: 12,
  },
  canvas: {
    position: 'relative',
    width: '100%',
  },
  svgWrap: {
    width: '100%',
  },
  compactHit: {
    position: 'absolute',
  },
  labelCol0: {
    position: 'absolute',
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  col0Name: {
    textAlign: 'right',
    fontSize: 13,
    lineHeight: 17,
  },
  col0SubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: Spacing.one + Spacing.half,
  },
  pill: {
    position: 'absolute',
    minHeight: 46,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.two,
    justifyContent: 'center',
    gap: 2,
    shadowColor: '#000',
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  pillTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + Spacing.half,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  pillTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 12.5,
    lineHeight: 16,
  },
  pillSub: {
    fontSize: 11.5,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  labelCol2: {
    position: 'absolute',
    justifyContent: 'center',
  },
  col2TopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  col2Name: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 17,
  },
  sublabelText: {
    fontSize: 11.5,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  tabular: {
    fontVariant: ['tabular-nums'],
    fontSize: 12,
    lineHeight: 16,
  },
});
