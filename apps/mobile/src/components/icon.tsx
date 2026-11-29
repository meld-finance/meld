import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { useTheme } from '@/hooks/use-theme';
import type { ThemeColor } from '@/constants/theme';

/** Outline icons drawn on a 24×24 grid (shapes adapted from Lucide, ISC license). */
const ICONS = {
  home: (
    <>
      <Path d="M3 10.5 12 3l9 7.5" />
      <Path d="M5 9v11a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9" />
    </>
  ),
  wallet: (
    <>
      <Rect x={3} y={5} width={18} height={14} rx={2} />
      <Path d="M3 10h18" />
      <Path d="M7 15h3" />
    </>
  ),
  bank: (
    <>
      <Path d="M3 21h18" />
      <Path d="M3 9h18L12 3 3 9Z" />
      <Path d="M6 9v9M10 9v9M14 9v9M18 9v9" />
    </>
  ),
  card: (
    <>
      <Rect x={2.5} y={5} width={19} height={14} rx={2.5} />
      <Path d="M2.5 10h19" />
      <Path d="M6.5 15h4" />
    </>
  ),
  chart: (
    <>
      <Path d="M3 3v18h18" />
      <Path d="m7 14 4-4 3 3 6-6" />
    </>
  ),
  receipt: (
    <>
      <Path d="M5 3v18l2.5-1.5L10 21l2-1.5 2 1.5 2.5-1.5L19 21V3l-2.5 1.5L14 3l-2 1.5L10 3 7.5 4.5 5 3Z" />
      <Path d="M9 9h6M9 13h6" />
    </>
  ),
  pie: (
    <>
      <Path d="M21 12a9 9 0 1 1-9-9" />
      <Path d="M21 12A9 9 0 0 0 12 3v9h9Z" />
    </>
  ),
  flag: <Path d="M5 21V4M5 4c5-3 9 3 14 0v10c-5 3-9-3-14 0" />,
  shield: <Path d="M12 21.5s8-3.5 8-10V5l-8-3-8 3v6.5c0 6.5 8 10 8 10Z" />,
  sparkles: (
    <>
      <Path d="M10 3.5 11.8 8.2 16.5 10 11.8 11.8 10 16.5 8.2 11.8 3.5 10 8.2 8.2 10 3.5Z" />
      <Path d="M18 14.5v5M15.5 17h5" />
      <Path d="M18 2.5v3M16.5 4h3" />
    </>
  ),
  user: (
    <>
      <Circle cx={12} cy={8} r={4} />
      <Path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" />
    </>
  ),
  settings: (
    <>
      <Path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
      <Circle cx={16} cy={6} r={2} />
      <Circle cx={10} cy={12} r={2} />
      <Circle cx={18} cy={18} r={2} />
    </>
  ),
  lock: (
    <>
      <Rect x={4} y={10.5} width={16} height={10.5} rx={2} />
      <Path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />
    </>
  ),
  bell: (
    <>
      <Path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9Z" />
      <Path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
    </>
  ),
  repeat: (
    <>
      <Path d="M17 2l3 3-3 3" />
      <Path d="M4 11V9a4 4 0 0 1 4-4h12" />
      <Path d="M7 22l-3-3 3-3" />
      <Path d="M20 13v2a4 4 0 0 1-4 4H4" />
    </>
  ),
  barChart: <Path d="M4 20h16M7 16v-5M12 16V6M17 16v-8" />,
  calendar: (
    <>
      <Rect x={3} y={5} width={18} height={16} rx={2} />
      <Path d="M3 10h18M8 3v4M16 3v4" />
    </>
  ),
  message: <Path d="M21 12a8 8 0 0 1-11.8 7L4 20.5l1.5-4.6A8 8 0 1 1 21 12Z" />,
  arrowUpRight: <Path d="M7 17 17 7M8 7h9v9" />,
  arrowDownRight: <Path d="M7 7l10 10M17 8v9H8" />,
  arrowRight: <Path d="M5 12h14M13 6l6 6-6 6" />,
  arrowUp: <Path d="M12 19V5M6 11l6-6 6 6" />,
  arrowDown: <Path d="M12 5v14M6 13l6 6 6-6" />,
  more: (
    <>
      <Circle cx={5} cy={12} r={1} />
      <Circle cx={12} cy={12} r={1} />
      <Circle cx={19} cy={12} r={1} />
    </>
  ),
  link: (
    <>
      <Path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <Path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </>
  ),
  chevronDown: <Path d="m6 9 6 6 6-6" />,
  chevronLeft: <Path d="m15 6-6 6 6 6" />,
  chevronRight: <Path d="m9 6 6 6-6 6" />,
  chevronUp: <Path d="m6 15 6-6 6 6" />,
  close: <Path d="M18 6 6 18M6 6l12 12" />,
  expand: <Path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />,
  collapse: <Path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />,
  sun: (
    <>
      <Circle cx={12} cy={12} r={4} />
      <Path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <Path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" />,
  monitor: (
    <>
      <Rect x={3} y={4} width={18} height={12} rx={2} />
      <Path d="M8 20h8M12 16v4" />
    </>
  ),
  search: (
    <>
      <Circle cx={11} cy={11} r={7} />
      <Path d="m20 20-3.5-3.5" />
    </>
  ),
  check: <Path d="m5 12.5 4.5 4.5L19 7.5" />,
  download: <Path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />,
  restart: <Path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4.5h-4.5" />,
  tag: (
    <>
      <Path d="M3.5 12.6V4.5a1 1 0 0 1 1-1h8.1a1 1 0 0 1 .7.3l7.2 7.2a1 1 0 0 1 0 1.4l-8.1 8.1a1 1 0 0 1-1.4 0l-7.2-7.2a1 1 0 0 1-.3-.7Z" />
      <Circle cx={8.5} cy={8.5} r={1.25} />
    </>
  ),
  info: (
    <>
      <Circle cx={12} cy={12} r={9} />
      <Path d="M12 11v5M12 8h.01" />
    </>
  ),
  play: <Path d="M6 4.5 19 12 6 19.5V4.5Z" />,
  compass: (
    <>
      <Circle cx={12} cy={12} r={9} />
      <Path d="m16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12Z" />
    </>
  ),
  bug: (
    <>
      <Path d="m8 2 1.88 1.88" />
      <Path d="M14.12 3.88 16 2" />
      <Path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1" />
      <Path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6" />
      <Path d="M12 20v-9" />
      <Path d="M6.53 9C4.6 8.8 3 7.1 3 5" />
      <Path d="M6 13H2" />
      <Path d="M3 21c0-2.1 1.7-3.9 3.8-4" />
      <Path d="M20.97 5c0 2.1-1.6 3.8-3.5 4" />
      <Path d="M22 13h-4" />
      <Path d="M17.2 17c2.1.1 3.8 1.9 3.8 4" />
    </>
  ),
  plus: <Path d="M12 5v14M5 12h14" />,
  trash: (
    <>
      <Path d="M3 6h18" />
      <Path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <Path d="M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6" />
      <Path d="M10 11v6M14 11v6" />
    </>
  ),
  sidebar: (
    <>
      <Rect x={3} y={4} width={18} height={16} rx={2} />
      <Path d="M9 4v16" />
    </>
  ),
  paperclip: (
    <Path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  ),
  fileText: (
    <>
      <Path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <Path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <Path d="M10 9H8M16 13H8M16 17H8" />
    </>
  ),
} as const;

export type IconName = keyof typeof ICONS;

type Props = {
  name: IconName;
  size?: number;
  /** A raw color, e.g. an accent; defaults to the theme's text color. */
  color?: string;
  themeColor?: ThemeColor;
  strokeWidth?: number;
};

export function Icon({ name, size = 20, color, themeColor, strokeWidth = 1.75 }: Props) {
  const theme = useTheme();
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color ?? theme[themeColor ?? 'text']}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round">
      {ICONS[name]}
    </Svg>
  );
}
