const KST_OFFSET = 9 * 60 * 60 * 1000;
const MONTHS = Object.fromEntries(['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].map((m, i) => [m, i + 1]));

export function kstDate(now = new Date()) {
  return new Date(now.getTime() + KST_OFFSET).toISOString().slice(0, 10);
}

export function previousKstDate(now = new Date()) {
  return new Date(Date.parse(`${kstDate(now)}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
}

export function windowFor(date, start = '00:00', end = '24:00') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new Error('Invalid target date');
  const minute = value => {
    const m = /^(\d{2}):(\d{2})$/.exec(value);
    if (!m) throw new Error('Invalid window time');
    const n = Number(m[1]) * 60 + Number(m[2]);
    if (Number(m[2]) > 59 || n > 1440 || (n === 1440 && m[2] !== '00')) throw new Error('Invalid window time');
    return n;
  };
  const a = minute(start), b = minute(end);
  if (a >= b) throw new Error('Window end must be after start');
  const base = Date.parse(`${date}T00:00:00Z`) - KST_OFFSET;
  return { start: new Date(base + a * 60000), end: new Date(base + b * 60000), fullDay: a === 0 && b === 1440 };
}

function validDay(y, m, d) {
  const x = new Date(Date.UTC(y, m - 1, d));
  return x.getUTCFullYear() === y && x.getUTCMonth() + 1 === m && x.getUTCDate() === d;
}

export function parsePublished(raw, zone = 'unknown') {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/\s+/g, ' ');
  if (!s) return null;
  if (/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const instant=new Date(s);
    return Number.isNaN(instant.getTime()) ? null : {precision:'instant',instant,raw:s};
  }
  let korean = /(?:^|\s)(\d{1,2})\s*(\d{1,2})월\s*(20\d{2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*KST)?/i.exec(s);
  if (korean) {
    const d=Number(korean[1]), mo=Number(korean[2]), y=Number(korean[3]);
    if (!validDay(y,mo,d)) return null;
    const day=`${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    if (!korean[4]) return {precision:'day',day,raw:s};
    const hh=Number(korean[4]), mm=Number(korean[5]), ss=Number(korean[6] || 0);
    if (hh>23 || mm>59 || ss>59) return null;
    return {precision:'instant',instant:new Date(`${day}T${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}:${String(ss).padStart(2,'0')}+09:00`),raw:s};
  }
  let m = /\b(20\d{2})[.\/-]\s?(\d{1,2})[.\/-]\s?(\d{1,2})(?:\s*(?:T|\s)\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(Z|[+-]\d{2}:?\d{2})?)?/.exec(s);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!validDay(y, mo, d)) return null;
    const day = `${m[1]}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    if (!m[4]) return { precision: 'day', day, raw: s };
    const hh = Number(m[4]), mm = Number(m[5]), ss = Number(m[6] || 0);
    if (hh > 23 || mm > 59 || ss > 59) return null;
    let tz = m[7] || (zone === 'KST' ? '+09:00' : null);
    if (!tz) return null;
    if (/^[+-]\d{4}$/.test(tz)) tz = `${tz.slice(0,3)}:${tz.slice(3)}`;
    const instant = new Date(`${day}T${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}:${String(ss).padStart(2,'0')}${tz}`);
    return Number.isNaN(instant.getTime()) ? null : { precision: 'instant', instant, raw: s };
  }
  m = /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2}),?\s+(20\d{2})\b/i.exec(s);
  if (m) {
    const mo = MONTHS[m[1].slice(0,3).toLowerCase()], d = Number(m[2]), y = Number(m[3]);
    if (!validDay(y, mo, d)) return null;
    return { precision: 'day', day: `${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`, raw: s };
  }
  if (!/(?:\bGMT|\bUTC|\bKST|[+-]\d{2}:?\d{2}|Z)$/i.test(s)) return null;
  const ms = Date.parse(s.replace(/\bKST$/i,'+0900'));
  return Number.isNaN(ms) ? null : { precision: 'instant', instant: new Date(ms), raw: s };
}

export function inWindow(published, window, targetDate) {
  if (!published) return 'undated';
  if (published.precision === 'day') return window.fullDay ? (published.day === targetDate ? 'in' : 'out') : 'ambiguous';
  return published.instant >= window.start && published.instant < window.end ? 'in' : 'out';
}

export function formatPublished(published) {
  return published.precision === 'day' ? published.day : published.instant.toISOString();
}
