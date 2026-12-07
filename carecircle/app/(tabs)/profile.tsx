import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, RefreshControl, StyleSheet, Switch, View } from 'react-native';

import { CareReportPdfModal } from '../../components/CareReportPdfModal';
import { HeartSoundControls } from '../../components/HeartSafetyModal';
import { ProfileAccountEditor } from '../../components/ProfileForm';
import { ActionRow, ActionTile, Avatar, Badge, Banner, Button, Card, ConfirmDialog, ModalSheet, RefreshIconButton, Screen, SectionTitle, T } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useBackgroundReminders } from '../../lib/backgroundReminders';
import { useBilling } from '../../lib/billing';
import { useEasyMode } from '../../lib/easy';
import { useFamily } from '../../lib/family';
import type { Lang } from '../../lib/i18n';
import { LANGUAGES, useLang } from '../../lib/lang';
import { usePowerSos } from '../../lib/powerSos';
import { uploadAndSyncAvatar } from '../../lib/profilePhoto';
import { useRealtime } from '../../lib/realtime';
import { isSosAlarmActive, stopSosAlarm, subscribeSosAlarm } from '../../lib/sounds';
import { colors, radius, shadowPrimary, spacing } from '../../lib/theme';

export default function ProfileScreen() {
  const { user, logout, patchUser, refreshUser } = useAuth();
  const { family, families, selectFamily, reload, patchMember } = useFamily();
  const { refreshInbox } = useRealtime();
  const { entitlement, openPlansModal, requireFeatureOrPrompt } = useBilling();
  const {
    volumeSosEnabled,
    setVolumeSosEnabled,
    sosBusy,
    triggerInstantSos,
    lastSosError,
  } = usePowerSos();
  const { t, lang, setLang } = useLang();
  const { ttsEnabled, setTtsEnabled, heartSafeMode, soundVolume } = useEasyMode();
  const {
    nativeSupported,
    bgEnabled,
    setBgRemindersEnabled,
    pairInfo,
    pairError,
    retryDevicePair,
    saveHeartSafetySettings,
    webNotificationPermission,
    requestWebNotificationPermission,
    androidHealth,
    triggerClosedAppTest,
    openExactAlarmSettings,
    openBatterySettings,
    openAppNotificationSettings,
    openFullScreenIntentSettings,
    openAutostartSettings,
  } = useBackgroundReminders();
  const [refreshing, setRefreshing] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [familyOpen, setFamilyOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [alarmPlaying, setAlarmPlaying] = useState(() => isSosAlarmActive());
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => subscribeSosAlarm(setAlarmPlaying), []);

  const syncProfile = useCallback(async (withSpinner = false) => {
    if (withSpinner) setRefreshing(true);
    try {
      await Promise.all([refreshUser().catch(() => { }), reload(true)]);
    } finally {
      setRefreshing(false);
    }
  }, [refreshUser, reload]);

  useFocusEffect(
    useCallback(() => {
      void syncProfile(false);
    }, [syncProfile])
  );

  const quickUploadPhoto = async () => {
    if (photoBusy) return;
    setErr(null);
    setToast(null);
    setPhotoBusy(true);
    try {
      const result = await uploadAndSyncAvatar(user?.avatarUrl, patchUser);
      if (result.status === 'updated') {
        patchMember(result.user.id, { avatarUrl: result.user.avatarUrl, fullName: result.user.fullName });
        void refreshInbox();
        setToast(t('profile.photoUpdated'));
      } else if (result.status === 'error') {
        setErr(t(result.messageKey));
      }
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleInstantSos = async () => {
    setErr(null);
    setToast(null);
    const ev = await triggerInstantSos('I need help!');
    if (ev) {
      setToast(
        ev.locationShared
          ? 'SOS voice alert & live GPS location sent to all family members!'
          : 'SOS siren & voice alert sent & "I need help" posted in Family Chat!',
      );
    } else if (lastSosError) {
      setErr(lastSosError);
    }
  };

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void syncProfile(true)} tintColor={colors.primary} />}>
      <View style={styles.topHeader}>
        <T size="xxl" bold>{t('profile.title')}</T>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <RefreshIconButton refreshing={refreshing} onPress={() => void syncProfile(true)} />
          <Button
            title={t('profile.editProfile')}
            size="sm"
            variant="outline"
            icon="create-outline"
            onPress={() => setEditOpen(true)}
          />
        </View>
      </View>

      {toast && <Banner message={toast} tone="success" onDismiss={() => setToast(null)} />}
      {(err || lastSosError) && <Banner message={err ?? lastSosError ?? ''} tone="danger" onDismiss={() => setErr(null)} />}

      {/* Profile Hero */}
      <LinearGradient colors={['#5B21B6', '#6D28D9', '#8B5CF6']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.heroCard}>
        <View style={styles.heroRow}>
          <Avatar
            name={user?.fullName ?? 'User'}
            uri={user?.avatarUrl}
            size={68}
            editable
            onPress={quickUploadPhoto}
          />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T size="xl" bold color={colors.white} numberOfLines={1}>
              {user?.fullName ?? 'User'}
            </T>
            <T size="sm" color="rgba(255,255,255,0.85)" numberOfLines={1}>
              {user?.email}
            </T>
            {user?.phone ? (
              <T size="xs" color="rgba(255,255,255,0.8)" style={{ marginTop: 2 }}>
                {user.phone}
              </T>
            ) : null}
          </View>
        </View>
        <View style={styles.heroBadgeRow}>
          <View style={styles.heroPill}>
            <Ionicons name="people" size={14} color={colors.white} />
            <T size="xs" bold color={colors.white}>{family?.name ?? t('home.noFamily')}</T>
          </View>
          <View style={styles.heroPill}>
            <Ionicons name="language" size={14} color={colors.white} />
            <T size="xs" bold color={colors.white}>{LANGUAGES.find((l) => l.code === lang)?.label ?? lang}</T>
          </View>
          <Pressable
            onPress={quickUploadPhoto}
            disabled={photoBusy}
            style={({ pressed }) => [styles.heroEditPill, pressed && { opacity: 0.8 }]}
          >
            <Ionicons name="camera" size={13} color={colors.primaryDark} />
            <T size="xs" bold color={colors.primaryDark}>
              {photoBusy ? t('common.loading') : user?.avatarUrl ? t('profile.changePhoto') : t('profile.uploadPhoto')}
            </T>
          </Pressable>
        </View>
      </LinearGradient>

      {/* Instant 1-Tap Emergency SOS Card (no multi-step navigation needed) */}
      <Card accent={colors.danger} style={{ backgroundColor: colors.dangerLight, marginTop: spacing.xs }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.xs }}>
          <View style={[styles.rowIcon, { backgroundColor: colors.danger }]}>
            <Ionicons name="alert-circle" size={22} color="#FFFFFF" />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T bold size="base" color={colors.dangerDark}>{t('sos.title')} · 1-Tap</T>
            <T size="xs" color="#7F1D1D">
              Rings SOS siren, sends urgent voice alert &amp; shares live GPS location with all family members.
            </T>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs }}>
          <Button
            title="SOS · I NEED HELP"
            variant="danger"
            icon="alert-circle"
            loading={sosBusy}
            disabled={sosBusy || !family?.id}
            onPress={() => void handleInstantSos()}
            style={{ flex: 1 }}
          />
          {alarmPlaying && (
            <Button
              title="Silence"
              variant="outline"
              icon="volume-mute"
              onPress={stopSosAlarm}
            />
          )}
        </View>
        <Pressable onPress={() => router.push('/sos')} style={{ alignSelf: 'flex-end', marginTop: 8 }}>
          <T size="xs" bold color={colors.dangerDark}>{t('sos.contacts')} &amp; {t('sos.history')} →</T>
        </Pressable>
      </Card>

      {user?.role === 'admin' && (
        <Card
          accent={colors.primary}
          style={{ marginTop: spacing.xs }}
          onPress={() => router.push('/(admin)/overview')}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <View style={[styles.rowIcon, { backgroundColor: colors.primaryLight }]}>
              <Ionicons name="shield-checkmark" size={20} color={colors.primary} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T bold size="base" color={colors.primaryDark} numberOfLines={1}>{t('admin.title')}</T>
              <T size="xs" color={colors.textMuted} numberOfLines={1}>{t('admin.openPanel')}</T>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.primary} />
          </View>
        </Card>
      )}

      <SectionTitle title={t('home.quickActions')} />
      <ActionRow>
        <ActionTile
          icon="settings"
          label={t('profile.settings')}
          subtitle={t('profile.account')}
          tone={colors.primary}
          bg={colors.primaryLight}
          onPress={() => router.push('/settings')}
        />
        <ActionTile
          icon="checkmark-circle"
          label={t('home.sc.checkin')}
          subtitle={t('home.sc.checkin.sub')}
          tone={colors.success}
          bg={colors.successLight}
          onPress={() => router.push('/checkin')}
        />
      </ActionRow>
      <ActionRow>
        <ActionTile
          icon="people"
          label={t('profile.switchFamily')}
          subtitle={family?.name ?? '-'}
          tone={colors.info}
          bg={colors.infoLight}
          onPress={() => setFamilyOpen(true)}
        />
        <ActionTile
          icon="alert-circle"
          label={t('home.sc.sos')}
          subtitle={t('sos.contacts')}
          tone={colors.danger}
          bg={colors.dangerLight}
          onPress={() => router.push('/sos')}
        />
      </ActionRow>

      <SectionTitle title={t('profile.preferences')} />
      <Card style={styles.groupCard}>
        {entitlement && entitlement.planStatus !== 'ADMIN' && (
          <>
            <Pressable onPress={() => openPlansModal()} style={styles.prefRow}>
              <View style={[styles.rowIcon, { backgroundColor: colors.primaryLight }]}>
                <Ionicons name="diamond-outline" size={20} color={colors.primary} />
              </View>
              <View style={styles.prefBody}>
                <T bold numberOfLines={1} style={styles.prefTitle}>{t('plans.title')}</T>
                <T size="xs" color={colors.textMuted} numberOfLines={1}>{entitlement.planName}</T>
              </View>
              <Badge
                label={
                  entitlement.planStatus === 'PAID'
                    ? t('plans.active')
                    : entitlement.planStatus === 'TRIAL'
                      ? t('plans.trial')
                      : t('plans.expired')
                }
                tone={
                  entitlement.planStatus === 'PAID'
                    ? 'success'
                    : entitlement.planStatus === 'TRIAL'
                      ? 'primary'
                      : 'danger'
                }
              />
              <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
            </Pressable>
            <View style={styles.divider} />
          </>
        )}
        <Pressable onPress={() => void setVolumeSosEnabled(!volumeSosEnabled)} style={styles.prefRow}>
          <View style={[styles.rowIcon, { backgroundColor: colors.dangerLight }]}>
            <Ionicons name="volume-high" size={20} color={colors.danger} />
          </View>
          <View style={styles.prefBody}>
            <T bold numberOfLines={2} style={styles.prefTitle}>Volume Button SOS (Hold 1s)</T>
          </View>
          <View style={styles.prefControl}>
            <Switch
              value={volumeSosEnabled}
              onValueChange={(v) => void setVolumeSosEnabled(v)}
              trackColor={{ false: colors.borderStrong, true: '#FCA5A5' }}
              thumbColor={volumeSosEnabled ? colors.danger : '#F3F4F6'}
            />
          </View>
        </Pressable>
        <View style={styles.divider} />
        <Pressable
          onPress={() => {
            if (!requireFeatureOrPrompt('voiceReminders', t('plans.lockedVoice'))) return;
            setTtsEnabled(!ttsEnabled);
          }}
          style={styles.prefRow}
        >
          <View style={[styles.rowIcon, { backgroundColor: colors.successLight }]}>
            <Ionicons name="volume-high-outline" size={20} color={colors.success} />
          </View>
          <View style={styles.prefBody}>
            <T bold numberOfLines={2} style={styles.prefTitle}>{t('profile.tts')}</T>
          </View>
          <View style={styles.prefControl}>
            <Switch
              value={ttsEnabled}
              onValueChange={(v) => {
                if (!requireFeatureOrPrompt('voiceReminders', t('plans.lockedVoice'))) return;
                setTtsEnabled(v);
              }}
              trackColor={{ false: colors.borderStrong, true: colors.primaryLight }}
              thumbColor={ttsEnabled ? colors.primary : '#F3F4F6'}
            />
          </View>
        </Pressable>
        <View style={styles.divider} />
        <Pressable
          onPress={() => {
            void setBgRemindersEnabled(!bgEnabled);
          }}
          style={styles.prefRow}
        >
          <View style={[styles.rowIcon, { backgroundColor: colors.primaryLight }]}>
            <Ionicons name="notifications-outline" size={20} color={colors.primary} />
          </View>
          <View style={styles.prefBody}>
            <T bold numberOfLines={2} style={styles.prefTitle}>{t('profile.bgReminders')}</T>
            {Boolean(pairInfo?.phoneCode) && (
              <T size="xs" semibold color={colors.primaryDark} style={{ marginTop: 2 }}>
                {`${t('heart.phoneCodeLabel')}: ${pairInfo?.phoneCode}`}
              </T>
            )}
          </View>
          <View style={styles.prefControl}>
            <Switch
              value={bgEnabled}
              onValueChange={(v) => {
                void setBgRemindersEnabled(v);
              }}
              trackColor={{ false: colors.borderStrong, true: colors.primaryLight }}
              thumbColor={bgEnabled ? colors.primary : '#F3F4F6'}
            />
          </View>
        </Pressable>
        <View style={styles.divider} />
        {Platform.OS === 'android' && (() => {
          const allReady = Boolean(
            nativeSupported &&
              bgEnabled &&
              androidHealth &&
              androidHealth.notificationsEnabled &&
              androidHealth.exactAlarmAllowed &&
              androidHealth.batteryOptimizationIgnored &&
              androidHealth.fullScreenIntentAllowed &&
              androidHealth.enabled &&
              androidHealth.hasToken,
          );
          const needsPairRetry =
            nativeSupported &&
            bgEnabled &&
            (!androidHealth || !androidHealth.hasToken || !androidHealth.enabled || Boolean(pairError));
          return (
            <>
              <View style={{ paddingVertical: spacing.md, gap: spacing.xs }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                  <View
                    style={[
                      styles.rowIcon,
                      { backgroundColor: allReady ? colors.successLight : colors.warningLight },
                    ]}
                  >
                    <Ionicons
                      name={allReady ? 'shield-checkmark' : 'shield-half-outline'}
                      size={20}
                      color={allReady ? colors.success : colors.warningDark}
                    />
                  </View>
                  <View style={styles.prefBody}>
                    <T bold numberOfLines={2} style={styles.prefTitle}>
                      {t('profile.androidProtectionTitle')}
                    </T>
                    <T
                      size="xs"
                      color={allReady ? colors.success : colors.warningDark}
                      style={{ marginTop: 2 }}
                    >
                      {!nativeSupported
                        ? t('profile.androidUpdateApk')
                        : !bgEnabled
                          ? t('profile.androidTurnOnBg')
                          : !androidHealth
                            ? t('profile.androidCheckingStatus')
                            : !androidHealth.enabled || !androidHealth.hasToken
                              ? `${t('profile.androidPairingWait')}${pairError ? ` (${pairError})` : ''}`
                              : allReady
                                ? t('profile.androidProtectionOk')
                                : t('profile.androidProtectionWarn')}
                    </T>
                    {nativeSupported && bgEnabled && (
                      <T size="xs" color={colors.textMuted} style={{ marginTop: 3 }}>
                        {androidHealth
                          ? `Service: ${androidHealth.serviceRunning ? (androidHealth.wsConnected ? 'Live WS (:reminders)' : 'Active (:reminders)') : 'Watchdog Idle'} · Token: ${androidHealth.hasToken ? 'Paired' : 'Missing'} · Poll: ${
                              androidHealth.lastPollAtMs > 0
                                ? `HTTP ${androidHealth.lastPollCode || 'ERR'}${androidHealth.lastPollError ? ` (${androidHealth.lastPollError})` : ''} (${Math.max(0, Math.round((Date.now() - androidHealth.lastPollAtMs) / 1000))}s ago)`
                                : 'Pending'
                            }`
                          : `Service: Checking · Token: ${pairInfo?.token ? 'Paired' : 'Pending'}`}
                      </T>
                    )}
                  </View>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: 4 }}>
                  {nativeSupported && !bgEnabled && (
                    <Button
                      title={t('profile.enableProtection')}
                      size="sm"
                      variant="outline"
                      icon="shield-checkmark-outline"
                      onPress={() => {
                        void setBgRemindersEnabled(true);
                      }}
                    />
                  )}
                  {needsPairRetry && (
                    <Button
                      title={t('profile.retryPairing')}
                      size="sm"
                      variant="outline"
                      icon="refresh-outline"
                      onPress={retryDevicePair}
                    />
                  )}
                  {nativeSupported && bgEnabled && androidHealth && !androidHealth.notificationsEnabled && (
                    <Button
                      title={t('profile.allowNotifications')}
                      size="sm"
                      variant="outline"
                      icon="notifications-outline"
                      onPress={openAppNotificationSettings}
                    />
                  )}
                  {nativeSupported && bgEnabled && androidHealth && !androidHealth.exactAlarmAllowed && (
                    <Button
                      title={t('profile.allowExactAlarms')}
                      size="sm"
                      variant="outline"
                      icon="alarm-outline"
                      onPress={openExactAlarmSettings}
                    />
                  )}
                  {nativeSupported && bgEnabled && androidHealth && !androidHealth.batteryOptimizationIgnored && (
                    <Button
                      title={t('profile.allowBatteryUnrestricted')}
                      size="sm"
                      variant="outline"
                      icon="battery-charging-outline"
                      onPress={openBatterySettings}
                    />
                  )}
                  {nativeSupported && bgEnabled && androidHealth && !androidHealth.fullScreenIntentAllowed && (
                    <Button
                      title={t('profile.allowLockscreenCalls')}
                      size="sm"
                      variant="outline"
                      icon="call-outline"
                      onPress={openFullScreenIntentSettings}
                    />
                  )}
                  {nativeSupported && bgEnabled && (
                    <>
                      <Button
                        title={t('profile.allowAutostart')}
                        size="sm"
                        variant="outline"
                        icon="rocket-outline"
                        onPress={openAutostartSettings}
                      />
                      <Button
                        title={t('profile.testClosedAppBtn')}
                        size="sm"
                        variant="outline"
                        icon="volume-high-outline"
                        onPress={async () => {
                          const ok = await triggerClosedAppTest();
                          if (ok) setToast(t('profile.testClosedAppScheduled'));
                        }}
                      />
                    </>
                  )}
                </View>
              </View>
              <View style={styles.divider} />
            </>
          );
        })()}
        <View style={{ padding: spacing.md }}>
          <HeartSoundControls
            heartSafeMode={heartSafeMode}
            soundVolume={soundVolume}
            onSave={async (next) => {
              try {
                await saveHeartSafetySettings(next);
                setToast(
                  next.soundVolume === 0
                    ? t('heart.savedVibrate')
                    : t('heart.savedSound', { pct: next.soundVolume }),
                );
              } catch (e) {
                setErr(errorMessage(e));
              }
            }}
          />
        </View>
        {webNotificationPermission === 'default' && (
          <>
            <View style={styles.divider} />
            <Pressable
              onPress={() => void requestWebNotificationPermission()}
              style={styles.prefRow}
            >
              <View style={[styles.rowIcon, { backgroundColor: colors.infoLight }]}>
                <Ionicons name="desktop-outline" size={20} color={colors.info} />
              </View>
              <View style={styles.prefBody}>
                <T bold numberOfLines={2} color={colors.primaryDark} style={styles.prefTitle}>
                  {t('profile.bgWebPopup')}
                </T>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
            </Pressable>
          </>
        )}
        <View style={styles.divider} />
        <Pressable
          onPress={() => {
            if (!requireFeatureOrPrompt('pdfExport', t('plans.lockedPdf'))) return;
            setReportOpen(true);
          }}
          style={styles.prefRow}
        >
          <View style={[styles.rowIcon, { backgroundColor: colors.primaryLight }]}>
            <Ionicons name="document-text-outline" size={20} color={colors.primary} />
          </View>
          <View style={styles.prefBody}>
            <T bold numberOfLines={1} style={styles.prefTitle}>{t('profile.careReportsPdf')}</T>
          </View>
          <Badge label="PDF" tone="primary" />
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </Pressable>
        <View style={styles.divider} />
        <Pressable
          onPress={() => {
            if (!requireFeatureOrPrompt('languageSwitch', t('plans.lockedLang'))) return;
            setLangOpen(true);
          }}
          style={styles.prefRow}
        >
          <View style={[styles.rowIcon, { backgroundColor: colors.infoLight }]}>
            <Ionicons name="globe-outline" size={20} color={colors.info} />
          </View>
          <View style={styles.prefBody}>
            <T bold numberOfLines={1} style={styles.prefTitle}>{t('profile.language')}</T>
          </View>
          <Badge label={LANGUAGES.find((l) => l.code === lang)?.label ?? lang} tone="info" />
        </Pressable>
      </Card>

      <View style={{ marginTop: spacing.md }}>
        <Button title={t('profile.logout')} variant="danger" icon="log-out-outline" onPress={() => setLogoutOpen(true)} full />
      </View>
      <View style={{ height: spacing.xl }} />

      {/* Language modal */}
      <ModalSheet visible={langOpen} onClose={() => setLangOpen(false)} title={t('profile.language')}>
        {LANGUAGES.map((l) => {
          const active = l.code === lang;
          return (
            <Pressable
              key={l.code}
              onPress={() => {
                if (!requireFeatureOrPrompt('languageSwitch', t('plans.lockedLang'))) return;
                setLang(l.code as Lang);
                setLangOpen(false);
              }}
              style={[styles.modalItem, active && styles.modalItemActive]}
            >
              <T bold={active} color={active ? colors.primary : colors.text}>
                {l.label}
              </T>
              {active && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
            </Pressable>
          );
        })}
        <Button title={t('common.close')} variant="secondary" onPress={() => setLangOpen(false)} full style={{ marginTop: spacing.md }} />
      </ModalSheet>

      {/* Family modal */}
      <ModalSheet visible={familyOpen} onClose={() => setFamilyOpen(false)} title={t('profile.switchFamily')}>
        {families.map((f) => {
          const active = f.id === family?.id;
          return (
            <Pressable
              key={f.id}
              onPress={() => {
                void selectFamily(f.id);
                setFamilyOpen(false);
              }}
              style={[styles.modalItem, active && styles.modalItemActive]}
            >
              <T bold={active} color={active ? colors.primary : colors.text}>
                {f.name}
              </T>
              {active && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
            </Pressable>
          );
        })}
        <Button title={t('common.close')} variant="secondary" onPress={() => setFamilyOpen(false)} full style={{ marginTop: spacing.md }} />
      </ModalSheet>

      {/* Edit profile modal */}
      <ModalSheet visible={editOpen} onClose={() => setEditOpen(false)} title={t('profile.editProfile')}>
        {editOpen ? (
          <ProfileAccountEditor
            onSaved={() => {
              setToast(t('common.saved'));
              setEditOpen(false);
            }}
          />
        ) : null}
      </ModalSheet>

      <CareReportPdfModal
        visible={reportOpen}
        onClose={() => setReportOpen(false)}
        familyId={family?.id}
        familyName={family?.name}
        onDownloaded={(msg) => setToast(msg)}
      />

      <ConfirmDialog
        visible={logoutOpen}
        title={t('profile.logout')}
        message={t('profile.logoutConfirm')}
        danger
        onConfirm={async () => {
          setLogoutOpen(false);
          await logout();
          router.replace('/login');
        }}
        onCancel={() => setLogoutOpen(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  topHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  heroCard: {
    borderRadius: radius + 4,
    padding: spacing.lg,
    marginBottom: spacing.sm,
    ...shadowPrimary,
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  heroBadgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.2)',
  },
  heroPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  heroEditPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.white,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  groupCard: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  prefBody: {
    flex: 1,
    minWidth: 0,
  },
  prefTitle: {
    flexShrink: 1,
  },
  prefControl: {
    flexShrink: 0,
    marginLeft: spacing.xs,
  },
  rowIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
  },
  modalItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: 12,
    marginBottom: 4,
  },
  modalItemActive: {
    backgroundColor: colors.primarySoft,
  },
});
