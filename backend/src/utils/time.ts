/** Shared UTC / timezone helpers for alert deadlines and API timestamps. */

const MYSQL_DT_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Format a Date as MySQL UTC DATETIME string "YYYY-MM-DD HH:MM:SS". */
export function utcDateTimeStr(d: Date): string {
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  );
}

/** Convert MySQL UTC DATETIME strings ("YYYY-MM-DD HH:MM:SS") to canonical UTC ISO ("...Z"). */
export function toUtcIso(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const s = String(value).trim();
  if (!s) return null;
  if (MYSQL_DT_RE.test(s)) return `${s.slice(0, 19).replace(' ', 'T')}Z`;
  return s;
}

/** Extract calendar parts for `d` in an IANA time zone (falls back to UTC on invalid zone). */
export function tzCalendarParts(d: Date, timeZone?: string | null): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const tz = timeZone && timeZone.trim() ? timeZone.trim() : 'UTC';
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const out: Record<string, number> = {};
    for (const part of fmt.formatToParts(d)) {
      if (part.type !== 'literal') out[part.type] = Number(part.value);
    }
    if (Number.isFinite(out.year) && Number.isFinite(out.month) && Number.isFinite(out.day)) {
      return {
        year: out.year,
        month: out.month,
        day: out.day,
        hour: out.hour ?? 0,
        minute: out.minute ?? 0,
        second: out.second ?? 0,
      };
    }
  } catch {
    // Fall back cleanly to UTC if an unknown IANA timezone string is stored.
  }
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

/** Convert wall-clock date/time in `timeZone` ("YYYY-MM-DD", "HH:MM:SS") to exact UTC Date. */
export function zonedDateTimeToUtc(dateStr: string, timeStr: string, timeZone?: string | null): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm, ss = 0] = timeStr.split(':').map(Number);
  const targetAsUtc = Date.UTC(y, m - 1, d, hh, mm, ss);
  if (!timeZone || timeZone.trim().toUpperCase() === 'UTC') {
    return new Date(targetAsUtc);
  }
  // Two-pass offset lookup handles DST boundaries without external libraries.
  const firstParts = tzCalendarParts(new Date(targetAsUtc), timeZone);
  const firstTzAsUtc = Date.UTC(firstParts.year, firstParts.month - 1, firstParts.day, firstParts.hour, firstParts.minute, firstParts.second);
  const approxUtc = targetAsUtc - (firstTzAsUtc - targetAsUtc);
  const secondParts = tzCalendarParts(new Date(approxUtc), timeZone);
  const secondTzAsUtc = Date.UTC(secondParts.year, secondParts.month - 1, secondParts.day, secondParts.hour, secondParts.minute, secondParts.second);
  return new Date(targetAsUtc - (secondTzAsUtc - approxUtc));
}

/**
 * Escalator always writes `deadline_at` in UTC, whereas legacy level-0 rows had
 * `deadline_at = scheduled_at + deadlineMin` in wall-clock time. Preserve legacy
 * level-0 wall-clock strings and emit canonical UTC ISO for true UTC deadlines.
 */
export function formatAlertDeadline(
  row: { deadline_at?: unknown; scheduled_at?: unknown; escalation_level?: unknown },
  deadlineMin: number
): string | null {
  if (!row.deadline_at) return null;
  if (Number(row.escalation_level ?? 0) > 0) return toUtcIso(row.deadline_at);
  const dlRaw = String(row.deadline_at);
  const schRaw = row.scheduled_at ? String(row.scheduled_at) : '';
  if (schRaw && MYSQL_DT_RE.test(dlRaw) && MYSQL_DT_RE.test(schRaw)) {
    const dlMs = new Date(`${dlRaw.slice(0, 19).replace(' ', 'T')}Z`).getTime();
    const schMs = new Date(`${schRaw.slice(0, 19).replace(' ', 'T')}Z`).getTime();
    if (Math.abs((dlMs - schMs) - deadlineMin * 60_000) < 5_000) {
      return dlRaw;
    }
  }
  return toUtcIso(row.deadline_at);
}

/** Extract family-local date string "YYYY-MM-DD" and full datetime "YYYY-MM-DD HH:MM:SS". */
export function tzNowParts(timeZone?: string | null, ref: Date = new Date()): {
  dateStr: string;
  dateTimeStr: string;
} {
  const p = tzCalendarParts(ref, timeZone);
  const dateStr = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  return {
    dateStr,
    dateTimeStr: `${dateStr} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`,
  };
}

/** Format "HH:MM:SS" or "HH:MM" into a clean 12-hour label like "6:00 PM". */
export function formatTimeLabel(timeStr: string): string {
  const [hStr = '0', mStr = '00'] = timeStr.split(':');
  const h = Number(hStr);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mStr.slice(0, 2)} ${suffix}`;
}
