export type DonutHovercardItem = {
  key: string;
  label: string;
  share: string;
  amount: number;
};

export type DonutHovercardProps = {
  visible: boolean;
  anchor: { x: number; y: number } | null;
  color: string;
  title: string;
  share: string;
  total: number;
  items: DonutHovercardItem[];
  moreCount?: number;
  moreLabel?: string;
  emptyText?: string;
  footerText: string;
  onDismiss?: () => void;
};

/** Native stub; on web `donut-hovercard.web.tsx` renders a floating portal card near the hovered slice. */
export function DonutHovercard(_props: DonutHovercardProps) {
  return null;
}
