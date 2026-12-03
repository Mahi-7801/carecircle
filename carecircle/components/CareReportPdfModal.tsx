import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { DateField } from './DateTimePickers';
import { Button, ModalSheet, T } from './ui';
import { errorMessage } from '../lib/api';
import { addDays, formatDate, todayISO, toDate } from '../lib/format';
import { useLang } from '../lib/lang';
import { downloadCareReportPdf, type ReportSectionScope } from '../lib/reportPdf';
import { colors, spacing } from '../lib/theme';

type PresetId = 'selected' | 'week' | 'lastMonth' | 'thisMonth' | 'custom';

function datesForPreset(id: Exclude<PresetId, 'custom'>, baseDate: string): { start: string; end: string } {
  const today = todayISO();
  if (id === 'selected') return { start: baseDate, end: baseDate };
  if (id === 'week') return { start: todayISO(addDays(toDate(today), -6)), end: today };
  if (id === 'lastMonth') return { start: todayISO(addDays(toDate(today), -29)), end: today };
  const nowD = toDate(today);
  return {
    start: `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}-01`,
    end: today,
  };
}

function CareReportPdfBody({
  onClose,
  familyId,
  familyName,
  baseDate,
  initialSection,
  initialPreset,
  onDownloaded,
}: {
  onClose: () => void;
  familyId: number | null | undefined;
  familyName?: string | null;
  baseDate: string;
  initialSection: ReportSectionScope;
  initialPreset: Exclude<PresetId, 'custom'>;
  onDownloaded?: (message: string) => void;
}) {
  const { t } = useLang();
  const initialRange = datesForPreset(initialPreset, baseDate);

  const [section, setSection] = useState<ReportSectionScope>(initialSection);
  const [preset, setPreset] = useState<PresetId>(initialPreset);
  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const applyPreset = (id: Exclude<PresetId, 'custom'>) => {
    const next = datesForPreset(id, baseDate);
    setPreset(id);
    setStartDate(next.start);
    setEndDate(next.end);
    setErr(null);
  };

  const handleDownload = async () => {
    if (!familyId || busy) return;
    if (startDate > endDate) {
      setErr(t('report.invalidDateOrder'));
      return;
    }
    const startMs = toDate(startDate).getTime();
    const endMs = toDate(endDate).getTime();
    const spanDays = Math.round((endMs - startMs) / 86_400_000) + 1;
    if (spanDays > 62) {
      setErr(t('report.maxRangeDays'));
      return;
    }

    setBusy(true);
    setErr(null);
    try {
      await downloadCareReportPdf({
        familyId,
        familyName: familyName ?? undefined,
        startDate,
        endDate,
        section,
      });
      onDownloaded?.(t('home.pdfSaved'));
      onClose();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const presets: { id: Exclude<PresetId, 'custom'>; label: string }[] = [
    { id: 'selected', label: baseDate === todayISO() ? t('common.today') : formatDate(baseDate) },
    { id: 'week', label: t('report.last7Days') },
    { id: 'lastMonth', label: t('report.lastMonth') },
    { id: 'thisMonth', label: t('report.thisMonth') },
  ];

  return (
    <>
      <T size="xs" semibold color={colors.textMuted} style={styles.sectionLabel}>
        {t('report.typeLabel')}
      </T>
      <View style={styles.typeRow}>
        <Pressable
          onPress={() => setSection('full')}
          style={[styles.typeCard, section === 'full' && styles.typeCardActive]}
        >
          <Ionicons name="document-text" size={18} color={section === 'full' ? colors.white : colors.primary} />
          <T size="xs" bold color={section === 'full' ? colors.white : colors.text} numberOfLines={1} style={{ flexShrink: 1 }}>
            {t('home.dailyReport')}
          </T>
        </Pressable>

        <Pressable
          onPress={() => setSection('attention')}
          style={[styles.typeCard, section === 'attention' && styles.typeCardDanger]}
        >
          <Ionicons name="warning" size={18} color={section === 'attention' ? colors.white : colors.danger} />
          <T size="xs" bold color={section === 'attention' ? colors.white : colors.text} numberOfLines={1} style={{ flexShrink: 1 }}>
            {t('home.needsAttention')}
          </T>
        </Pressable>
      </View>

      <T size="xs" semibold color={colors.textMuted} style={[styles.sectionLabel, { marginTop: spacing.md }]}>
        {t('report.quickRange')}
      </T>
      <View style={styles.presetWrap}>
        {presets.map((p) => {
          const active = preset === p.id;
          return (
            <Pressable
              key={p.id}
              onPress={() => applyPreset(p.id)}
              style={[styles.presetChip, active && styles.presetChipActive]}
            >
              <T size="xs" bold color={active ? colors.white : colors.textSecondary}>{p.label}</T>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.datesPair}>
        <View style={{ flex: 1, minWidth: 130 }}>
          <DateField
            label={t('report.startDate')}
            value={startDate}
            onChange={(v) => {
              setPreset('custom');
              setStartDate(v);
              setErr(null);
            }}
          />
        </View>
        <View style={{ flex: 1, minWidth: 130 }}>
          <DateField
            label={t('report.endDate')}
            value={endDate}
            onChange={(v) => {
              setPreset('custom');
              setEndDate(v);
              setErr(null);
            }}
          />
        </View>
      </View>

      <View style={styles.previewStrip}>
        <Ionicons name="calendar-outline" size={15} color={colors.primaryDark} />
        <T size="xs" semibold color={colors.primaryDark} style={{ flex: 1, minWidth: 0 }}>
          {startDate === endDate
            ? formatDate(startDate)
            : `${formatDate(startDate)} → ${formatDate(endDate)}`}
        </T>
      </View>

      {err && (
        <View style={styles.errorBox}>
          <T size="xs" bold color={colors.dangerDark}>{err}</T>
        </View>
      )}

      <View style={styles.footerBtns}>
        <Button title={t('common.cancel')} variant="outline" onPress={onClose} style={{ flex: 1 }} />
        <Button
          title={busy ? t('home.downloadingPdf') : t('home.downloadPdf')}
          icon="download-outline"
          loading={busy}
          disabled={!familyId || busy}
          onPress={() => void handleDownload()}
          style={{ flex: 1 }}
        />
      </View>
    </>
  );
}

export function CareReportPdfModal({
  visible,
  onClose,
  familyId,
  familyName,
  defaultDate,
  initialSection = 'full',
  initialPreset,
  onDownloaded,
}: {
  visible: boolean;
  onClose: () => void;
  familyId: number | null | undefined;
  familyName?: string | null;
  defaultDate?: string;
  initialSection?: ReportSectionScope;
  initialPreset?: Exclude<PresetId, 'custom'>;
  onDownloaded?: (message: string) => void;
}) {
  const { t } = useLang();
  const baseDate = defaultDate && /^\d{4}-\d{2}-\d{2}$/.test(defaultDate) ? defaultDate : todayISO();
  const resolvedPreset = initialPreset ?? (initialSection === 'attention' ? 'lastMonth' : 'selected');

  return (
    <ModalSheet visible={visible} onClose={onClose} title={t('report.customTitle')}>
      {visible ? (
        <CareReportPdfBody
          key={`${initialSection}:${resolvedPreset}:${baseDate}`}
          onClose={onClose}
          familyId={familyId}
          familyName={familyName}
          baseDate={baseDate}
          initialSection={initialSection}
          initialPreset={resolvedPreset}
          onDownloaded={onDownloaded}
        />
      ) : null}
    </ModalSheet>
  );
}

const styles = StyleSheet.create({
  sectionLabel: {
    marginBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  typeRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  typeCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  typeCardActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  typeCardDanger: {
    backgroundColor: colors.danger,
    borderColor: colors.danger,
  },
  presetWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginBottom: spacing.sm,
  },
  presetChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  presetChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  datesPair: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  previewStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primarySoft,
    borderRadius: 10,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    marginTop: spacing.xs,
  },
  errorBox: {
    marginTop: spacing.sm,
    backgroundColor: colors.dangerLight,
    borderRadius: 10,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  footerBtns: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
});
