import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { useLang } from '../lib/lang';
import { playSound, speakReminder, triggerGentleVibrate } from '../lib/sounds';
import { colors, radius, spacing } from '../lib/theme';
import { Button, ModalSheet, T } from './ui';

const VOLUME_PRESETS = [0, 20, 40, 60, 80, 100] as const;

export function HeartSoundControls({
  heartSafeMode,
  soundVolume,
  onSave,
  compact = false,
}: {
  heartSafeMode: boolean;
  soundVolume: number;
  onSave: (next: { heartSafeMode: boolean; soundVolume: number; markAnswered?: boolean }) => Promise<void> | void;
  compact?: boolean;
}) {
  const { t, lang } = useLang();
  const [saving, setSaving] = useState(false);

  const clampedVol = Math.max(0, Math.min(100, Math.round(soundVolume)));
  const vibrateOnly = clampedVol === 0;

  const applySetting = async (nextHeart: boolean, nextVol: number) => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave({ heartSafeMode: nextHeart, soundVolume: Math.max(0, Math.min(100, Math.round(nextVol))) });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = () => {
    if (vibrateOnly) {
      triggerGentleVibrate([0, 220, 140, 220]);
      return;
    }
    void playSound('alert');
    speakReminder(t('heart.testSpoken'), lang);
  };

  return (
    <View style={compact ? undefined : styles.controlsWrap}>
      <View style={styles.toggleRow}>
        <View style={[styles.iconBox, { backgroundColor: heartSafeMode ? colors.dangerLight : colors.primaryLight }]}>
          <Ionicons
            name={heartSafeMode ? 'heart' : 'volume-high-outline'}
            size={20}
            color={heartSafeMode ? colors.danger : colors.primary}
          />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T bold size="sm" color={colors.text}>
            {t('heart.modeTitle')}
          </T>
          <T size="xs" color={colors.textMuted} style={{ marginTop: 2, lineHeight: 16 }}>
            {t('heart.modeSub')}
          </T>
        </View>
        <Switch
          value={heartSafeMode}
          disabled={saving}
          onValueChange={(nextHeart) => {
            const nextVol = nextHeart ? 0 : clampedVol === 0 ? 100 : clampedVol;
            if (nextHeart) triggerGentleVibrate([0, 200, 120, 200]);
            void applySetting(nextHeart, nextVol);
          }}
          trackColor={{ false: colors.borderStrong, true: '#FCA5A5' }}
          thumbColor={heartSafeMode ? colors.danger : '#F3F4F6'}
        />
      </View>

      <View style={styles.volumeSection}>
        <View style={styles.volumeHeaderRow}>
          <T semibold size="sm" color={colors.text}>
            {t('heart.volumeTitle')}
          </T>
          <View style={[styles.volBadge, vibrateOnly && styles.volBadgeVibrate]}>
            <Ionicons
              name={vibrateOnly ? 'phone-portrait-outline' : 'volume-medium'}
              size={13}
              color={vibrateOnly ? colors.dangerDark : colors.primaryDark}
            />
            <T size="xs" bold color={vibrateOnly ? colors.dangerDark : colors.primaryDark}>
              {vibrateOnly ? t('heart.volumeVibrateOnly') : t('heart.volumeLevel', { pct: clampedVol })}
            </T>
          </View>
        </View>

        <T size="xs" color={colors.textMuted} style={{ marginTop: 2, lineHeight: 16 }}>
          {t('heart.volumeSub')}
        </T>

        <View style={styles.presetsRow}>
          <Pressable
            onPress={() => void applySetting(heartSafeMode, Math.max(0, clampedVol - 10))}
            disabled={saving || clampedVol <= 0}
            style={({ pressed }) => [styles.stepBtn, clampedVol <= 0 && styles.stepDisabled, pressed && { opacity: 0.7 }]}
          >
            <Ionicons name="remove" size={16} color={colors.text} />
          </Pressable>

          <View style={styles.presetPills}>
            {VOLUME_PRESETS.map((pct) => {
              const selected = Math.abs(clampedVol - pct) < 10 || clampedVol === pct;
              return (
                <Pressable
                  key={pct}
                  onPress={() => {
                    const nextHeart = pct === 0 ? true : heartSafeMode;
                    if (pct === 0) triggerGentleVibrate([0, 200, 120, 200]);
                    void applySetting(nextHeart, pct);
                  }}
                  style={({ pressed }) => [
                    styles.pctPill,
                    selected && (pct === 0 ? styles.pctPillDangerActive : styles.pctPillActive),
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <T
                    size="xs"
                    bold={selected}
                    color={selected ? colors.white : colors.textSecondary}
                  >
                    {pct === 0 ? 'Vibrate' : `${pct}%`}
                  </T>
                </Pressable>
              );
            })}
          </View>

          <Pressable
            onPress={() => void applySetting(heartSafeMode, Math.min(100, clampedVol + 10))}
            disabled={saving || clampedVol >= 100}
            style={({ pressed }) => [styles.stepBtn, clampedVol >= 100 && styles.stepDisabled, pressed && { opacity: 0.7 }]}
          >
            <Ionicons name="add" size={16} color={colors.text} />
          </Pressable>
        </View>

        <Pressable
          onPress={handleTest}
          style={({ pressed }) => [styles.testBtn, pressed && { opacity: 0.78 }]}
        >
          <Ionicons name={vibrateOnly ? 'pulse-outline' : 'volume-high-outline'} size={15} color={colors.primaryDark} />
          <T size="xs" bold color={colors.primaryDark}>
            {t('heart.testAlert')}
          </T>
        </Pressable>
      </View>
    </View>
  );
}

export function HeartSafetyModal({
  visible,
  initialHeartSafe,
  initialSoundVolume,
  onSave,
}: {
  visible: boolean;
  initialHeartSafe: boolean;
  initialSoundVolume: number;
  onSave: (next: { heartSafeMode: boolean; soundVolume: number; markAnswered: boolean }) => Promise<void>;
}) {
  const { t, lang } = useLang();
  const [draftVol, setDraftVol] = useState(initialSoundVolume || 100);
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);

  useEffect(() => {
    if (visible) {
      setDraftVol(initialHeartSafe ? 0 : initialSoundVolume > 0 ? initialSoundVolume : 100);
    }
  }, [visible, initialHeartSafe, initialSoundVolume]);

  const chooseYesVibrateOnly = async () => {
    if (busy) return;
    setBusy('yes');
    try {
      triggerGentleVibrate([0, 220, 140, 220]);
      await onSave({ heartSafeMode: true, soundVolume: 0, markAnswered: true });
    } finally {
      setBusy(null);
    }
  };

  const chooseNoWithVolume = async () => {
    if (busy) return;
    setBusy('no');
    try {
      const nextVol = Math.max(20, Math.min(100, Math.round(draftVol || 100)));
      await onSave({ heartSafeMode: false, soundVolume: nextVol, markAnswered: true });
    } finally {
      setBusy(null);
    }
  };

  return (
    <ModalSheet visible={visible} onClose={() => { /* keep visible until answered on first launch */ }} title={t('heart.promptTitle')}>
      <View style={styles.heroCard}>
        <View style={styles.heroHeart}>
          <Ionicons name="heart-circle" size={38} color={colors.danger} />
        </View>
        <T size="lg" bold align="center" color={colors.text} style={{ marginTop: spacing.xs }}>
          {t('heart.promptQuestion')}
        </T>
        <T size="sm" color={colors.textSecondary} align="center" style={{ marginTop: 6, lineHeight: 20 }}>
          {t('heart.promptDesc')}
        </T>
      </View>

      <View style={styles.actionsCol}>
        <Button
          title={t('heart.yesVibrate')}
          variant="danger"
          size="lg"
          icon="heart"
          loading={busy === 'yes'}
          disabled={Boolean(busy)}
          onPress={() => void chooseYesVibrateOnly()}
          full
        />

        <Button
          title={`${t('heart.noNormal')} (${draftVol}%)`}
          variant="primary"
          size="lg"
          icon="volume-high"
          loading={busy === 'no'}
          disabled={Boolean(busy)}
          onPress={() => void chooseNoWithVolume()}
          full
        />
      </View>

      <View style={styles.modalVolCard}>
        <T size="xs" bold color={colors.textMuted} style={{ marginBottom: 6 }}>
          {t('heart.volumeTitle')} ({draftVol === 0 ? t('heart.volumeVibrateOnly') : `${draftVol}%`})
        </T>
        <View style={styles.presetPills}>
          {VOLUME_PRESETS.map((pct) => {
            const active = draftVol === pct;
            return (
              <Pressable
                key={pct}
                onPress={() => {
                  setDraftVol(pct);
                  if (pct === 0) triggerGentleVibrate([0, 200, 120, 200]);
                }}
                style={({ pressed }) => [
                  styles.pctPill,
                  active && (pct === 0 ? styles.pctPillDangerActive : styles.pctPillActive),
                  pressed && { opacity: 0.8 },
                ]}
              >
                <T size="xs" bold={active} color={active ? colors.white : colors.textSecondary}>
                  {pct === 0 ? 'Vibrate' : `${pct}%`}
                </T>
              </Pressable>
            );
          })}
        </View>
        {draftVol > 0 && (
          <Pressable
            onPress={() => {
              void playSound('alert');
              speakReminder(t('heart.testSpoken'), lang);
            }}
            style={({ pressed }) => [styles.testBtn, { marginTop: spacing.sm }, pressed && { opacity: 0.78 }]}
          >
            <Ionicons name="volume-high-outline" size={14} color={colors.primaryDark} />
            <T size="xs" bold color={colors.primaryDark}>{t('heart.testAlert')}</T>
          </Pressable>
        )}
      </View>
    </ModalSheet>
  );
}

const styles = StyleSheet.create({
  controlsWrap: {
    gap: spacing.sm,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  volumeSection: {
    marginTop: spacing.xs,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  volumeHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs,
  },
  volBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primaryLight,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  volBadgeVibrate: {
    backgroundColor: colors.dangerLight,
  },
  presetsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: spacing.sm,
  },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepDisabled: {
    opacity: 0.4,
  },
  presetPills: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  pctPill: {
    flexGrow: 1,
    minWidth: 46,
    paddingVertical: 6,
    paddingHorizontal: 6,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: 'center',
  },
  pctPillActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  pctPillDangerActive: {
    backgroundColor: colors.danger,
    borderColor: colors.danger,
  },
  testBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: spacing.sm,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: radius,
    backgroundColor: colors.primaryLight,
    alignSelf: 'flex-start',
  },
  heroCard: {
    backgroundColor: '#FFF1F2',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#FECDD3',
    padding: spacing.md,
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  heroHeart: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionsCol: {
    gap: spacing.sm,
  },
  modalVolCard: {
    marginTop: spacing.md,
    padding: spacing.sm,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
});
