import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const MAX_WIDTH = 340;
const EDGE = Spacing.three;
const GAP = Spacing.one + Spacing.half;

type Rect = { x: number; y: number; width: number; height: number };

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

/** Interactive trigger that opens a plain-words modal bubble when tapped. */
export function TipTrigger({ title, body, accessibilityLabel, hitSlop, style, children }: TipTriggerProps) {
  const theme = useTheme();
  const window = useWindowDimensions();
  const anchor = useRef<ComponentRef<typeof Pressable>>(null);
  const [at, setAt] = useState<Rect | null>(null);

  const open = () => anchor.current?.measureInWindow((x, y, width, height) => setAt({ x, y, width, height }));
  const close = () => setAt(null);

  const width = Math.min(MAX_WIDTH, window.width - EDGE * 2);
  const place = (() => {
    if (!at) return null;
    const spaceBelow = window.height - (at.y + at.height + GAP) - EDGE;
    const spaceAbove = at.y - GAP - EDGE;
    const placeUp = spaceBelow < 360 && spaceAbove > spaceBelow;
    const availableSpace = placeUp ? spaceAbove : spaceBelow;
    return {
      width,
      left: Math.min(Math.max(at.x + at.width / 2 - width / 2, EDGE), window.width - EDGE - width),
      ...(placeUp ? { bottom: window.height - at.y + GAP } : { top: at.y + at.height + GAP }),
      maxHeight: Math.max(160, availableSpace),
    };
  })();

  const isOpen = !!at;

  return (
    <>
      <Pressable
        ref={anchor}
        onPress={open}
        hitSlop={hitSlop}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? `What’s ${title.toLowerCase()}?`}
        accessibilityState={{ expanded: isOpen }}
        style={(state) =>
          typeof style === 'function' ? style({ hovered: false, pressed: state.pressed, open: isOpen }) : style
        }>
        {(state) =>
          typeof children === 'function' ? children({ hovered: false, pressed: state.pressed, open: isOpen }) : children
        }
      </Pressable>
      <Modal transparent visible={isOpen} onRequestClose={close} animationType="fade">
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close" />
        {place && (
          <ThemedView
            type="backgroundElement"
            accessibilityRole="summary"
            style={[styles.bubble, place, { borderColor: theme.border }]}>
            <ScrollView contentContainerStyle={styles.bubbleContent} showsVerticalScrollIndicator>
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
            </ScrollView>
          </ThemedView>
        )}
      </Modal>
    </>
  );
}

/**
 * A small ⓘ that explains a term in plain words. Tapping opens a bubble next to it; tapping anywhere
 * (or Escape on the web) closes it.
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
    position: 'absolute',
    borderRadius: Spacing.three,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  bubbleContent: {
    gap: Spacing.two,
    padding: Spacing.three,
  },
});
