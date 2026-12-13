import { Image, type ImageSource } from 'expo-image';
import { StyleSheet, View } from 'react-native';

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
  | 'td-bank';

/**
 * Bundled official 128×128 Retina app icons for all 23 supported financial institutions.
 * Served 100% locally from `assets/images/institutions/` so zero external favicon/CDN requests are
 * ever made at runtime (preserving Meld's strict privacy guarantee).
 */
const INSTITUTION_LOGOS: Record<InstitutionLogoKey, ImageSource> = {
  chase: require('@/assets/images/institutions/chase.png'),
  amex: require('@/assets/images/institutions/amex.png'),
  'bank-of-america': require('@/assets/images/institutions/bank-of-america.png'),
  'wells-fargo': require('@/assets/images/institutions/wells-fargo.png'),
  citi: require('@/assets/images/institutions/citi.png'),
  'capital-one': require('@/assets/images/institutions/capital-one.png'),
  discover: require('@/assets/images/institutions/discover.png'),
  fidelity: require('@/assets/images/institutions/fidelity.png'),
  schwab: require('@/assets/images/institutions/schwab.png'),
  vanguard: require('@/assets/images/institutions/vanguard.png'),
  empower: require('@/assets/images/institutions/empower.png'),
  'apple-card-web': require('@/assets/images/institutions/apple-card-web.png'),
  ally: require('@/assets/images/institutions/ally.png'),
  sofi: require('@/assets/images/institutions/sofi.png'),
  'us-bank': require('@/assets/images/institutions/us-bank.png'),
  'navy-federal': require('@/assets/images/institutions/navy-federal.png'),
  ibkr: require('@/assets/images/institutions/ibkr.png'),
  robinhood: require('@/assets/images/institutions/robinhood.png'),
  etrade: require('@/assets/images/institutions/etrade.png'),
  wealthfront: require('@/assets/images/institutions/wealthfront.png'),
  usaa: require('@/assets/images/institutions/usaa.png'),
  pnc: require('@/assets/images/institutions/pnc.png'),
  'td-bank': require('@/assets/images/institutions/td-bank.png'),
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
];

/**
 * Resolves a recipe ID or freeform institution name (from accounts, connections, OFX presets, or
 * search rows) to its bundled official logo key, or `null` for unlisted custom institutions.
 */
export function resolveInstitutionLogoKey(nameOrId?: string | null): InstitutionLogoKey | null {
  if (!nameOrId) return null;
  const trimmed = nameOrId.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed in INSTITUTION_LOGOS) return trimmed as InstitutionLogoKey;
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
  const radius = Math.round(size * 0.24);
  return (
    <View
      style={[
        styles.frame,
        {
          width: size,
          height: size,
          borderRadius: radius,
          borderColor,
        },
      ]}>
      <Image source={INSTITUTION_LOGOS[logoKey]} contentFit="cover" style={styles.image} />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  image: {
    width: '100%',
    height: '100%',
  },
});
