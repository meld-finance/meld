import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/hooks/use-theme';

/** Draggable vertical resize handle on the left or right edge of a web desktop panel. */
export function ResizeHandle({
  width,
  onResize,
  edge,
  accessibilityLabel,
  insetVertical = 0,
}: {
  width: number;
  onResize: (width: number, save?: boolean) => void;
  edge: 'left' | 'right';
  accessibilityLabel: string;
  insetVertical?: number;
}) {
  const theme = useTheme();
  const [active, setActive] = useState(false);
  const [hovered, setHovered] = useState(false);

  // Web only, so DOM pointer events are available.
  const startDrag = (startX: number) => {
    const startWidth = width;
    let current = startWidth;
    const sign = edge === 'left' ? -1 : 1;
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    setActive(true);
    const move = (ev: PointerEvent) => {
      current = startWidth + sign * (ev.clientX - startX);
      onResize(current);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.userSelect = prevSelect;
      document.body.style.cursor = prevCursor;
      setActive(false);
      onResize(current, true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <View
      accessibilityLabel={accessibilityLabel}
      onPointerDown={(e) => startDrag(e.nativeEvent.clientX)}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[
        styles.handle,
        edge === 'left' ? styles.left : styles.right,
        { top: insetVertical, bottom: insetVertical, cursor: 'col-resize' } as object,
      ]}>
      <View
        style={[
          styles.line,
          insetVertical > 0 && styles.rounded,
          (active || hovered) && { backgroundColor: theme.tint },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  handle: { position: 'absolute', width: 9, zIndex: 20, alignItems: 'center' },
  left: { left: -5 },
  right: { right: -5 },
  line: { width: 2, height: '100%' },
  rounded: { borderRadius: 1 },
});
