import { useSyncExternalStore } from 'react';
import { Appearance, Platform } from 'react-native';

import { useThemePref } from '@/lib/theme-pref';

export type ResolvedColorScheme = 'light' | 'dark';

const listeners = new Set<() => void>();
const mediaQuery =
  Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

function readSystemScheme(): ResolvedColorScheme {
  if (Platform.OS === 'web') return mediaQuery?.matches ? 'dark' : 'light';
  return Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
}

let systemScheme: ResolvedColorScheme = readSystemScheme();

function notifySystemScheme(next: ResolvedColorScheme) {
  if (next === systemScheme) return;
  systemScheme = next;
  listeners.forEach((l) => l());
}

function syncSystemScheme() {
  notifySystemScheme(readSystemScheme());
}

if (Platform.OS === 'web') {
  if (mediaQuery) {
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', syncSystemScheme);
    } else if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(syncSystemScheme);
    }
  }
  if (typeof window !== 'undefined') window.addEventListener('focus', syncSystemScheme);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', syncSystemScheme);
} else {
  Appearance.addChangeListener(({ colorScheme }) => {
    notifySystemScheme(colorScheme === 'dark' ? 'dark' : 'light');
  });
}

function subscribeSystem(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSystemSnapshot(): ResolvedColorScheme {
  return systemScheme;
}

/** The scheme to draw in: the user's choice, or the device's when they follow it. */
export function useColorScheme(): ResolvedColorScheme {
  const system = useSyncExternalStore(subscribeSystem, getSystemSnapshot);
  const [pref] = useThemePref();
  return pref === 'system' ? system : pref;
}
