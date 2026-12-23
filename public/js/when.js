// What falls due when. The browser and the server both use this file, so it
// works on plain "2026-12-22" days and leaves time zones to the zone it's given:
//   at(day, time) → ms    day(ms) → "2026-12-22"    clock(ms) → "09:05"    say(ms, options) → text
const MIN = 60_000;
const utc = (k) => new Date(`${k}T00:00Z`);
export const addDays = (k, n) => { const d = utc(k); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** 0 for Sunday … 6 for Saturday */
export const weekday = (k) => utc(k).getUTCDay();

/** Does this event fall on this day? Repeats on the 31st use the last day of shorter months. */
export function occurs(ev, k) {
  if (k === ev.date) return true;
  if (k < ev.date || !ev.repeat || ev.repeat === 'none') return false;
  if (ev.repeat === 'daily') return true;
  if (ev.repeat === 'weekly') return weekday(ev.date) === weekday(k);
  const a = utc(ev.date), b = utc(k);
  if (ev.repeat === 'yearly' && a.getUTCMonth() !== b.getUTCMonth()) return false;
  const last = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth() + 1, 0)).getUTCDate();
  return b.getUTCDate() === Math.min(a.getUTCDate(), last);
}

export const between = (from, to, clock) => (from <= to ? clock >= from && clock < to : clock >= from || clock < to);
export const isQuiet = (look, clock) => !!look.quiet || (!!look.quietAuto && between(look.quietFrom ?? '22:00', look.quietTo ?? '07:00', clock));

/** A date formatter that follows Settings → Date & Region. */
export function formatter({ locale, clock24 }, options, timeZone) {
  const time = options.hour || options.timeStyle;
  const cycle = time && clock24 !== undefined && clock24 !== null ? { hourCycle: clock24 ? 'h23' : 'h12' } : {};
  // Without this, a 24-hour clock shows "9:05" instead of "09:05".
  const digits = options.hour && clock24 ? { hour: '2-digit' } : {};
  return new Intl.DateTimeFormat(locale || undefined, { ...options, ...cycle, ...digits, ...(timeZone && { timeZone }) });
}

/** A zone by name, for a server that may be somewhere else than you are. */
export function zoneNamed(timeZone, look = {}) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const wall = (ms) => {
    const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
  };
  const offset = (ms) => Date.parse(`${wall(ms)}Z`) - Math.floor(ms / 1000) * 1000;
  return {
    day: (ms) => wall(ms).slice(0, 10),
    clock: (ms) => wall(ms).slice(11, 16),
    at(day, time) {
      const guess = Date.parse(`${day}T${time}Z`);
      // The first try can be off by an hour around a clock change.
      const t = guess - offset(guess), again = guess - offset(t);
      return offset(again) === offset(t) ? again : Math.max(t, again);
    },
    say: (ms, options) => formatter(look, options, timeZone).format(ms),
  };
}

/** Everything to be reminded of after `from` and up to `to` (both in ms). */
export function reminders(events, todo, from, to, look, zone) {
  const out = [];
  const morning = look.remindAt ?? '09:00';
  const today = zone.day(from);
  if (look.remindEvents !== false) {
    for (const ev of events) {
      const lead = ev.remind === 'none' ? null : Number(ev.remind || (look.remindBefore ?? 10));
      if (lead === null || !ev.date) continue;
      // Look at each day an event could be on and still be announced now.
      const last = zone.day(to + lead * MIN);
      for (let day = today; day <= last; day = addDays(day, 1)) {
        if (!occurs(ev, day)) continue;
        // All-day events are announced in the morning, that day or the day before.
        const when = ev.start ? zone.at(day, ev.start) - lead * MIN : zone.at(lead >= 1440 ? addDays(day, -1) : day, morning);
        if (when > from && when <= to) out.push({ app: 'calendar', title: ev.title, body: ev.start ? zone.say(zone.at(day, ev.start), { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : zone.say(zone.at(day, morning), { weekday: 'long', month: 'short', day: 'numeric' }) });
      }
    }
  }
  if (look.remindTasks !== false) {
    for (const t of todo) {
      if (t.done || !t.due) continue;
      const when = zone.at(t.due, morning);
      if (when > from && when <= to) out.push({ app: 'tasks', title: t.text, body: 'Due today' });
    }
  }
  return out;
}

/** Alarms and timers that go off after `from` and up to `to`. */
export function ringing({ alarms = [], timers = [] }, from, to, zone) {
  const out = [];
  for (const a of alarms) {
    if (!a.on) continue;
    for (let day = zone.day(from); day <= zone.day(to); day = addDays(day, 1)) {
      if (a.days?.length ? !a.days.includes(weekday(day)) : a.date !== day) continue;
      const when = zone.at(day, a.time);
      if (when > from && when <= to) out.push({ app: 'clock', id: a.id, at: when, title: a.label || 'Alarm', body: zone.say(when, { hour: 'numeric', minute: '2-digit' }) });
    }
  }
  for (const t of timers) if (t.end > from && t.end <= to) out.push({ app: 'clock', id: t.id, at: t.end, title: t.label || 'Timer', body: 'Time’s up' });
  return out;
}
