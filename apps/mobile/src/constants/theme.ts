import { Platform } from 'react-native';

export const Colors = {
  light: {
    text: '#0B0F14',
    background: '#ffffff',
    backgroundElement: '#F0F2F5',
    backgroundSelected: '#E0E3E8',
    textSecondary: '#60646C',
    tint: '#0B6E4F',
    positive: '#0B7A4B',
    warning: '#B25E09',
    danger: '#C62828',
  },
  dark: {
    text: '#ffffff',
    background: '#000000',
    backgroundElement: '#1B1D21',
    backgroundSelected: '#2E3135',
    textSecondary: '#B0B4BA',
    tint: '#4CC38A',
    positive: '#4CC38A',
    warning: '#F0A04B',
    danger: '#FF6B6B',
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: { sans: 'system-ui', mono: 'ui-monospace' },
  default: { sans: 'normal', mono: 'monospace' },
  web: { sans: 'system-ui, sans-serif', mono: 'ui-monospace, monospace' },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;
