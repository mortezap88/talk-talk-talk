export type ThemePreference = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'dr-theme';

export function getStoredThemePreference(): ThemePreference {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') {
      return val;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'system';
}

export function resolveIsDark(pref: ThemePreference): boolean {
  if (pref === 'dark') return true;
  if (pref === 'light') return false;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return false;
}

export function applyThemePreference(pref: ThemePreference): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Ignore storage write errors
  }
  const isDark = resolveIsDark(pref);
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', isDark);
  }
  return isDark;
}
