import { useEffect, useRef, type ComponentRef, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

/** Surface gap between neighboring slices, in px along the ring. */
const GAP = 2;
const ACTIVE_GROWTH = 4;

export type DonutPart = { key: string; amount: number; color: string };

/** Polar hit-test from center `(dx, dy)` returning the slice key, or `null` outside the ring. */
export function hitTestDonutSlice(
  dx: number,
  dy: number,
  innerR: number,
  outerR: number,
  parts: readonly { key: string; amount: number }[],
): string | null {
  const dist = Math.hypot(dx, dy);
  if (dist < innerR || dist > outerR || parts.length === 0) return null;
  const positive = parts.filter((p) => p.amount > 0);
  const sum = positive.reduce((s, p) => s + p.amount, 0);
  if (sum <= 0) return null;
  // Angle in [0, 2π) clockwise from 12 o'clock (0, -1).
  const angle = (Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2);
  let acc = 0;
  for (const p of positive) {
    acc += (p.amount / sum) * Math.PI * 2;
    if (angle <= acc) return p.key;
  }
  return positive.at(-1)?.key ?? null;
}

/** A ring of slices sized by amount, starting at 12 o'clock; `children` sit in the middle. */
export function Donut({
  parts,
  size = 184,
  stroke = 26,
  activeKey = null,
  onHoverKey,
  onSelectKey,
  children,
}: {
  parts: DonutPart[];
  size?: number;
  stroke?: number;
  activeKey?: string | null;
  onHoverKey?: (key: string | null, anchor?: { x: number; y: number }) => void;
  onSelectKey?: (key: string) => void;
  children?: ReactNode;
}) {
  const maxStroke = stroke + ACTIVE_GROWTH;
  const radius = (size - maxStroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const sum = parts.reduce((s, p) => s + p.amount, 0) || 1;
  const lengths = parts.map((p) => (p.amount / sum) * circumference);

  const wrapRef = useRef<ComponentRef<typeof View>>(null);
  const partsRef = useRef(parts);
  const onHoverRef = useRef(onHoverKey);
  const onSelectRef = useRef(onSelectKey);
  const lastHitRef = useRef<{ key: string | null; x: number; y: number }>({ key: null, x: 0, y: 0 });

  useEffect(() => {
    partsRef.current = parts;
    onHoverRef.current = onHoverKey;
    onSelectRef.current = onSelectKey;
  });

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (!onHoverRef.current && !onSelectRef.current) return;
    const el = wrapRef.current as unknown as HTMLElement | null;
    if (!el?.addEventListener) return;

    const innerR = Math.max(0, radius - stroke / 2 - 4);
    const outerR = radius + stroke / 2 + 4;
    const hitAt = (clientX: number, clientY: number) => {
      const rect = el.getBoundingClientRect();
      const dx = clientX - rect.left - size / 2;
      const dy = clientY - rect.top - size / 2;
      return hitTestDonutSlice(dx, dy, innerR, outerR, partsRef.current);
    };

    const onMove = (e: MouseEvent) => {
      const key = hitAt(e.clientX, e.clientY);
      const prev = lastHitRef.current;
      if (key === prev.key && (!key || Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 8)) return;
      lastHitRef.current = { key, x: e.clientX, y: e.clientY };
      onHoverRef.current?.(key, key ? { x: e.clientX, y: e.clientY } : undefined);
    };
    const onLeave = () => {
      if (lastHitRef.current.key === null) return;
      lastHitRef.current = { key: null, x: 0, y: 0 };
      onHoverRef.current?.(null);
    };
    const onClick = (e: MouseEvent) => {
      const key = hitAt(e.clientX, e.clientY);
      if (key) onSelectRef.current?.(key);
    };

    el.addEventListener('mousemove', onMove);
    el.addEventListener('mouseleave', onLeave);
    el.addEventListener('click', onClick);
    return () => {
      el.removeEventListener('mousemove', onMove);
      el.removeEventListener('mouseleave', onLeave);
      el.removeEventListener('click', onClick);
    };
  }, [radius, size, stroke]);

  return (
    <View
      ref={wrapRef}
      style={[
        { width: size, height: size },
        Platform.OS === 'web' && activeKey && onSelectKey ? ({ cursor: 'pointer' } as object) : undefined,
      ]}>
      <Svg width={size} height={size}>
        {parts.map((p, i) => {
          const isActive = activeKey === p.key;
          const dimmed = activeKey !== null && !isActive;
          return (
            <Circle
              key={p.key}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={p.color}
              strokeWidth={isActive ? stroke + ACTIVE_GROWTH : stroke}
              strokeOpacity={dimmed ? 0.35 : 1}
              strokeDasharray={`${Math.max(lengths[i]! - (parts.length > 1 ? GAP : 0), 0.5)} ${circumference}`}
              strokeDashoffset={-lengths.slice(0, i).reduce((s, l) => s + l, 0)}
              // Start at 12 o'clock and run clockwise.
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          );
        })}
      </Svg>
      <View style={styles.center} pointerEvents="none">
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
