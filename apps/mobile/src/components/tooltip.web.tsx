import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { createPortal } from 'react-dom';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { TooltipProps } from './tooltip';

export type { TooltipProps } from './tooltip';

const MAX_WIDTH = 320;
const EDGE = Spacing.three;
const GAP = Spacing.one + Spacing.half;
const MIN_BELOW_HEIGHT = 88;

type Rect = { x: number; y: number; width: number; height: number };

/**
 * Detects whether `root` or any descendant element with overflow clipping actually clips its text.
 * Checks both X overflow (single-line `numberOfLines={1}`) and Y overflow (multi-line
 * `numberOfLines > 1` with `-webkit-line-clamp` and `overflow: clip` in React Native Web).
 */
function isClipped(root: HTMLElement): boolean {
  const check = (node: HTMLElement): boolean => {
    const cs = getComputedStyle(node);
    if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && node.scrollWidth > node.clientWidth + 1) {
      return true;
    }
    if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && node.scrollHeight > node.clientHeight + 1) {
      return true;
    }
    return false;
  };
  if (check(root)) return true;
  const descendants = root.querySelectorAll('*');
  for (let i = 0; i < descendants.length; i++) {
    const node = descendants[i];
    if (node instanceof HTMLElement && check(node)) return true;
  }
  return false;
}

/**
 * Wraps content in a plain `<View>` (never `<Pressable>` so parent pressables aren't nested) and
 * shows a floating portal tooltip on hover/focus on web when `text` is present.
 */
export function Tooltip({ text, subtitle, onlyWhenTruncated = true, style, children }: TooltipProps) {
  const theme = useTheme();
  const viewport = useWindowDimensions();
  const anchorRef = useRef<ComponentRef<typeof View>>(null);
  const [at, setAt] = useState<Rect | null>(null);

  const trimmedText = text?.trim() || null;
  const trimmedSubtitle = subtitle?.trim() || null;

  const close = useCallback(() => setAt(null), []);

  const openIfEligible = useCallback(() => {
    if (!trimmedText) return;
    const el = anchorRef.current as unknown as HTMLElement | null;
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    if (onlyWhenTruncated && !trimmedSubtitle && !isClipped(el)) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    setAt({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  }, [onlyWhenTruncated, trimmedSubtitle, trimmedText]);

  useEffect(() => {
    const el = anchorRef.current as unknown as HTMLElement | null;
    if (!el?.addEventListener) return;
    const onEnter = () => openIfEligible();
    const onLeave = () => close();
    const onFocusIn = () => openIfEligible();
    const onFocusOut = () => close();
    el.addEventListener('mouseenter', onEnter);
    el.addEventListener('mouseleave', onLeave);
    el.addEventListener('focusin', onFocusIn);
    el.addEventListener('focusout', onFocusOut);
    return () => {
      el.removeEventListener('mouseenter', onEnter);
      el.removeEventListener('mouseleave', onLeave);
      el.removeEventListener('focusin', onFocusIn);
      el.removeEventListener('focusout', onFocusOut);
    };
  }, [close, openIfEligible]);

  useEffect(() => {
    if (!at || typeof document === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onPointerDown = () => close();
    const onScroll = () => close();
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [at, close]);

  const place = (() => {
    if (!at || !trimmedText) return null;
    const spaceBelow = viewport.height - (at.y + at.height + GAP) - EDGE;
    const spaceAbove = at.y - GAP - EDGE;
    const placeUp = spaceBelow < MIN_BELOW_HEIGHT && spaceAbove > spaceBelow;

    const clampedLeft = Math.max(EDGE, Math.min(at.x, viewport.width - EDGE - 160));
    const availLeftAligned = viewport.width - EDGE - clampedLeft;
    const right = Math.max(EDGE, viewport.width - (at.x + at.width));
    const availRightAligned = viewport.width - EDGE - right;

    const horizontal =
      availLeftAligned >= Math.min(MAX_WIDTH, availRightAligned)
        ? { left: clampedLeft, maxWidth: Math.min(MAX_WIDTH, availLeftAligned) }
        : { right, maxWidth: Math.min(MAX_WIDTH, availRightAligned) };

    return {
      ...horizontal,
      ...(placeUp ? { bottom: viewport.height - at.y + GAP } : { top: at.y + at.height + GAP }),
    };
  })();

  const bubble =
    at && place && trimmedText && typeof document !== 'undefined'
      ? createPortal(
          <View
            pointerEvents="none"
            accessibilityRole="summary"
            style={[styles.bubble, place, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <ThemedText type="small">{trimmedText}</ThemedText>
            {trimmedSubtitle && (
              <ThemedText type="small" themeColor="textSecondary">
                {trimmedSubtitle}
              </ThemedText>
            )}
          </View>,
          document.body,
        )
      : null;

  return (
    <>
      <View ref={anchorRef} style={style}>
        {children}
      </View>
      {bubble}
    </>
  );
}

const styles = StyleSheet.create({
  bubble: {
    position: 'fixed' as unknown as 'absolute',
    zIndex: 9999,
    gap: Spacing.half,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
});
