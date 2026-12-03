import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import React from 'react';
import { Image, Platform, StatusBar, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { T } from './ui';
import { useLang } from '../lib/lang';
import { colors, CONTENT_MAX_WIDTH, spacing } from '../lib/theme';

const CARE_CIRCLE_LOGO = require('../assets/images/icon.png') as number;

/** Purple branded header used on welcome, login, register and forgot screens. */
export function AuthHero({
  title,
  subtitle,
  compact = false,
}: {
  title?: string;
  subtitle?: string;
  compact?: boolean;
}) {
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const androidTop = Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) : 0;
  const topPad = Math.max(insets.top, androidTop, 20) + (compact ? 18 : 26);

  return (
    <LinearGradient
      colors={['#4C1D95', '#6D28D9', '#8B5CF6']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.hero, compact && styles.heroCompact, { paddingTop: topPad }]}
    >
      <StatusBar barStyle="light-content" />
      <View style={styles.blob1} />
      <View style={styles.blob2} />
      <View style={styles.blob3} />
      <View style={[styles.logo, compact && styles.logoCompact]}>
        <Image source={CARE_CIRCLE_LOGO} style={styles.logoImage} resizeMode="cover" />
      </View>
      <T size={compact ? 'xl' : 'xxl'} bold color={colors.white} style={styles.brand}>
        {t('common.appName')}
      </T>
      <T size="sm" color="rgba(255,255,255,0.92)" align="center" style={styles.tagline}>
        {title ?? t('common.tagline')}
      </T>
      {subtitle ? (
        <T size="xs" color="rgba(255,255,255,0.8)" align="center" style={styles.subtitle}>
          {subtitle}
        </T>
      ) : null}
    </LinearGradient>
  );
}

/** Soft decorative background used behind auth forms. */
export function AuthBackdrop({ children }: { children: React.ReactNode }) {
  return (
    <View style={styles.backdrop}>
      <View style={styles.bgBlob1} />
      <View style={styles.bgBlob2} />
      <View style={styles.backdropContent}>{children}</View>
    </View>
  );
}

export function FeatureRow({
  icon,
  label,
  detail,
  last = false,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  detail: string;
  last?: boolean;
}) {
  return (
    <View style={[styles.feature, !last && styles.featureBorder]}>
      <View style={styles.featureIcon}>
        <Ionicons name={icon} size={22} color={colors.primary} />
      </View>
      <View style={{ flex: 1 }}>
        <T bold>{label}</T>
        <T size="xs" color={colors.textMuted} numberOfLines={2} style={{ marginTop: 2 }}>
          {detail}
        </T>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    paddingBottom: 34,
    alignItems: 'center',
    borderBottomLeftRadius: 34,
    borderBottomRightRadius: 34,
    overflow: 'hidden',
  },
  heroCompact: { paddingBottom: 24, borderBottomLeftRadius: 28, borderBottomRightRadius: 28 },
  blob1: { position: 'absolute', width: 190, height: 190, borderRadius: 95, backgroundColor: 'rgba(255,255,255,0.08)', top: -70, left: -50 },
  blob2: { position: 'absolute', width: 150, height: 150, borderRadius: 75, backgroundColor: 'rgba(255,255,255,0.07)', bottom: -60, right: -30 },
  blob3: { position: 'absolute', width: 90, height: 90, borderRadius: 45, backgroundColor: 'rgba(255,255,255,0.06)', top: 40, right: 30 },
  logo: {
    width: 74,
    height: 74,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.42)',
    overflow: 'hidden',
  },
  logoCompact: { width: 60, height: 60, borderRadius: 18, marginBottom: spacing.sm },
  logoImage: { width: '100%', height: '100%' },
  brand: { marginBottom: 4 },
  tagline: { paddingHorizontal: spacing.xl },
  subtitle: { marginTop: 6, paddingHorizontal: spacing.xl },
  backdrop: { flex: 1, backgroundColor: colors.bg, overflow: 'hidden' },
  backdropContent: { flex: 1, width: '100%', maxWidth: CONTENT_MAX_WIDTH, alignSelf: 'center' },
  bgBlob1: { position: 'absolute', width: 240, height: 240, borderRadius: 120, backgroundColor: colors.primaryLight, top: -100, right: -80, opacity: 0.55 },
  bgBlob2: { position: 'absolute', width: 180, height: 180, borderRadius: 90, backgroundColor: colors.successLight, bottom: -70, left: -60, opacity: 0.45 },
  feature: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md },
  featureBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
  featureIcon: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
});
