// What is coming up, and when exchanges trade. Official dates; the fixed lists cover 2027.
// Each January, refresh the lists below from the linked pages. /api/econ/health warns when they run out.
const UA = { 'user-agent': 'EconPulse/3.0' };
async function get(url, type) { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r[type](); }

/** The moment a wall clock in a time zone shows this date and time. */
export function zoned(date, time, zone) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const shown = t => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t).map(x => [x.type, x.value])); return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`); };
  const once = guess - (shown(guess) - guess); return once - (shown(once) - guess);
}
const NY = 'America/New_York', YEAR = 2027, d = s => s.trim().split(/\s+/).map(x => `${YEAR}-${x}`);
const FIXED = [
  { id: 'fomc', zone: NY, time: '14:00', weight: 100, en: 'US Federal Reserve rate decision', he: 'החלטת הריבית של הפד בארה"ב', url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', days: d('01-27 03-17 04-28 06-09 07-28 09-15 10-27 11-17') },
  { id: 'jobs', zone: NY, time: '08:30', weight: 95, en: 'US jobs report', he: 'דוח התעסוקה בארה"ב', url: 'https://www.bls.gov/schedule/2027/home.htm', days: d('01-08 02-05 03-05 04-02 05-07 06-04 07-02 08-06 09-03 10-08 11-05 12-03') },
  { id: 'cpi', zone: NY, time: '08:30', weight: 95, en: 'US consumer prices (CPI)', he: 'מדד המחירים לצרכן בארה"ב', url: 'https://www.bls.gov/schedule/news_release/cpi.htm', days: d('01-13 02-11 03-10 04-13 05-12 06-10 07-14 08-11 09-14 10-14 11-10 12-10') },
  { id: 'ppi', zone: NY, time: '08:30', weight: 70, en: 'US producer prices (PPI)', he: 'מדד המחירים ליצרן בארה"ב', url: 'https://www.bls.gov/schedule/2027/home.htm', days: d('01-14 02-12 03-12 04-14 05-13 06-11 07-15 08-10 09-10 10-15 11-12 12-15') },
  { id: 'jolts', zone: NY, time: '10:00', weight: 65, en: 'US job openings (JOLTS)', he: 'משרות פנויות בארה"ב (JOLTS)', url: 'https://www.bls.gov/schedule/2027/home.htm', days: d('01-05 02-02 03-09 03-30 05-04 06-02 06-29 08-03 08-31 10-05 11-02 12-01') },
  { id: 'boi', zone: 'Asia/Jerusalem', time: '16:00', weight: 92, en: 'Bank of Israel rate decision', he: 'החלטת הריבית של בנק ישראל', url: 'https://boi.org.il/en/bank-of-israel/interest-rate-announcement-dates-2027-2028/', days: d('01-04 02-22 04-05 05-24 07-05 08-18 09-27 11-22') },
  { id: 'ecb', zone: 'Europe/Berlin', time: '14:15', weight: 90, en: 'ECB rate decision', he: 'החלטת הריבית של הבנק המרכזי האירופי', url: 'https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html', days: d('02-04 03-18 04-29 06-10 07-22 09-09 10-28 12-16') },
  { id: 'boe', zone: 'Europe/London', time: '12:00', weight: 82, en: 'Bank of England rate decision', he: 'החלטת הריבית של בנק אנגליה', url: 'https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates', days: d('02-04 03-18 04-29 06-17 07-29 09-16 11-04 12-16') },
  // The Bank of Japan gives no fixed hour, so only the day is shown.
  { id: 'boj', zone: 'Asia/Tokyo', time: '12:00', dayOnly: true, weight: 80, en: 'Bank of Japan rate decision', he: 'החלטת הריבית של הבנק המרכזי ביפן', url: 'https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm', days: d('01-22 03-18 04-28 06-11 07-22 09-22 10-29 12-17') },
];
const fixed = () => FIXED.flatMap(({ days, zone, time, ...e }) => days.map(day => ({ ...e, id: `${e.id}-${day}`, ts: zoned(day, time, zone) })));

const BEA = { 'Gross Domestic Product': ['US GDP', 'התמ"ג של ארה"ב', 88], 'Personal Income and Outlays': ['US income, spending and PCE inflation', 'הכנסה, צריכה ומדד PCE בארה"ב', 86], 'U.S. International Trade in Goods and Services': ['US trade balance', 'מאזן הסחר של ארה"ב', 68] };
async function bea() {
  const j = await get('https://apps.bea.gov/API/signup/release_dates.json', 'json');
  return Object.entries(BEA).flatMap(([k, [en, he, weight]]) => [...new Set(j[k]?.release_dates ?? [])].map(t => ({ id: `bea-${k.length}-${t.slice(0, 10)}`, en, he, weight, ts: Date.parse(t), url: 'https://www.bea.gov/news/schedule' })));
}
async function retail() {
  const url = 'https://www.census.gov/economic-indicators/calendar-listview.html', t = (await get(url, 'text')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  return [...t.matchAll(/Advance Monthly Sales for Retail and Food Services (\w+ \d+, \d{4}) (\d+:\d\d) AM/g)].map(([, day, time]) => { const iso = new Date(day + ' UTC').toISOString().slice(0, 10); return { id: 'retail-' + iso, en: 'US retail sales', he: 'המכירות הקמעונאיות בארה"ב', weight: 78, ts: zoned(iso, time.padStart(5, '0'), NY), url }; });
}

// NYSE, LSE and JPX lists are from the exchanges. Tel Aviv's is from two published calendars that agree; on "short" days it is shown with Friday hours.
export const EXCHANGES = [
  { id: 'TSE', en: 'Tokyo', he: 'טוקיו', zone: 'Asia/Tokyo', hours: [['09:00', '11:30'], ['12:30', '15:30']], closed: d('01-01 01-11 02-11 02-23 03-22 04-29 05-03 05-04 05-05 07-19 08-11 09-20 09-23 10-11 11-03 11-23 12-31') },
  { id: 'TASE', en: 'Tel Aviv', he: 'תל אביב', zone: 'Asia/Jerusalem', hours: [['10:00', '17:35']], friday: [['10:00', '13:50']], closed: d('03-23 04-21 04-22 04-27 04-28 05-11 05-12 06-10 06-11 08-12 10-01 10-08 10-11 10-15 10-22'), short: Object.fromEntries(d('04-26 10-18 10-19 10-20 10-21').map(x => [x, '13:50'])) },
  { id: 'LSE', en: 'London', he: 'לונדון', zone: 'Europe/London', hours: [['08:00', '16:30']], closed: d('01-01 03-26 03-29 05-03 05-31 08-30 12-27 12-28'), short: { '2027-12-24': '12:30', '2027-12-31': '12:30' } },
  { id: 'NYSE', en: 'New York', he: 'ניו יורק', zone: NY, hours: [['09:30', '16:00']], closed: d('01-01 01-18 02-15 03-26 05-31 06-18 07-05 09-06 11-25 12-24'), short: { '2027-11-26': '13:00' } },
];
export function sessions(now = Date.now()) {
  return EXCHANGES.map(x => {
    const out = [], known = new Date(now).getUTCFullYear() === YEAR;
    for (let i = -1; i < 8; i++) {
      const day = new Date(now + i * 864e5).toISOString().slice(0, 10), wd = new Date(day + 'T12:00Z').getUTCDay();
      if (wd === 0 || wd === 6 || x.closed.includes(day)) continue;
      for (const [o, c] of wd === 5 && x.friday ? x.friday : x.hours) { const end = x.short?.[day]; if (end && o >= end) continue; out.push([zoned(day, o, x.zone), zoned(day, end && c > end ? end : c, x.zone)]); }
    }
    return { id: x.id, name: { en: x.en, he: x.he }, known, sessions: out };
  });
}

export function createCalendar({ sources = { bea, retail } } = {}) {
  const live = {}, health = {}; let next = 0;
  return {
    health,
    async refresh() {
      if (Date.now() < next) return; next = Date.now() + 6 * 36e5;
      for (const [k, load] of Object.entries(sources)) try { live[k] = await load(); health[k] = { ok: true, at: Date.now(), events: live[k].length }; } catch (e) { health[k] = { ok: false, at: Date.now(), error: e.message }; next = Date.now() + 15 * 6e4; }
      health.dates = Date.now() > Date.UTC(YEAR, 11, 1) ? { ok: false, error: `The fixed dates in server/calendar.mjs end in ${YEAR}. Add next year's.` } : { ok: true, until: YEAR };
    },
    upcoming(now = Date.now(), n = 12) { return [...fixed(), ...Object.values(live).flat()].filter(e => e.ts > now - 30 * 6e4 && e.ts < now + 45 * 864e5).sort((a, b) => a.ts - b.ts || b.weight - a.weight).slice(0, n); },
  };
}
