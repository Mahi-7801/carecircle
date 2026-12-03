import type { ViewStyle } from 'react-native';

/**
 * CareCircle design tokens — refined violet / crisp white, elderly friendly.
 */
export const colors = {
  primary: '#6D28D9',
  primaryBright: '#7C3AED',
  primaryDark: '#4C1D95',
  primaryLight: '#EDE9FE',
  primarySoft: '#F5F3FF',
  primaryBorder: '#DDD6FE',

  bg: '#F4F3FA',
  card: '#FFFFFF',
  surface: '#FAF9FE',

  text: '#111827',
  textSecondary: '#374151',
  textMuted: '#6B7280',

  success: '#059669',
  successLight: '#D1FAE5',
  successDark: '#065F46',

  warning: '#D97706',
  warningLight: '#FEF3C7',
  warningDark: '#92400E',

  danger: '#DC2626',
  dangerLight: '#FEE2E2',
  dangerDark: '#991B1B',

  info: '#2563EB',
  infoLight: '#DBEAFE',
  infoDark: '#1E40AF',

  border: '#E6E4F0',
  borderStrong: '#D1CDE3',
  overlay: 'rgba(17, 24, 39, 0.55)',
  white: '#FFFFFF',
};

/** Main corner radius used across the app. */
export const radius = 18;

export const radii = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 999,
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
};

/** Font sizes (base for easy mode scaling happens in components/ui T). */
export const font = {
  xs: 12,
  sm: 13,
  base: 15,
  md: 16,
  lg: 18,
  xl: 21,
  xxl: 24,
  hero: 30,
};

/** Subtle card elevation. */
export const shadow: ViewStyle = {
  shadowColor: '#3B0764',
  shadowOpacity: 0.06,
  shadowOffset: { width: 0, height: 3 },
  shadowRadius: 10,
  elevation: 2,
};

export const shadowStrong: ViewStyle = {
  shadowColor: '#3B0764',
  shadowOpacity: 0.14,
  shadowOffset: { width: 0, height: 6 },
  shadowRadius: 16,
  elevation: 6,
};

export const shadowPrimary: ViewStyle = {
  shadowColor: '#6D28D9',
  shadowOpacity: 0.25,
  shadowOffset: { width: 0, height: 4 },
  shadowRadius: 10,
  elevation: 4,
};

/** Minimum touch target for elderly-friendly buttons. */
export const MIN_TOUCH = 48;

/** Centered container width so desktop/web stays balanced instead of stretching ultra-wide. */
export const CONTENT_MAX_WIDTH = 720;
export const MODAL_MAX_WIDTH = 520;
