/**
 * Date / time helpers. All output is in the device's local time zone.
 */

export type DateInput = string | number | Date;

export function toDate(value: DateInput): Date {
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value);
  const raw = value.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
  }
  // Backend sends UTC ISO strings ("...Z") for events/deadlines and "YYYY-MM-DD HH:mm:ss"
  // wall-clock strings for family schedules; normalise the space form so RN parses both.
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  return new Date(normalized);
}

export function isValidDate(d: Date): boolean {
  return !Number.isNaN(d.getTime());
}

/** "8:00 AM" / "17:05" style 12h label. */
export function formatTime(value: DateInput, use24h = false): string {
  const d = toDate(value);
  if (!isValidDate(d)) return '--:--';
  const h = d.getHours();
  const m = d.getMinutes();
  if (use24h) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

/** Live real-time clock with seconds: "2:58:04 PM" or "14:58:04". */
export function formatLiveClock(d: Date = new Date(), use24h = false): string {
  if (!isValidDate(d)) return '--:--:--';
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  if (use24h) return `${String(h).padStart(2, '0')}:${m}:${s}`;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m}:${s} ${period}`;
}

/** "Mon, 30 Nov 2026" in local time. */
export function formatDayDate(value: DateInput = new Date()): string {
  const d = toDate(value);
  if (!isValidDate(d)) return '--';
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${days[d.getDay()]}, ${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

/** Compact live duration ("42s", "8m 15s", "2h 10m", "1d 3h"). */
export function formatDurationShort(ms: number): string {
  const totalSec = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return sec > 0 ? `${totalMin}m ${sec}s` : `${totalMin}m`;
  const totalHr = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (totalHr < 24) return min > 0 ? `${totalHr}h ${min}m` : `${totalHr}h`;
  const days = Math.floor(totalHr / 24);
  const hr = totalHr % 24;
  return hr > 0 ? `${days}d ${hr}h` : `${days}d`;
}

/** "12 Mar 2026" */
export function formatDate(value: DateInput): string {
  const d = toDate(value);
  if (!isValidDate(d)) return '--';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

/** "12 Mar 2026, 8:00 AM" */
export function formatDateTime(value: DateInput): string {
  const d = toDate(value);
  if (!isValidDate(d)) return '--';
  return `${formatDate(d)}, ${formatTime(d)}`;
}

/** "in 10 min" | "5 min ago" | "now" */
export function relativeTime(value: DateInput, now: DateInput = Date.now()): string {
  const d = toDate(value);
  if (!isValidDate(d)) return '';
  const nowD = toDate(now);
  const diffMs = d.getTime() - nowD.getTime();
  const abs = Math.abs(diffMs);
  const min = Math.round(abs / 60000);
  const future = diffMs >= 0;
  let body: string;
  if (min < 1) return 'now';
  if (min < 60) body = `${min} min`;
  else {
    const h = Math.round(min / 60);
    if (h < 24) body = `${h} h`;
    else {
      const days = Math.round(h / 24);
      body = `${days} d`;
    }
  }
  return future ? `in ${body}` : `${body} ago`;
}

/** "YYYY-MM-DD" for today in local time. */
export function todayISO(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** "HH:MM" for now in local time. */
export function nowHHMM(d: Date = new Date()): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Local ISO-ish string "YYYY-MM-DDTHH:mm" usable by inputs. */
export function toLocalInputValue(d: Date = new Date()): string {
  return `${todayISO(d)}T${nowHHMM(d)}`;
}

export function startOfDay(d: Date = new Date()): Date {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
}

export function addDays(d: Date, days: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + days);
  return out;
}

/** "YYYY-MM-DDTHH:mm:ss" in local time (for datetime-local style inputs). */
export function toLocalDateTimeValue(value: DateInput): string {
  const d = toDate(value);
  if (!isValidDate(d)) return '';
  const date = todayISO(d);
  const time = nowHHMM(d);
  return `${date}T${time}`;
}

/** Convert "YYYY-MM-DD" / "YYYY-MM-DDTHH:mm" (local) to a backend-ish ISO string. */
export function toApiDateTime(value: string): string {
  if (!value) return new Date().toISOString();
  const v = value.includes('T') ? value : `${value}T00:00`;
  const d = new Date(v);
  return isValidDate(d) ? d.toISOString() : new Date().toISOString();
}

export function toApiDate(value: string): string {
  if (!value) return todayISO();
  return value.slice(0, 10);
}

/** Weekday names, Monday = 1 (matches contract `weekdays: [1-7]`). */
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function formatDateRange(from: DateInput, to: DateInput): string {
  return `${formatDate(from)} – ${formatDate(to)}`;
}
