import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { api } from './api';
import { ensureApiBaseReady } from './config';
import { addDays, todayISO, toDate } from './format';
import { buildCareReportPdfBytes, type ReportSectionScope } from './localPdf';
import { presentDownloadedFile } from './openDocument';
import type { DailyReport } from './types';

export type { ReportSectionScope };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeDateSpan(rawStart: string, rawEnd?: string): { startDate: string; endDate: string; dates: string[] } {
  const sValid = ISO_DATE_RE.test(rawStart) ? rawStart : todayISO();
  const eValid = rawEnd && ISO_DATE_RE.test(rawEnd) ? rawEnd : sValid;
  const startDate = sValid <= eValid ? sValid : eValid;
  const endDate = sValid <= eValid ? eValid : sValid;

  const dates: string[] = [];
  let cursor = toDate(startDate);
  for (let i = 0; i <= 62; i += 1) {
    const iso = todayISO(cursor);
    dates.push(iso);
    if (iso >= endDate) break;
    cursor = addDays(cursor, 1);
  }
  return { startDate: dates[0], endDate: dates[dates.length - 1], dates };
}

async function aggregateReportsClientSide(
  familyId: number,
  dates: string[],
  familyName: string | undefined,
  section: ReportSectionScope
): Promise<Uint8Array<ArrayBuffer>> {
  const dayReports: DailyReport[] = [];
  let lastError: unknown = null;
  const batchSize = 6;
  for (let i = 0; i < dates.length; i += batchSize) {
    const slice = dates.slice(i, i + batchSize);
    const settled = await Promise.all(
      slice.map(async (d) => {
        try {
          return await api.get<DailyReport>(`/families/${familyId}/daily-report?date=${encodeURIComponent(d)}`);
        } catch (err) {
          lastError = err;
          return null;
        }
      })
    );
    for (const rep of settled) {
      if (rep) dayReports.push(rep);
    }
  }

  if (dayReports.length === 0 && lastError) {
    throw lastError;
  }

  const medicines: DailyReport['medicines'] = [];
  const alerts: DailyReport['alerts'] = [];
  const checkins: DailyReport['checkins'] = [];
  const tasks: DailyReport['tasks'] = [];
  const appointments: DailyReport['appointments'] = [];
  const expenses: DailyReport['expenses'] = [];
  const shifts: DailyReport['shifts'] = [];
  const health: DailyReport['health'] = [];
  const missing: { kind: string; label: string; detail: string; date?: string }[] = [];

  const seenMed = new Set<number>();
  const seenAlert = new Set<number>();
  const seenCheckin = new Set<number>();
  const seenTask = new Set<number>();
  const seenAppt = new Set<number>();
  const seenExp = new Set<number>();
  const seenShift = new Set<number>();
  const seenHealth = new Set<number>();

  for (const r of dayReports) {
    for (const m of r.medicines ?? []) {
      if (!seenMed.has(m.id)) { seenMed.add(m.id); medicines.push(m); }
    }
    for (const a of r.alerts ?? []) {
      if (!seenAlert.has(a.id)) { seenAlert.add(a.id); alerts.push(a); }
    }
    for (const c of r.checkins ?? []) {
      if (!seenCheckin.has(c.id)) { seenCheckin.add(c.id); checkins.push(c); }
    }
    for (const t of r.tasks ?? []) {
      if (!seenTask.has(t.id)) { seenTask.add(t.id); tasks.push(t); }
    }
    for (const ap of r.appointments ?? []) {
      if (!seenAppt.has(ap.id)) { seenAppt.add(ap.id); appointments.push(ap); }
    }
    for (const e of r.expenses ?? []) {
      if (!seenExp.has(e.id)) { seenExp.add(e.id); expenses.push(e); }
    }
    for (const s of r.shifts ?? []) {
      if (!seenShift.has(s.id)) { seenShift.add(s.id); shifts.push(s); }
    }
    for (const h of r.health ?? []) {
      if (!seenHealth.has(h.id)) { seenHealth.add(h.id); health.push(h); }
    }
    for (const miss of r.missing ?? []) {
      missing.push({ ...miss, date: r.date });
    }
  }

  return buildCareReportPdfBytes({
    date: dates[0],
    endDate: dates[dates.length - 1],
    section,
    familyName,
    medicines,
    alerts,
    checkins,
    tasks,
    appointments,
    expenses,
    shifts,
    health,
    missing,
  });
}

async function saveAndPresentPdfBytes(fileName: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  if (Platform.OS === 'web') {
    const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)], {
      type: 'application/pdf',
    });
    if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = fileName;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 15_000);
    }
    return;
  }

  const targetFile = new File(Paths.cache, fileName);
  targetFile.create({ overwrite: true });
  await targetFile.write(bytes);
  const presented = await presentDownloadedFile({
    localFile: targetFile,
    displayTitle: fileName,
    mimeType: 'application/pdf',
    ext: 'pdf',
    forceChooser: false,
  });
  if (!presented) {
    throw new Error('No PDF viewer or share sheet available on this device.');
  }
}

/**
 * Generate and download a Care Report or Needs Attention PDF for any date or custom date range
 * using the live `/daily-report` API data (works seamlessly without triggering 404s on `/pdf`).
 */
export async function downloadCareReportPdf(params: {
  familyId: number;
  familyName?: string;
  startDate: string;
  endDate?: string;
  section?: ReportSectionScope;
}): Promise<{ fileName: string }> {
  await ensureApiBaseReady();
  const section: ReportSectionScope = params.section === 'attention' ? 'attention' : 'full';
  const { startDate, endDate, dates } = normalizeDateSpan(params.startDate, params.endDate);
  const spanTag = startDate === endDate ? startDate : `${startDate}_to_${endDate}`;
  const prefix = section === 'attention' ? 'carecircle-attention' : 'carecircle-report';
  const fileName = `${prefix}-${spanTag}.pdf`;

  const bytes = await aggregateReportsClientSide(params.familyId, dates, params.familyName, section);
  await saveAndPresentPdfBytes(fileName, bytes);
  return { fileName };
}

/** Convenience wrapper kept for single-day exports. */
export async function downloadDailyReportPdf(
  familyId: number,
  dateIso: string,
  familyName?: string
): Promise<void> {
  await downloadCareReportPdf({ familyId, familyName, startDate: dateIso, endDate: dateIso, section: 'full' });
}
