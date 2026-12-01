import type { ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

export type TooltipProps = {
  /** Text shown in a floating tooltip on hover/focus on web. Empty/null disables it. */
  text?: string | null;
  /** Optional muted second line shown below `text` (e.g. an interaction hint). */
  subtitle?: string | null;
  /**
   * When true (default), only open on web if descendant text is visually clipped/truncated
   * (or when `subtitle` is present). Set false to always show on hover.
   */
  onlyWhenTruncated?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

/**
 * Native passthrough container matching web flex/layout geometry. On web, `tooltip.web.tsx`
 * shows a floating popover when truncated labels are hovered or focused.
 */
export function Tooltip({ style, children }: TooltipProps) {
  return <View style={style}>{children}</View>;
}
