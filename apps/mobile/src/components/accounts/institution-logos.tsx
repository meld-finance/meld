import type { ReactNode } from 'react';
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';

export type InstitutionLogoKey =
  | 'chase'
  | 'amex'
  | 'bank-of-america'
  | 'wells-fargo'
  | 'citi'
  | 'capital-one'
  | 'discover'
  | 'fidelity'
  | 'schwab'
  | 'vanguard'
  | 'empower'
  | 'apple-card-web'
  | 'ally'
  | 'sofi'
  | 'us-bank'
  | 'navy-federal'
  | 'ibkr'
  | 'robinhood'
  | 'etrade'
  | 'wealthfront'
  | 'usaa'
  | 'pnc'
  | 'td-bank'
  | 'simplefin'
  | 'plaid';

type LogoSpec = {
  bg: string;
  /** True when the tile background is white/light so a subtle hairline border keeps it crisp on light surfaces */
  needsLightBorder?: boolean;
  /** True when the tile background is near-black so a subtle hairline border keeps it crisp on dark surfaces */
  needsDarkBorder?: boolean;
  render: () => ReactNode;
};

/**
 * Pure offline SVG vector marks on a 36×36 coordinate grid for all supported financial institutions.
 * Zero external requests (preserving Meld's strict no-telemetry privacy guarantee) and zero font
 * dependencies so marks render identically on macOS, Windows, iOS, Android, and Web at any DPI.
 */
const LOGOS: Record<InstitutionLogoKey, LogoSpec> = {
  chase: {
    bg: '#117ACA',
    render: () => (
      <G transform="translate(7.2, 7.2) scale(0.9)">
        <Path
          fill="#FFFFFF"
          d="M0 15.415c0 .468.38.85.848.85h5.937V.575L0 7.72v7.695m15.416 8.582c.467 0 .846-.38.846-.849v-5.937H.573l7.146 6.785h7.697M24 8.587a.844.844 0 0 0-.847-.846h-5.938V23.43l6.782-7.148L24 8.586M8.585.003a.847.847 0 0 0-.847.847v5.94h15.688L16.282.003H8.585Z"
        />
      </G>
    ),
  },

  amex: {
    bg: '#006FCF',
    render: () => (
      <G fill="none" stroke="#FFFFFF" strokeWidth={2.25} strokeLinecap="square" strokeLinejoin="miter">
        {/* Top row: A M */}
        <Path d="M8.2 16.4 11.4 9.2l3.2 7.2M9.3 14.3h4.2" />
        <Path d="M17.4 16.4V9.3l3.6 4.7 3.6-4.7v7.1" />
        {/* Bottom row: E X */}
        <Path d="M14.2 19.6H9.2v7.1h5M9.2 23.1h4.1" />
        <Path d="M17.8 19.6l6.6 7.1M24.4 19.6l-6.6 7.1" />
      </G>
    ),
  },

  'bank-of-america': {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G transform="translate(4.8, 5.1) scale(1.1)">
        {/* Two Navy Blue left-field stripes */}
        <Path
          fill="#012169"
          d="M5.54 7.895c-2.112.974-4.331 2.31-5.54 3.085.433.199.866.361 1.461.65 2.671-1.805 4.764-2.905 5.594-3.266-.595-.217-1.154-.361-1.515-.47zm4.692 1.786c-.56-.27-1.173-.523-1.643-.74-1.425.704-3.284 1.769-5.63 3.447.505.27 1.047.595 1.624.92 1.805-1.335 3.627-2.598 5.649-3.627z"
        />
        {/* Four Red waving flag stripes */}
        <Path
          fill="#E31837"
          d="M15.194 7.57c.487-.163 1.047-.307 1.534-.451-1.408-.596-3.176-1.227-4.764-1.625-.253.073-1.01.271-1.534.434.541.162 2.328.577 4.764 1.642zm-1.588.559c-.686-.379-3.068-1.263-4.71-1.642-.487.18-1.173.451-1.642.65.595.162 2.815.758 4.71 1.714.487-.235 1.173-.523 1.642-.722zm-7.308 6.226c.577.343 1.19.812 1.786 1.209 3.952-3.068 7.85-5.432 12.127-6.767-.596-.307-1.119-.578-1.787-.902-2.562.65-6.947 2.4-12.126 6.46zm5.666 4.151c3.79-3.249 9.113-6.407 12.036-7.544a48.018 48.018 0 0 0-1.949-1.155c-3.771 1.246-8.174 4.007-12.108 7.129.667.505 1.371 1.028 2.02 1.57z"
        />
      </G>
    ),
  },

  'wells-fargo': {
    bg: '#D71E28',
    render: () => (
      <G>
        {/* Signature Wells Fargo gold bar */}
        <Rect x={5.5} y={27.5} width={25} height={3} rx={0.8} fill="#FFCD41" />
        {/* Crisp serifed WF monogram */}
        <Path
          d="M6.6 11.5h3.2M17.2 11.5h3.2M7.8 11.5l2.3 11.2 3.3-8.1 3.2 8.1 2.4-11.2"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={2.15}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Path
          d="M21.8 11.5h7.4v2.1M23.1 11.5v11.2M21.8 22.7h3.2M23.1 17h4.6"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={2.15}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </G>
    ),
  },

  citi: {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G>
        {/* Signature Citi red umbrella arc over i-t-i */}
        <Path
          d="M16.2 13.4c2.1-3.4 7.7-3.4 9.8 0"
          fill="none"
          stroke="#E31B23"
          strokeWidth={2.5}
          strokeLinecap="round"
        />
        {/* Bold geometric lowercase 'citi' */}
        <Path
          d="M12.9 18.1a3.7 3.7 0 1 0 0 5.3M16.4 16.5v7.6M21.2 13.8v8.4c0 1.2.7 1.9 1.9 1.9h.7M19.3 16.8h3.8M26 16.5v7.6"
          fill="none"
          stroke="#003B70"
          strokeWidth={2.45}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </G>
    ),
  },

  'capital-one': {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G>
        {/* Navy C arc */}
        <Path
          d="M19.8 13.8a6.8 6.8 0 1 0 0 9.6"
          fill="none"
          stroke="#004977"
          strokeWidth={3.2}
          strokeLinecap="round"
        />
        {/* Sweeping Capital One red boomerang swoosh */}
        <Path
          d="M7.2 10.2C17.8 7.6 29.8 9.2 29.4 14.3c-.3 4.3-8.6 9.6-19.8 14.6 7.8-4.8 14.5-9.8 14.7-13.4.2-3.1-7.4-4.2-17.1-5.3Z"
          fill="#D03027"
        />
      </G>
    ),
  },

  discover: {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G>
        {/* Bold dark navy D */}
        <Path
          d="M7.5 11.5h4.6a6.5 6.5 0 0 1 0 13H7.5v-13Z"
          fill="none"
          stroke="#23233F"
          strokeWidth={2.9}
          strokeLinejoin="round"
        />
        {/* Signature Discover orange sphere */}
        <Circle cx={24.2} cy={18} r={6.2} fill="#FF6000" />
        {/* Subtle orange horizon swoosh */}
        <Path d="M13 28.5c5.8 0 12.2-1.8 17.5-5.3-3.2 4.1-9.4 6.8-17.5 5.3Z" fill="#FF6000" />
      </G>
    ),
  },

  fidelity: {
    bg: '#00744A',
    render: () => (
      <G>
        {/* Sunburst rays fanning from Fidelity pyramid apex */}
        <Path
          d="M18 15.5V7.2M18 15.5 11.8 8.6M18 15.5 24.2 8.6M18 15.5 7.4 12.6M18 15.5l10.6-2.9M18 15.5 6.5 17.5M18 15.5l11.5 2"
          stroke="#FFFFFF"
          strokeWidth={1.65}
          strokeLinecap="round"
        />
        {/* Crisp pyramid chevron at base */}
        <Path d="M8.5 27.5 18 15.8l9.5 11.7H8.5Z" fill="#FFFFFF" />
        <Path d="M13.2 27.5 18 20.8l4.8 6.7h-9.6Z" fill="#00744A" />
      </G>
    ),
  },

  schwab: {
    bg: '#00A0DF',
    render: () => (
      <G fill="none" stroke="#FFFFFF" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
        {/* Crisp CS monogram */}
        <Path d="M16.2 13.4a5.6 5.6 0 1 0 0 9.2" />
        <Path d="M27.2 13.6c-1.2-1.1-3.8-1.3-5.2-.1-1.5 1.2-1.1 3.3 1.8 4.2 3 .9 3.7 3 2.1 4.5-1.6 1.5-4.4 1.3-5.8-.1" />
      </G>
    ),
  },

  vanguard: {
    bg: '#A6192E',
    render: () => (
      <G>
        {/* Classic Vanguard serifed V */}
        <Path
          d="M8.2 10.2h6.8v1.9h-1.7l4.9 11.2 4.7-11.2h-1.8v-1.9h5.7v1.9h-1.6L19 26.5h-2.5L9.9 12.1H8.2v-1.9Z"
          fill="#FFFFFF"
        />
      </G>
    ),
  },

  empower: {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G>
        {/* Three ascending Empower crimson & navy forward ribbons */}
        <Path d="M8 12.2h14.5l4.5-3.7H12.5L8 12.2Z" fill="#E11931" />
        <Path d="M8 19.6h12.2l4.5-3.7H12.5L8 19.6Z" fill="#E11931" />
        <Path d="M8 27h9.8l4.5-3.7h-9.8L8 27Z" fill="#00263E" />
      </G>
    ),
  },

  'apple-card-web': {
    bg: '#1C1C1E',
    needsDarkBorder: true,
    render: () => (
      <G transform="translate(7.2, 6.6) scale(0.9)">
        <Path
          fill="#FFFFFF"
          d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"
        />
      </G>
    ),
  },

  ally: {
    bg: '#650360',
    render: () => (
      <G fill="none" stroke="#FFFFFF" strokeWidth={3.3} strokeLinecap="round" strokeLinejoin="round">
        {/* Iconic Ally lowercase 'a' emblem */}
        <Circle cx={16.8} cy={18.5} r={5.8} />
        <Path d="M22.6 12.7v11.8" />
      </G>
    ),
  },

  sofi: {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G>
        {/* SoFi signature 3×3 turquoise & navy dot matrix */}
        <Circle cx={11} cy={11} r={2.6} fill="#00A5E2" />
        <Circle cx={18} cy={11} r={2.6} fill="#00A5E2" />
        <Circle cx={25} cy={11} r={2.6} fill="#0D2440" />
        <Circle cx={11} cy={18} r={2.6} fill="#00A5E2" />
        <Circle cx={18} cy={18} r={2.6} fill="#00A5E2" />
        <Circle cx={25} cy={18} r={2.6} fill="#00A5E2" />
        <Circle cx={11} cy={25} r={2.6} fill="#0D2440" />
        <Circle cx={18} cy={25} r={2.6} fill="#00A5E2" />
        <Circle cx={25} cy={25} r={2.6} fill="#0D2440" />
      </G>
    ),
  },

  'us-bank': {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G>
        {/* U.S. Bank navy shield header + red chevron point */}
        <Path d="M7.5 8.5h21v13l-10.5 3.6L7.5 21.5v-13Z" fill="#0C2074" />
        <Path d="M7.5 22.8 18 26.6l10.5-3.8v2.7L18 29.5 7.5 25.5v-2.7Z" fill="#D62027" />
        {/* Crisp white 'us' inside shield */}
        <Path
          d="M11.6 13.2v4.3a2.4 2.4 0 0 0 4.8 0v-4.3M24.2 13.6c-.8-.6-2.8-.7-3.6.2-.8.9-.2 2 1.7 2.5 2 .5 2.3 1.7 1.3 2.6-.9.9-2.8.8-3.8 0"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={2.05}
          strokeLinecap="round"
        />
      </G>
    ),
  },

  'navy-federal': {
    bg: '#003366',
    render: () => (
      <G fill="none" strokeLinecap="round">
        {/* Gold & white latitude/longitude globe */}
        <Circle cx={18} cy={18} r={9.5} stroke="#F2A900" strokeWidth={2.1} />
        <Path d="M8.7 18h18.6M10.2 13.5h15.6M10.2 22.5h15.6" stroke="#FFFFFF" strokeWidth={1.35} />
        <Path d="M18 8.5c-3.8 2.7-3.8 16.3 0 19M18 8.5c3.8 2.7 3.8 16.3 0 19" stroke="#F2A900" strokeWidth={1.55} />
      </G>
    ),
  },

  ibkr: {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G>
        {/* Interactive Brokers crimson origami facet & red dot */}
        <Path d="M10.5 7.5 25.5 20.5H10.5V7.5Z" fill="#A30B1A" />
        <Path d="M10.5 28.5 25.5 20.5H10.5v8Z" fill="#D81224" />
        <Circle cx={21.5} cy={12} r={3.1} fill="#D81224" />
      </G>
    ),
  },

  robinhood: {
    bg: '#00C805',
    render: () => (
      <G transform="translate(7.2, 6.8) scale(0.92)">
        <Path
          fill="#FFFFFF"
          d="M2.84 24h.53c.096 0 .192-.048.224-.128C7.591 13.696 11.94 8.656 14.67 5.638c.112-.128.064-.225-.096-.225h-4.88a.55.55 0 0 0-.45.225L5.746 9.972c-.514.642-.642 1.236-.642 2.086v4.43c-1.14 3.194-1.862 5.361-2.392 7.32-.032.125.016.192.129.192M20.447.646c-.754-.802-4.157-.834-5.73-.224a3 3 0 0 0-.786.465 41 41 0 0 0-3.323 3.178c-.112.113-.064.225.097.225h5.409c.497 0 .786.289.786.786v6.1c0 .16.128.208.225.064l3.258-4.254c.53-.69.69-.898.835-1.861.192-1.413.08-3.58-.77-4.479m-6.982 16.18 2.231-3.676a.7.7 0 0 0 .064-.29V6.73c0-.16-.112-.225-.224-.097-3.355 3.74-5.971 7.672-8.395 12.407-.06.12.016.225.16.177l5.009-1.54c.565-.174.882-.402 1.155-.852Z"
        />
      </G>
    ),
  },

  etrade: {
    bg: '#24105F',
    render: () => (
      <G strokeWidth={3.1} strokeLinecap="round">
        {/* Interlocking violet & neon-lime asterisk */}
        <Path d="M18 8v20M8 18h20" stroke="#9D6BFF" />
        <Path d="m11 11 14 14M25 11 11 25" stroke="#99FF00" />
      </G>
    ),
  },

  wealthfront: {
    bg: '#4840BB',
    render: () => (
      <G>
        {/* Wealthfront fluid W wave ribbon */}
        <Path
          d="M7.8 12.2 13.2 24.5 18 15.2l4.8 9.3 5.4-12.3"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={3.1}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </G>
    ),
  },

  usaa: {
    bg: '#0F2C52',
    render: () => (
      <G>
        {/* USAA spread-wing crest + base bar */}
        <Path
          d="M7 14.5h8.2L18 10l2.8 4.5H29l-4.2 3.4H20l-2-2.6-2 2.6h-4.8L7 14.5Z"
          fill="#FFFFFF"
        />
        <Path d="M9 21.5h18l-2.2 2.6H11.2L9 21.5Z" fill="#E5A823" />
      </G>
    ),
  },

  pnc: {
    bg: '#FFFFFF',
    needsLightBorder: true,
    render: () => (
      <G>
        {/* PNC rounded orange Reuleaux triangle with pinwheel cutouts */}
        <Path
          d="M18 6.8c6.2 3.8 10.2 10.6 10.5 18.7-7 2.8-14 2.8-21 0C7.8 17.4 11.8 10.6 18 6.8Z"
          fill="#F58025"
        />
        <Path
          d="M18 18c0-4.2 2.2-7.3 5.2-8.7M18 18c3.6 2.1 5.2 5.5 4.5 8.8M18 18c-3.6 2.1-7.2 1.8-9.8-.3"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={2.2}
          strokeLinecap="round"
        />
        <Circle cx={18} cy={18} r={2.1} fill="#0069AA" />
      </G>
    ),
  },

  'td-bank': {
    bg: '#008A00',
    render: () => (
      <G>
        {/* Signature connected white TD monogram */}
        <Path
          d="M7.2 11.2h12.2v3.1h-4.4v11h-3.4v-11H7.2v-3.1Zm10.6 0h5.4c4.3 0 6.8 2.6 6.8 7s-2.5 7.1-6.8 7.1h-5.4V11.2Zm3.3 3v8.1h1.9c2.3 0 3.6-1.4 3.6-4.1 0-2.6-1.3-4-3.6-4h-1.9Z"
          fill="#FFFFFF"
        />
      </G>
    ),
  },

  simplefin: {
    bg: '#0F766E',
    render: () => (
      <G fill="none" stroke="#FFFFFF" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
        <Path d="M8.5 22.5c3-6 6.5-9 9.5-9s6.5 3 9.5 9M7 22.5h22M13 17.5v5M18 13.5v9M23 17.5v5" />
      </G>
    ),
  },

  plaid: {
    bg: '#111111',
    needsDarkBorder: true,
    render: () => (
      <G fill="none" stroke="#FFFFFF" strokeWidth={2.15} strokeLinecap="round" strokeLinejoin="round">
        <Path d="M18 7.2 28.8 18 18 28.8 7.2 18 18 7.2ZM12.6 12.6l10.8 10.8M23.4 12.6 12.6 23.4" />
      </G>
    ),
  },
};

const NAME_MATCHERS: [RegExp, InstitutionLogoKey][] = [
  [/\b(chase|jpmorgan|jp\s*morgan)\b/i, 'chase'],
  [/\b(american\s*express|amex)\b/i, 'amex'],
  [/\b(bank\s*of\s*america|bofa|merrill|bankamericard)\b/i, 'bank-of-america'],
  [/\bwells\s*fargo\b/i, 'wells-fargo'],
  [/\b(citi|citibank|citicards)\b/i, 'citi'],
  [/\bcapital\s*one\b/i, 'capital-one'],
  [/\bdiscover\b/i, 'discover'],
  [/\b(fidelity|netbenefits)\b/i, 'fidelity'],
  [/\b(schwab|charles\s*schwab|td\s*ameritrade)\b/i, 'schwab'],
  [/\bvanguard\b/i, 'vanguard'],
  [/\bempower\b/i, 'empower'],
  [/\b(apple\s*card|apple\s*savings|apple\s*cash|apple\s*wallet|financekit)\b/i, 'apple-card-web'],
  [/\bally(\s*bank)?\b/i, 'ally'],
  [/\bsofi\b/i, 'sofi'],
  [/\b(u\.?s\.?\s*bank|usbank)\b/i, 'us-bank'],
  [/\bnavy\s*federal\b/i, 'navy-federal'],
  [/\b(interactive\s*brokers|ibkr)\b/i, 'ibkr'],
  [/\brobinhood\b/i, 'robinhood'],
  [/\b(e\*?trade|e-trade)\b/i, 'etrade'],
  [/\bwealthfront\b/i, 'wealthfront'],
  [/\busaa\b/i, 'usaa'],
  [/\bpnc(\s*bank)?\b/i, 'pnc'],
  [/\btd\s*bank\b/i, 'td-bank'],
  [/\bsimplefin\b/i, 'simplefin'],
  [/\bplaid\b/i, 'plaid'],
];

/**
 * Resolves a recipe ID or freeform institution name (from accounts, connections, OFX presets, or
 * search rows) to its bundled vector logo key, or `null` for unlisted custom institutions.
 */
export function resolveInstitutionLogoKey(nameOrId?: string | null): InstitutionLogoKey | null {
  if (!nameOrId) return null;
  const trimmed = nameOrId.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed in LOGOS) return trimmed as InstitutionLogoKey;
  for (const [re, key] of NAME_MATCHERS) {
    if (re.test(nameOrId)) return key;
  }
  return null;
}

export function InstitutionBrandLogo({
  logoKey,
  size,
  borderColor,
}: {
  logoKey: InstitutionLogoKey;
  size: number;
  borderColor: string;
}) {
  const spec = LOGOS[logoKey];
  const radius = Math.round(size * 0.27);
  const showOutline = spec.needsLightBorder || spec.needsDarkBorder;

  return (
    <Svg width={size} height={size} viewBox="0 0 36 36">
      <Rect
        x={showOutline ? 0.5 : 0}
        y={showOutline ? 0.5 : 0}
        width={showOutline ? 35 : 36}
        height={showOutline ? 35 : 36}
        rx={(radius / size) * 36}
        fill={spec.bg}
        stroke={showOutline ? borderColor : 'none'}
        strokeWidth={showOutline ? 1 : 0}
      />
      {spec.render()}
    </Svg>
  );
}
