import { StyleSheet, View } from 'react-native';

import {
  InstitutionBrandLogo,
  resolveInstitutionLogoKey,
} from '@/components/accounts/institution-logos';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { AccentColors, type Accent } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';

const ACCENTS = Object.keys(AccentColors.light) as Accent[];

/** The same institution always gets the same fallback color. */
function accentFor(name: string): Accent {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return ACCENTS[Math.abs(hash) % ACCENTS.length]!;
}

/**
 * Renders the institution's bundled vector brand logo when recognized, or a crisp rounded tile
 * with its initial (or `icon` when there is no institution name).
 */
export function InstitutionAvatar({
  name,
  recipeId,
  icon = 'wallet',
  size = 36,
}: {
  name: string | null;
  recipeId?: string | null;
  icon?: IconName;
  size?: number;
}) {
  const theme = useTheme();
  const accent = useAccents()[name ? accentFor(name) : 'blue'];
  const logoKey = resolveInstitutionLogoKey(recipeId) ?? resolveInstitutionLogoKey(name);

  if (logoKey) {
    return (
      <View style={[styles.logoWrap, { width: size, height: size }]}>
        <InstitutionBrandLogo logoKey={logoKey} size={size} borderColor={theme.border} />
      </View>
    );
  }

  const radius = Math.round(size * 0.27);
  return (
    <View style={[styles.badge, { width: size, height: size, borderRadius: radius, backgroundColor: accent.bg }]}>
      {name ? (
        <ThemedText style={[styles.initial, { color: accent.fg, fontSize: size * 0.42 }]}>
          {name.trim()[0]?.toUpperCase()}
        </ThemedText>
      ) : (
        <Icon name={icon} size={size * 0.5} color={accent.fg} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  logoWrap: { flexShrink: 0 },
  badge: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  initial: { fontWeight: 700, lineHeight: undefined },
});
