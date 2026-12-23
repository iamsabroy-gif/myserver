// Dates and times, written the way chosen in Settings → Date & Region.
import { currentLook } from './wallpaper.js';
import { formatter, between as within } from './when.js';

const made = new Map();
export function dateText(date, options) {
  const { locale, clock24 } = currentLook();
  const id = JSON.stringify([locale, clock24, options]);
  if (!made.has(id)) made.set(id, formatter({ locale, clock24 }, options));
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
export const between = (from, to, date = new Date()) => within(from, to, here.clock(date.getTime()));

const two = (n) => String(n).padStart(2, '0');
/** This device's own time zone, in the form when.js works with. */
export const here = {
  day: (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; },
  clock: (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; },
  at: (day, time) => new Date(`${day}T${time}`).getTime(),
  say: dateText,
};
