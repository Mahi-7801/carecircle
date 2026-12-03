import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { T } from './ui';
import { useLang } from '../lib/lang';
import { colors, radius } from '../lib/theme';

/** Type-safe gradient tone for feature screen headers. */
export type FeatureTone = 'purple' | 'green' | 'red' | 'blue' | 'orange' | 'teal';

const TONES: Record<FeatureTone, { from: string; to: string; soft: string; ink: string }> = {
  purple: { from: '#6D28D9', to: '#A78BFA', soft: colors.primaryLight, ink: colors.primary },
  green: { from: '#047857', to: '#34D399', soft: colors.successLight, ink: colors.success },
  red: { from: '#B91C1C', to: '#F87171', soft: colors.dangerLight, ink: colors.danger },
  blue: { from: '#1D4ED8', to: '#60A5FA', soft: colors.infoLight, ink: colors.info },
  orange: { from: '#B45309', to: '#FBBF24', soft: colors.warningLight, ink: colors.warning },
  teal: { from: '#0F766E', to: '#2DD4BF', soft: '#CCFBF1', ink: '#0F766E' },
};

export function FeatureHeader({
  title,
  subtitle,
  icon,
  tone = 'purple',
  back = true,
  action,
  onRefresh,
  refreshing = false,
}: {
  title: string;
  subtitle?: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  tone?: FeatureTone;
  back?: boolean;
  action?: { label: string; icon?: React.ComponentProps<typeof Ionicons>['name']; onPress: () => void };
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const c = TONES[tone];
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/home');
  };
  return (
    <LinearGradient colors={[c.from, c.to]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.header}>
      <View style={styles.orb1} />
      <View style={styles.orb2} />
      <View style={styles.headerTop}>
        {back && (
          <Pressable
            onPress={goBack}
            hitSlop={10}
            android_ripple={{ color: 'rgba(255,255,255,0.22)' }}
            style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.78 }]}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Ionicons name="arrow-back" size={20} color={colors.white} />
          </Pressable>
        )}
        <View style={[styles.iconBox, { width: 42, height: 42 }]}>
          <Ionicons name={icon} size={21} color={colors.white} />
        </View>
        <View style={styles.headerText}>
          <T size="md" bold color={colors.white} numberOfLines={2}>{title}</T>
          {subtitle && <T size="xs" color="rgba(255,255,255,0.9)" numberOfLines={2}>{subtitle}</T>}
        </View>
        {onRefresh && (
          <Pressable
            onPress={onRefresh}
            disabled={refreshing}
            hitSlop={10}
            android_ripple={{ color: 'rgba(255,255,255,0.22)' }}
            style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.78 }]}
            accessibilityRole="button"
            accessibilityLabel="Refresh"
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={colors.white} />
            ) : (
              <Ionicons name="refresh" size={18} color={colors.white} />
            )}
          </Pressable>
        )}
      </View>
      {action && (
        <Pressable
          onPress={action.onPress}
          android_ripple={{ color: 'rgba(109, 40, 217, 0.14)' }}
          style={({ pressed }) => [styles.action, pressed && { opacity: 0.86 }]}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={action.label}
        >
          {action.icon && <Ionicons name={action.icon} size={16} color={c.from} style={{ marginRight: 5 }} />}
          <T size="xs" bold color={c.from} numberOfLines={1}>{action.label}</T>
        </Pressable>
      )}
    </LinearGradient>
  );
}

export function SectionCard({
  title,
  children,
  tone,
  action,
}: {
  title: string;
  children: React.ReactNode;
  tone?: FeatureTone;
  action?: { label: string; onPress: () => void };
}) {
  const { t } = useLang();
  const c = tone ? TONES[tone] : null;
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        {c && <View style={[styles.dot, { backgroundColor: c.ink }]} />}
        <T size="md" bold style={{ flex: 1 }} numberOfLines={1}>{title}</T>
        {action && <Pressable onPress={action.onPress} hitSlop={8}><T size="xs" color={colors.primary} bold>{action.label ?? t('home.viewAll')}</T></Pressable>}
      </View>
      <View style={styles.sectionBody}>{children}</View>
    </View>
  );
}

export function InfoRow({
  icon,
  label,
  value,
  tone,
}: {
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  value: React.ReactNode;
  tone?: FeatureTone;
}) {
  const c = tone ? TONES[tone] : TONES.purple;
  return (
    <View style={styles.row}>
      <View style={[styles.rowIcon, { backgroundColor: c.soft }]}>
        <Ionicons name={icon ?? 'ellipse'} size={17} color={c.ink} />
      </View>
      <T size="sm" color={colors.textMuted} style={styles.rowLabel} numberOfLines={2}>{label}</T>
      <View style={styles.rowValue}>
        {typeof value === 'string' ? (
          <T size="sm" bold align="right" numberOfLines={4} style={styles.rowValueText}>
            {value}
          </T>
        ) : (
          value
        )}
      </View>
    </View>
  );
}

export function EmptyCard({ icon, title, subtitle }: { icon: React.ComponentProps<typeof Ionicons>['name']; title: string; subtitle?: string }) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}><Ionicons name={icon} size={30} color={colors.primary} /></View>
      <T bold align="center">{title}</T>
      {subtitle && <T size="sm" color={colors.textMuted} align="center" style={{ marginTop: 4 }}>{subtitle}</T>}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
    overflow: 'hidden',
  },
  headerTop: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  orb1: { position: 'absolute', width: 150, height: 150, borderRadius: 75, backgroundColor: 'rgba(255,255,255,0.09)', top: -70, right: -30 },
  orb2: { position: 'absolute', width: 100, height: 100, borderRadius: 50, backgroundColor: 'rgba(255,255,255,0.07)', bottom: -50, left: 20 },
  iconBox: { borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.2)', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', flexShrink: 0 },
  headerText: { flex: 1, minWidth: 0, gap: 1 },
  action: {
    alignSelf: 'flex-start',
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '100%',
    backgroundColor: colors.white,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
    minHeight: 34,
  },
  section: { marginTop: 20 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10, paddingHorizontal: 2 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  sectionBody: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border, minWidth: 0 },
  rowIcon: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  rowLabel: { flex: 0.9, minWidth: 0 },
  rowValue: { flex: 1.3, minWidth: 0, alignItems: 'flex-end' },
  rowValueText: { width: '100%' },
  empty: { alignItems: 'center', justifyContent: 'center', padding: 30, backgroundColor: colors.card, borderRadius: radius, gap: 8 },
  emptyIcon: { width: 56, height: 56, borderRadius: 18, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
});
