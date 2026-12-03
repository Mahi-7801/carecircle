import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Banner, Loading, Screen, T } from './ui';
import { useAdminData } from '../lib/adminData';
import { useAuth } from '../lib/auth';
import { colors, shadowPrimary, spacing } from '../lib/theme';

export function AdminShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const { user, status, logout } = useAuth();
  const { width } = useWindowDimensions();
  const { loading, refreshing, refresh, toast, err, clearNotices, stats } = useAdminData();
  const isCompact = width < 460;

  if (status === 'loading' || (loading && !stats)) {
    return (
      <Screen>
        <Loading label="Loading Admin Panel..." />
      </Screen>
    );
  }

  return (
    <Screen
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void refresh(true)} tintColor={colors.primary} />
      }
    >
      <LinearGradient colors={['#1E1B4B', '#4C1D95', '#6D28D9']} style={styles.hero}>
        <View style={[styles.topRow, isCompact && styles.topRowCompact]}>
          <View style={styles.left}>
            <View style={styles.shield}>
              <Ionicons name="shield-checkmark" size={22} color={colors.white} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="lg" bold color={colors.white} numberOfLines={2}>
                {title}
              </T>
              <T size="xs" color="rgba(255,255,255,0.82)" numberOfLines={2}>
                {subtitle ?? user?.email ?? 'CareCircle Admin'}
              </T>
            </View>
          </View>
          <View style={[styles.btns, isCompact && styles.btnsCompact]}>
            <Pressable
              onPress={() => router.replace('/(tabs)/home')}
              style={({ pressed }) => [styles.appBtn, pressed && { opacity: 0.8 }]}
            >
              <Ionicons name="home-outline" size={14} color={colors.white} />
              <T size="xs" bold color={colors.white} numberOfLines={1}>App</T>
            </Pressable>
            <Pressable
              onPress={() => void refresh(true)}
              disabled={refreshing}
              style={({ pressed }) => [styles.reloadBtn, pressed && { opacity: 0.8 }]}
              accessibilityRole="button"
              accessibilityLabel="Reload admin data"
            >
              {refreshing ? (
                <ActivityIndicator size="small" color={colors.white} />
              ) : (
                <>
                  <Ionicons name="refresh" size={14} color={colors.white} />
                  <T size="xs" bold color={colors.white} numberOfLines={1}>Reload</T>
                </>
              )}
            </Pressable>
            <Pressable
              onPress={() => void logout().then(() => router.replace('/login'))}
              style={({ pressed }) => [styles.logoutBtn, pressed && { opacity: 0.8 }]}
            >
              <Ionicons name="log-out-outline" size={14} color={colors.white} />
              <T size="xs" bold color={colors.white} numberOfLines={1}>Logout</T>
            </Pressable>
          </View>
        </View>
      </LinearGradient>

      {toast && <Banner message={toast} tone="success" onDismiss={clearNotices} />}
      {err && <Banner message={err} tone="danger" onDismiss={clearNotices} />}

      {children}
      <View style={{ height: spacing.lg }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: {
    borderRadius: 20,
    padding: spacing.md + 2,
    marginBottom: spacing.md,
    overflow: 'hidden',
    ...shadowPrimary,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  topRowCompact: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: spacing.sm,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },
  shield: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  btns: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 7,
    maxWidth: '100%',
    flexShrink: 0,
  },
  btnsCompact: {
    width: '100%',
    justifyContent: 'flex-end',
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.14)',
  },
  appBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  reloadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.24)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    minHeight: 30,
    minWidth: 44,
    justifyContent: 'center',
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(220, 38, 38, 0.92)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
});
