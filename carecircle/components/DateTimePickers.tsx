import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { Button, T } from './ui';
import { formatDate, isValidDate, toDate, todayISO } from '../lib/format';
import { useLang } from '../lib/lang';
import { colors, MODAL_MAX_WIDTH, radius, shadowStrong, spacing } from '../lib/theme';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const DIAL_SIZE = 248;
const DIAL_CENTER = DIAL_SIZE / 2;
const DIAL_RADIUS = 92;
const NODE_SIZE = 40;
const CLOCK_HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const CLOCK_MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
const TIMER_PRESETS = [1, 2, 5, 15, 60];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseIsoParts(value?: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function parseTimeParts(value?: string): { hour24: number; minute: number } {
  const m = /^(\d{1,2}):(\d{2})/.exec((value ?? '').trim());
  if (!m) return { hour24: 8, minute: 0 };
  const h = Math.min(23, Math.max(0, Number(m[1])));
  const min = Math.min(59, Math.max(0, Number(m[2])));
  return { hour24: h, minute: min };
}

export function formatTime12Label(value?: string): string {
  const { hour24, minute } = parseTimeParts(value);
  const amPm = hour24 >= 12 ? 'PM' : 'AM';
  const h12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${h12}:${pad2(minute)} ${amPm}`;
}

function formatClockNowWithSec(d: Date): string {
  const h24 = d.getHours();
  const amPm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())} ${amPm}`;
}

function computeCountdownLabel(dateStr: string, hhmm: string, nowMs: number): string | null {
  const dp = parseIsoParts(dateStr);
  const tp = parseTimeParts(hhmm);
  if (!dp) return null;
  const target = new Date(dp.year, dp.month, dp.day, tp.hour24, tp.minute, 0, 0).getTime();
  const diffSec = Math.round((target - nowMs) / 1000);
  if (diffSec < -60) return null;
  if (diffSec <= 0) return 'Due now';
  if (diffSec < 60) return `in ${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `in ${mins}m ${pad2(secs)}s`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hrs < 48) return remMin > 0 ? `in ${hrs}h ${remMin}m` : `in ${hrs}h`;
  return null;
}

/** Compact live countdown timer badge showing how soon a scheduled time hits. */
export function LiveScheduleCountdown({ dateTime }: { dateTime?: string | null }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const datePart = useMemo(() => {
    const clean = String(dateTime ?? '').replace('T', ' ').trim();
    return clean.length >= 16 ? clean.slice(0, 10) : '';
  }, [dateTime]);
  const timePart = useMemo(() => {
    const clean = String(dateTime ?? '').replace('T', ' ').trim();
    return clean.length >= 16 ? clean.slice(11, 16) : '';
  }, [dateTime]);

  useEffect(() => {
    if (!datePart || !timePart) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [datePart, timePart]);

  const label = datePart && timePart ? computeCountdownLabel(datePart, timePart, nowMs) : null;
  if (!label) return null;
  const isDueNow = label === 'Due now';
  return (
    <View style={[styles.liveTimerBadge, isDueNow && styles.liveTimerBadgeDue]}>
      <Ionicons name="timer-outline" size={12} color={isDueNow ? '#B91C1C' : '#0F766E'} />
      <T size="xs" bold color={isDueNow ? '#B91C1C' : '#0F766E'}>
        {label}
      </T>
    </View>
  );
}

/* ----------------------------------------------------------- Calendar Picker */

/** Tappable date field that opens a visual Calendar month grid modal. */
export function DateField({
  label,
  value,
  placeholder = 'Select date',
  optional = false,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  optional?: boolean;
  onChange: (nextIso: string) => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);

  const initialParts = parseIsoParts(value) ?? parseIsoParts(todayISO())!;
  const [viewYear, setViewYear] = useState(initialParts.year);
  const [viewMonth, setViewMonth] = useState(initialParts.month);

  const openModal = () => {
    const p = parseIsoParts(value) ?? parseIsoParts(todayISO())!;
    setViewYear(p.year);
    setViewMonth(p.month);
    setOpen(true);
  };

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const calendarCells = useMemo(() => {
    const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: (number | null)[] = [];
    for (let i = 0; i < firstWeekday; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [viewYear, viewMonth]);

  const parsedValue = value && isValidDate(toDate(value)) ? formatDate(value) : '';
  const todayStr = todayISO();

  return (
    <View style={styles.fieldWrap}>
      <T size="sm" semibold color={colors.textSecondary} style={styles.fieldLabel}>
        {label}
      </T>
      <Pressable
        onPress={openModal}
        style={({ pressed }) => [styles.fieldBox, pressed && { opacity: 0.85 }]}
      >
        <Ionicons name="calendar-outline" size={18} color={colors.primary} />
        <T
          size="sm"
          bold={Boolean(parsedValue)}
          color={parsedValue ? colors.text : colors.textMuted}
          style={{ flex: 1 }}
          numberOfLines={1}
        >
          {parsedValue || placeholder}
        </T>
        {optional && Boolean(value) ? (
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onChange('');
            }}
            hitSlop={8}
            style={styles.clearBtn}
          >
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        ) : (
          <Ionicons name="chevron-down" size={16} color={colors.textMuted} />
        )}
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
          <View style={styles.sheetCard}>
            <View style={styles.calTopHeader}>
              <Pressable onPress={prevMonth} hitSlop={8} style={styles.navCircle}>
                <Ionicons name="chevron-back" size={18} color={colors.primaryDark} />
              </Pressable>
              <View style={{ alignItems: 'center' }}>
                <T size="md" bold>{MONTHS[viewMonth]} {viewYear}</T>
              </View>
              <Pressable onPress={nextMonth} hitSlop={8} style={styles.navCircle}>
                <Ionicons name="chevron-forward" size={18} color={colors.primaryDark} />
              </Pressable>
            </View>

            <View style={styles.weekdayRow}>
              {WEEKDAY_HEADERS.map((w) => (
                <View key={w} style={styles.weekdayCell}>
                  <T size="xs" bold color={colors.textMuted}>{w}</T>
                </View>
              ))}
            </View>

            <View style={styles.daysGrid}>
              {calendarCells.map((day, idx) => {
                if (!day) return <View key={`e-${idx}`} style={styles.dayCellWrap} />;
                const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(day)}`;
                const isSelected = iso === value;
                const isToday = iso === todayStr;
                return (
                  <View key={iso} style={styles.dayCellWrap}>
                    <Pressable
                      onPress={() => {
                        onChange(iso);
                        setOpen(false);
                      }}
                      style={[
                        styles.dayCell,
                        isToday && !isSelected && styles.dayCellToday,
                        isSelected && styles.dayCellSelected,
                      ]}
                    >
                      <T
                        size="sm"
                        bold={isSelected || isToday}
                        color={isSelected ? '#FFFFFF' : isToday ? colors.primaryDark : colors.text}
                      >
                        {day}
                      </T>
                    </Pressable>
                  </View>
                );
              })}
            </View>

            <View style={styles.footerRow}>
              <Button
                title={t('common.today')}
                variant="secondary"
                size="sm"
                onPress={() => {
                  onChange(todayStr);
                  setOpen(false);
                }}
              />
              <View style={{ flex: 1 }} />
              {optional && (
                <Button
                  title={t('common.none')}
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    onChange('');
                    setOpen(false);
                  }}
                />
              )}
              <Button title={t('common.cancel')} variant="outline" size="sm" onPress={() => setOpen(false)} />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

/* ----------------------------------------------------- Circular Clock Picker */

/** Tappable time field opening an interactive Circular Analog Clock Dial + Timer modal. */
export function TimeField({
  label,
  value,
  targetDate,
  onChange,
  onTimerDateChange,
}: {
  label: string;
  value: string;
  targetDate?: string;
  onChange: (nextHHMM: string) => void;
  onTimerDateChange?: (nextDateISO: string) => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'HOUR' | 'MINUTE'>('HOUR');
  const [hour12, setHour12] = useState(8);
  const [minute, setMinute] = useState(0);
  const [amPm, setAmPm] = useState<'AM' | 'PM'>('AM');
  const [nowDate, setNowDate] = useState(() => new Date());
  const [pendingTimerDate, setPendingTimerDate] = useState<string | null>(null);

  const effectiveDate = targetDate || todayISO();

  useEffect(() => {
    const id = setInterval(() => setNowDate(new Date()), open ? 1000 : 1000);
    return () => clearInterval(id);
  }, [open]);

  const openClock = () => {
    const { hour24, minute: m } = parseTimeParts(value);
    setNowDate(new Date());
    setAmPm(hour24 >= 12 ? 'PM' : 'AM');
    setHour12(hour24 % 12 === 0 ? 12 : hour24 % 12);
    setMinute(m);
    setPendingTimerDate(null);
    setMode('HOUR');
    setOpen(true);
  };

  const applyTimerMinutes = (addMin: number) => {
    const d = new Date(Date.now() + addMin * 60_000);
    const h24 = d.getHours();
    setAmPm(h24 >= 12 ? 'PM' : 'AM');
    setHour12(h24 % 12 === 0 ? 12 : h24 % 12);
    setMinute(d.getMinutes());
    setMode('MINUTE');
    const targetIso = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    setPendingTimerDate(targetIso);
  };

  const currentHHMM = () => {
    let h24 = hour12 % 12;
    if (amPm === 'PM') h24 += 12;
    return `${pad2(h24)}:${pad2(minute)}`;
  };

  const commitTime = () => {
    if (pendingTimerDate && onTimerDateChange) {
      onTimerDateChange(pendingTimerDate);
    }
    onChange(currentHHMM());
    setOpen(false);
  };

  const nudgeMinute = (delta: number) => {
    setMinute((curr) => (curr + delta + 60) % 60);
  };

  const handAngleDeg = mode === 'HOUR' ? (hour12 % 12) * 30 : minute * 6;
  const dialValues = mode === 'HOUR' ? CLOCK_HOURS : CLOCK_MINUTES;
  const fieldCountdown = computeCountdownLabel(effectiveDate, value, nowDate.getTime());
  const modalCountdown = computeCountdownLabel(pendingTimerDate ?? effectiveDate, currentHHMM(), nowDate.getTime());

  return (
    <View style={styles.fieldWrap}>
      <T size="sm" semibold color={colors.textSecondary} style={styles.fieldLabel}>
        {label}
      </T>
      <Pressable
        onPress={openClock}
        style={({ pressed }) => [styles.fieldBox, pressed && { opacity: 0.85 }]}
      >
        <Ionicons name="time-outline" size={18} color={colors.primary} />
        <T size="sm" bold color={colors.text} style={{ flex: 1 }}>
          {formatTime12Label(value)}
        </T>
        {fieldCountdown && (
          <View style={styles.liveTimerBadge}>
            <Ionicons name="timer-outline" size={12} color="#0F766E" />
            <T size="xs" bold color="#0F766E">{fieldCountdown}</T>
          </View>
        )}
        <View style={styles.clockBadgePill}>
          <Ionicons name="alarm-outline" size={13} color={colors.primaryDark} />
          <T size="xs" bold color={colors.primaryDark}>Clock</T>
        </View>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
          <View style={styles.sheetCard}>
            <View style={styles.liveNowPill}>
              <Ionicons name="time" size={14} color={colors.primaryDark} />
              <T size="xs" bold color={colors.primaryDark}>
                Now: {formatClockNowWithSec(nowDate)}
              </T>
              {modalCountdown && (
                <T size="xs" bold color="#0F766E">
                  · {modalCountdown}
                </T>
              )}
            </View>

            <T size="xs" bold color={colors.textMuted} align="center" style={{ marginTop: 6 }}>
              {mode === 'HOUR' ? 'Tap hour on clock circle or quick timer below' : 'Tap minute on clock circle'}
            </T>

            {/* Quick Timer Delay Chips -> moves the clock dial live */}
            <View style={styles.timerPresetRow}>
              <Pressable onPress={() => applyTimerMinutes(0)} style={styles.timerPresetChip}>
                <T size="xs" bold color={colors.primaryDark}>Now</T>
              </Pressable>
              {TIMER_PRESETS.map((m) => (
                <Pressable key={m} onPress={() => applyTimerMinutes(m)} style={styles.timerPresetChip}>
                  <T size="xs" bold color={colors.primaryDark}>+{m >= 60 ? '1h' : `${m}m`}</T>
                </Pressable>
              ))}
            </View>

            {/* Digital Readout + AM/PM */}
            <View style={styles.clockDigitalRow}>
              <Pressable
                onPress={() => setMode('HOUR')}
                style={[styles.digitBox, mode === 'HOUR' && styles.digitBoxActive]}
              >
                <T size="xxl" bold color={mode === 'HOUR' ? '#FFFFFF' : colors.primaryDark}>
                  {pad2(hour12)}
                </T>
              </Pressable>
              <T size="xxl" bold color={colors.textMuted} style={{ marginHorizontal: 4 }}>:</T>
              <Pressable
                onPress={() => setMode('MINUTE')}
                style={[styles.digitBox, mode === 'MINUTE' && styles.digitBoxActive]}
              >
                <T size="xxl" bold color={mode === 'MINUTE' ? '#FFFFFF' : colors.primaryDark}>
                  {pad2(minute)}
                </T>
              </Pressable>

              <View style={styles.amPmCol}>
                {(['AM', 'PM'] as const).map((period) => {
                  const active = amPm === period;
                  return (
                    <Pressable
                      key={period}
                      onPress={() => setAmPm(period)}
                      style={[styles.amPmBtn, active && styles.amPmBtnActive]}
                    >
                      <T size="xs" bold color={active ? '#FFFFFF' : colors.primaryDark}>{period}</T>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Circular Analog Clock Face */}
            <View style={styles.dialOuter}>
              <View style={styles.dialCircle}>
                {/* Rotating Clock Hand pointing cleanly from center */}
                <View
                  pointerEvents="none"
                  style={[styles.handLayer, { transform: [{ rotate: `${handAngleDeg}deg` }] }]}
                >
                  <View style={styles.handArm} />
                </View>

                {/* Center Pivot Dot */}
                <View pointerEvents="none" style={styles.centerDot} />

                {/* 12 Circular Dial Numbers */}
                {dialValues.map((val, idx) => {
                  const deg = idx * 30;
                  const rad = ((deg - 90) * Math.PI) / 180;
                  const left = DIAL_CENTER + DIAL_RADIUS * Math.cos(rad) - NODE_SIZE / 2;
                  const top = DIAL_CENTER + DIAL_RADIUS * Math.sin(rad) - NODE_SIZE / 2;
                  const isSelected = mode === 'HOUR' ? val === hour12 : val === minute;

                  return (
                    <Pressable
                      key={`${mode}-${val}`}
                      onPress={() => {
                        if (mode === 'HOUR') {
                          setHour12(val);
                          setMode('MINUTE');
                        } else {
                          setMinute(val);
                        }
                      }}
                      style={[
                        styles.dialNode,
                        { left, top },
                        isSelected && styles.dialNodeSelected,
                      ]}
                    >
                      <T
                        size={mode === 'HOUR' ? 'md' : 'sm'}
                        bold
                        color={isSelected ? '#FFFFFF' : colors.text}
                      >
                        {mode === 'HOUR' ? String(val) : pad2(val)}
                      </T>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Exact Minute Fine Controls */}
            <View style={styles.fineMinuteRow}>
              <Pressable onPress={() => nudgeMinute(-1)} style={styles.nudgeChip}>
                <T size="xs" bold color={colors.primaryDark}>-1m</T>
              </Pressable>
              {[0, 15, 30, 45].map((q) => (
                <Pressable
                  key={q}
                  onPress={() => setMinute(q)}
                  style={[styles.nudgeChip, minute === q && styles.nudgeChipActive]}
                >
                  <T size="xs" bold color={minute === q ? '#FFFFFF' : colors.primaryDark}>:{pad2(q)}</T>
                </Pressable>
              ))}
              <Pressable onPress={() => nudgeMinute(1)} style={styles.nudgeChip}>
                <T size="xs" bold color={colors.primaryDark}>+1m</T>
              </Pressable>
            </View>

            <View style={styles.footerRow}>
              <Button title={t('common.cancel')} variant="outline" onPress={() => setOpen(false)} style={{ flex: 1 }} />
              <Button title={t('common.confirm')} variant="primary" icon="checkmark" onPress={commitTime} style={{ flex: 1 }} />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  fieldWrap: {
    marginBottom: spacing.md,
  },
  fieldLabel: {
    marginBottom: 6,
  },
  fieldBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: 14,
    paddingHorizontal: spacing.md,
    minHeight: 48,
  },
  clearBtn: {
    padding: 2,
  },
  clockBadgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  liveTimerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#CCFBF1',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  liveTimerBadgeDue: {
    backgroundColor: '#FEE2E2',
  },
  liveNowPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    alignSelf: 'center',
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  timerPresetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 6,
    marginTop: spacing.sm,
  },
  timerPresetChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.primaryLight,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  backdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.lg,
  },
  sheetCard: {
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    backgroundColor: colors.card,
    borderRadius: radius + 6,
    padding: spacing.lg,
    ...shadowStrong,
  },
  calTopHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  navCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  weekdayRow: {
    flexDirection: 'row',
    marginBottom: spacing.xs,
  },
  weekdayCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 4,
  },
  daysGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCellWrap: {
    width: '14.2857%',
    alignItems: 'center',
    paddingVertical: 3,
  },
  dayCell: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayCellToday: {
    borderWidth: 1.5,
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  dayCellSelected: {
    backgroundColor: colors.primary,
  },
  clockDigitalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.sm,
    marginBottom: spacing.md,
  },
  digitBox: {
    minWidth: 66,
    height: 54,
    borderRadius: 14,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  digitBoxActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  amPmCol: {
    marginLeft: spacing.md,
    gap: 5,
  },
  amPmBtn: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 9,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
  },
  amPmBtnActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  dialOuter: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: spacing.xs,
  },
  dialCircle: {
    width: DIAL_SIZE,
    height: DIAL_SIZE,
    borderRadius: DIAL_SIZE / 2,
    backgroundColor: colors.primarySoft,
    borderWidth: 1.5,
    borderColor: colors.primaryBorder,
    position: 'relative',
  },
  handLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: DIAL_SIZE,
    height: DIAL_SIZE,
    alignItems: 'center',
  },
  handArm: {
    position: 'absolute',
    top: DIAL_CENTER - DIAL_RADIUS,
    width: 3,
    height: DIAL_RADIUS,
    borderRadius: 2,
    backgroundColor: colors.primary,
  },
  centerDot: {
    position: 'absolute',
    left: DIAL_CENTER - 5,
    top: DIAL_CENTER - 5,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.primary,
  },
  dialNode: {
    position: 'absolute',
    width: NODE_SIZE,
    height: NODE_SIZE,
    borderRadius: NODE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dialNodeSelected: {
    backgroundColor: colors.primary,
  },
  fineMinuteRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: spacing.sm,
  },
  nudgeChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  nudgeChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
});
