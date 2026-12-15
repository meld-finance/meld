import type { SankeyBudgetState } from '@meld/shared';

export type SankeyHovercardItem = {
  key: string;
  label: string;
  share: string;
  amount: number;
  meta?: string;
};

export type SankeyHovercardBudget = {
  spent: number;
  target: number;
  state: SankeyBudgetState;
  statusText: string;
  paceNote?: string;
};

export type SankeyHovercardProps = {
  visible: boolean;
  anchor: { x: number; y: number } | null;
  color: string;
  title: string;
  share: string;
  total: number;
  budget?: SankeyHovercardBudget | null;
  items: SankeyHovercardItem[];
  moreCount?: number;
  moreLabel?: string;
  emptyText?: string;
  footerText?: string;
  onDismiss?: () => void;
};

/** Native stub; on web `sankey-hovercard.web.tsx` renders a floating portal card near the hovered node or ribbon. */
export function SankeyHovercard(_props: SankeyHovercardProps) {
  return null;
}
