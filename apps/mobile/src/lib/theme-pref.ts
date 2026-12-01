import { useSyncExternalStore } from 'react';

import { prefs } from './prefs';

export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'theme';

const parsePref = (v: string | null): ThemePref | null => (v === 'light' || v === 'dark' ? v : null);

// Light, dark, or follow the device; remembered across launches.
let chosen: ThemePref = parsePref(prefs.getSync(KEY)) ?? 'system';
let dirty = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
if (chosen === 'system') {
  void prefs.get(KEY).then((v) => {
    const saved = parsePref(v);
    if (!dirty && saved && saved !== chosen) {
      chosen = saved;
      emit();
    }
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ThemePref {
  return chosen;
}

function setThemePref(next: ThemePref) {
  dirty = true;
  if (next !== chosen) {
    chosen = next;
    emit();
  }
  void prefs.set(KEY, next);
}

export function useThemePref(): [ThemePref, (pref: ThemePref) => void] {
  const pref = useSyncExternalStore(subscribe, getSnapshot);
  return [pref, setThemePref];
}
