// Dates and times, written the way chosen in Settings → Date & Region.
import { currentLook } from './wallpaper.js';

const made = new Map();
export function dateText(date, options) {
  const { locale, clock24 } = currentLook();
  const id = JSON.stringify([locale, clock24, options]);
  if (!made.has(id)) {
    const time = options.hour || options.timeStyle;
    const cycle = time && clock24 !== undefined && clock24 !== null ? { hourCycle: clock24 ? 'h23' : 'h12' } : {};
    // Without this, a 24-hour clock shows "9:05" instead of "09:05".
    const digits = options.hour && clock24 ? { hour: '2-digit' } : {};
    made.set(id, new Intl.DateTimeFormat(locale || undefined, { ...options, ...cycle, ...digits }));
  }
  return made.get(id).format(date);
}

/** 0 for Sunday … 6 for Saturday */
export function firstDay() {
  const { weekStart, locale } = currentLook();
  if (Number.isInteger(weekStart)) return weekStart;
  try {
    const l = new Intl.Locale(locale || navigator.language);
    return (l.getWeekInfo?.() ?? l.weekInfo).firstDay % 7;
  } catch {
    return 0;
  }
}

/** Is it now between two "20:00" times? Works across midnight. */
export function between(from, to, date = new Date()) {
  const now = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return from <= to ? now >= from && now < to : now >= from || now < to;
}
