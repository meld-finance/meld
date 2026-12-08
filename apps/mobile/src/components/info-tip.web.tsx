import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Pressable, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const MOBILE_MAX_WIDTH = 340;
const DESKTOP_MAX_WIDTH = 380;
const EDGE = Spacing.three;
const GAP = Spacing.one + Spacing.half;
const HOVER_CLOSE_DELAY_MS = 140;

type Rect = { x: number; y: number; width: number; height: number };
type Mode = 'closed' | 'hover' | 'pinned';

/** A term and its explanation; blank lines in `body` start new paragraphs. */
export type Tip = { title: string; body: string };

export type InfoTipProps = { title: string; children: ReactNode };

export type TipTriggerState = { hovered: boolean; pressed: boolean; open: boolean };

export type TipTriggerProps = {
  title: string;
  body: ReactNode;
  accessibilityLabel?: string;
  hitSlop?: number;
  style?: StyleProp<ViewStyle> | ((state: TipTriggerState) => StyleProp<ViewStyle>);
  children: ReactNode | ((state: TipTriggerState) => ReactNode);
};

/**
 * Interactive trigger that opens a plain-words hovercard on hover/focus (or pinned on tap/click)
 * and closes on outside click, Escape, or scroll.
 */
export function TipTrigger({ title, body, accessibilityLabel, hitSlop, style, children }: TipTriggerProps) {
  const theme = useTheme();
  const viewport = useWindowDimensions();
  const anchor = useRef<ComponentRef<typeof Pressable>>(null);
  const bubbleRef = useRef<ComponentRef<typeof View>>(null);
  const overAnchorRef = useRef(false);
  const overBubbleRef = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [mode, setMode] = useState<Mode>('closed');
  const modeRef = useRef<Mode>('closed');
  const [at, setAt] = useState<Rect | null>(null);

  const setModeBoth = useCallback((next: Mode) => {
    modeRef.current = next;
    setMode(next);
  }, []);

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const close = useCallback(() => {
    cancelClose();
    overBubbleRef.current = false;
    setModeBoth('closed');
    setAt(null);
  }, [cancelClose, setModeBoth]);

  const scheduleCloseIfHover = useCallback(() => {
    cancelClose();
    if (modeRef.current !== 'hover' || overAnchorRef.current || overBubbleRef.current) return;
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      if (modeRef.current === 'hover' && !overAnchorRef.current && !overBubbleRef.current) {
        overBubbleRef.current = false;
        setModeBoth('closed');
        setAt(null);
      }
    }, HOVER_CLOSE_DELAY_MS);
  }, [cancelClose, setModeBoth]);

  const openAs = useCallback(
    (next: 'hover' | 'pinned') => {
      cancelClose();
      const node = anchor.current as unknown as { getBoundingClientRect?: () => DOMRect } | null;
      if (node?.getBoundingClientRect) {
        const rect = node.getBoundingClientRect();
        setAt({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
        setModeBoth(next);
        return;
      }
      anchor.current?.measureInWindow((x, y, width, height) => {
        setAt({ x, y, width, height });
        setModeBoth(next);
      });
    },
    [cancelClose, setModeBoth],
  );

  useEffect(() => () => cancelClose(), [cancelClose]);

  useEffect(() => {
    if (mode === 'closed' || typeof document === 'undefined') return;
    const contains = (ref: { current: unknown }, target: Node) =>
      Boolean((ref.current as { contains?: (n: Node) => boolean } | null)?.contains?.(target));
    const bubbleEl = bubbleRef.current as unknown as HTMLElement | null;

    const onBubbleEnter = () => {
      overBubbleRef.current = true;
      cancelClose();
    };
    const onBubbleLeave = () => {
      overBubbleRef.current = false;
      scheduleCloseIfHover();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return;
      if (contains(anchor, e.target) || contains(bubbleRef, e.target)) return;
      close();
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && contains(bubbleRef, e.target)) return;
      close();
    };

    bubbleEl?.addEventListener('pointerenter', onBubbleEnter);
    bubbleEl?.addEventListener('pointerleave', onBubbleLeave);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      bubbleEl?.removeEventListener('pointerenter', onBubbleEnter);
      bubbleEl?.removeEventListener('pointerleave', onBubbleLeave);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [cancelClose, close, mode, scheduleCloseIfHover]);

  const maxWidth = viewport.width >= 600 ? DESKTOP_MAX_WIDTH : MOBILE_MAX_WIDTH;
  const width = Math.min(maxWidth, viewport.width - EDGE * 2);
  const place = (() => {
    if (!at) return null;
    const spaceBelow = viewport.height - (at.y + at.height + GAP) - EDGE;
    const spaceAbove = at.y - GAP - EDGE;
    const placeUp = spaceBelow < 420 && spaceAbove > spaceBelow;
    const availableSpace = placeUp ? spaceAbove : spaceBelow;
    return {
      width,
      left: Math.min(Math.max(at.x + at.width / 2 - width / 2, EDGE), viewport.width - EDGE - width),
      ...(placeUp ? { bottom: viewport.height - at.y + GAP } : { top: at.y + at.height + GAP }),
      maxHeight: Math.max(160, availableSpace),
    };
  })();

  const open = mode !== 'closed';
  const bubble =
    open && place && typeof document !== 'undefined'
      ? createPortal(
          <View
            ref={bubbleRef}
            accessibilityRole="summary"
            style={[
              styles.bubble,
              place,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <ThemedText type="smallBold">{title}</ThemedText>
            {typeof body === 'string' ? (
              body.split('\n\n').map((p, i) => (
                <ThemedText key={`${i}-${p}`} type="small" themeColor="textSecondary">
                  {p}
                </ThemedText>
              ))
            ) : (
              body
            )}
          </View>,
          document.body,
        )
      : null;

  return (
    <>
      <Pressable
        ref={anchor}
        onPress={() => {
          cancelClose();
          if (modeRef.current === 'pinned') close();
          else openAs('pinned');
        }}
        onHoverIn={() => {
          overAnchorRef.current = true;
          cancelClose();
          if (modeRef.current === 'closed') openAs('hover');
        }}
        onHoverOut={() => {
          overAnchorRef.current = false;
          scheduleCloseIfHover();
        }}
        onFocus={() => {
          cancelClose();
          if (modeRef.current === 'closed') openAs('hover');
        }}
        onBlur={scheduleCloseIfHover}
        hitSlop={hitSlop}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? `What’s ${title.toLowerCase()}?`}
        accessibilityState={{ expanded: open }}
        style={(state) => (typeof style === 'function' ? style({ hovered: state.hovered, pressed: state.pressed, open }) : style)}>
        {(state) =>
          typeof children === 'function' ? children({ hovered: state.hovered, pressed: state.pressed, open }) : children
        }
      </Pressable>
      {bubble}
    </>
  );
}

/**
 * A small ⓘ that explains a term in plain words. Hovering or focusing opens a hovercard on web;
 * clicking or tapping pins it open until clicking outside, pressing Escape, or scrolling.
 */
export function InfoTip({ title, children }: InfoTipProps) {
  return (
    <TipTrigger
      title={title}
      body={children}
      hitSlop={10}
      accessibilityLabel={`What’s ${title.toLowerCase()}?`}
      style={({ hovered, pressed, open }) => [styles.icon, (hovered || pressed || open) && { opacity: 1 }]}>
      {({ open }) => <Icon name="info" size={15} themeColor={open ? 'tint' : 'textSecondary'} strokeWidth={2} />}
    </TipTrigger>
  );
}

/** A label followed by its ⓘ, for headings and field labels. */
export function WithTip({ tip, children }: { tip?: Tip; children: ReactNode }) {
  if (!tip) return children;
  return (
    <View style={styles.labelled}>
      {children}
      <InfoTip title={tip.title}>{tip.body}</InfoTip>
    </View>
  );
}

const styles = StyleSheet.create({
  icon: { opacity: 0.85, padding: 1 },
  labelled: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one, flexShrink: 1 },
  bubble: {
    position: 'fixed' as unknown as 'absolute',
    zIndex: 9999,
    overflow: 'auto' as unknown as 'scroll',
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
});
