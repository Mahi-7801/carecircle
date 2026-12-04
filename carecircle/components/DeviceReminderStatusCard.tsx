import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { useBackgroundReminders } from '../lib/backgroundReminders';
import { useLang } from '../lib/lang';
import { colors, radius, spacing } from '../lib/theme';
import { Badge, Card, T } from './ui';

/**
 * Displays paired background & logged-out reminder status on guest screens (Welcome / Login),
 * plus quick actions for Web desktop popup permission and single-tap device unpairing.
 */
export function DeviceReminderStatusCard() {
  const {
    ready,
    bgEnabled,
    pairInfo,
    upcomingItems,
    unpairOnDevice,
    webNotificationPermission,
    requestWebNotificationPermission,
  } = useBackgroundReminders();
  const { t } = useLang();

  if (!ready || !bgEnabled || !pairInfo?.token) return null;

  const canAskWebPopup = Platform.OS === 'web' && webNotificationPermission === 'default';
  const webPopupAllowed = Platform.OS === 'web' && webNotificationPermission === 'granted';

  return (
    <Card style={styles.card}>
      <View style={styles.topRow}>
        <View style={styles.iconBox}>
          <Ionicons name="notifications" size={18} color={colors.success} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.titleRow}>
            <T size="sm" bold color={colors.text} style={{ flexShrink: 1 }}>
              {t('login.bgActiveTitle')}
            </T>
            <Badge label={upcomingItems.length > 0 ? `${upcomingItems.length} due/24h` : 'LIVE'} tone="success" />
          </View>
          {Boolean(pairInfo.phoneCode) && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
              <View style={{ backgroundColor: '#DCFCE7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, borderWidth: 1, borderColor: '#86EFAC' }}>
                <T size="xs" bold color="#166534">{`${t('heart.phoneCodeLabel')}: ${pairInfo.phoneCode}`}</T>
              </View>
            </View>
          )}
          <T size="xs" color={colors.textMuted} style={{ marginTop: 4, lineHeight: 17 }}>
            {t('login.bgActiveDescCalls', {
              code: pairInfo.phoneCode ?? 'ACTIVE',
              family: pairInfo.familyName ?? t('common.appName'),
            })}
          </T>
        </View>
      </View>

      <View style={styles.actionsRow}>
        {canAskWebPopup && (
          <Pressable
            onPress={() => {
              void requestWebNotificationPermission();
            }}
            style={({ pressed }) => [styles.actionPill, styles.popupPill, pressed && { opacity: 0.78 }]}
          >
            <Ionicons name="notifications-outline" size={14} color={colors.primaryDark} />
            <T size="xs" bold color={colors.primaryDark}>
              {t('profile.bgWebPopup')}
            </T>
          </Pressable>
        )}
        {webPopupAllowed && (
          <View style={[styles.actionPill, styles.allowedPill]}>
            <Ionicons name="checkmark-circle" size={14} color={colors.success} />
            <T size="xs" bold color={colors.success}>
              {t('profile.bgWebPopupEnabled')}
            </T>
          </View>
        )}
        <Pressable
          onPress={() => {
            void unpairOnDevice();
          }}
          style={({ pressed }) => [styles.actionPill, styles.disablePill, pressed && { opacity: 0.75 }]}
        >
          <Ionicons name="power-outline" size={14} color={colors.danger} />
          <T size="xs" bold color={colors.danger}>
            {t('login.bgDisable')}
          </T>
        </Pressable>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: spacing.md,
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
    borderWidth: 1,
    borderRadius: radius,
    padding: spacing.md,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: colors.successLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    flexWrap: 'wrap',
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  popupPill: {
    backgroundColor: colors.primaryLight,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  allowedPill: {
    backgroundColor: colors.successLight,
  },
  disablePill: {
    backgroundColor: colors.dangerLight,
  },
});
