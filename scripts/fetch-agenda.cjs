// Haalt de Smartschool-agenda (ICS) op en schrijft _site/events.json
// Draait in GitHub Actions; de ICS-link komt uit het geheim ICS_URL.

const ICAL = require('ical.js');
const fs = require('fs');

const ICS_URL = process.env.ICS_URL;
if (!ICS_URL) {
  console.error('Het geheim ICS_URL ontbreekt.');
  process.exit(1);
}

const DAY = 24 * 3600 * 1000;
const windowStart = new Date(Date.now() - 1 * DAY);
const windowEnd = new Date(Date.now() + 35 * DAY);

const wallClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Brussels',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

// Tijd omzetten naar "JJJJ-MM-DDTUU:MM" in Belgische kloktijd
function toWall(t) {
  if (t.zone && t.zone.tzid === 'floating') {
    return t.toString().slice(0, 16);
  }
  return wallClock.format(t.toJSDate()).replace(' ', 'T');
}

// Datum zonder uur: "JJJJ-MM-DD" (optioneel een dag eraf, want het einde van hele-dag-items is exclusief)
function toDay(t, minusOne) {
  const c = t.clone();
  if (minusOne) c.adjust(-1, 0, 0, 0);
  return c.toString().slice(0, 10);
}

const events = [];

function push(summary, startT, endT) {
  if (!startT) return;
  if (!endT) endT = startT;

  const s = startT.toJSDate();
  const e = endT.toJSDate();
  if (e < windowStart || s > windowEnd) return;

  if (startT.isDate) {
    const start = toDay(startT, false);
    let end = toDay(endT, true);
    if (end < start) end = start;
    events.push({ summary: summary || '', start, end, allDay: true });
  } else {
    events.push({ summary: summary || '', start: toWall(startT), end: toWall(endT), allDay: false });
  }
}

function isCancelled(ev) {
  const status = ev.component.getFirstPropertyValue('status');
  return typeof status === 'string' && status.toUpperCase() === 'CANCELLED';
}

(async () => {
  const res = await fetch(ICS_URL, { headers: { 'User-Agent': 'informatiebord-agenda' } });
  if (!res.ok) throw new Error('Smartschool gaf HTTP ' + res.status);
  const text = await res.text();
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('Antwoord is geen geldige agenda');

  const comp = new ICAL.Component(ICAL.parse(text));

  comp.getAllSubcomponents('vtimezone').forEach(v => {
    try { ICAL.TimezoneService.register(v); } catch (e) { /* negeren */ }
  });

  const masters = [];
  const byUid = new Map();
  const exceptions = [];

  for (const v of comp.getAllSubcomponents('vevent')) {
    const ev = new ICAL.Event(v);
    if (ev.isRecurrenceException()) {
      exceptions.push(ev);
    } else {
      masters.push(ev);
      byUid.set(ev.uid, ev);
    }
  }

  // Uitzonderingen op herhalende items koppelen aan hun hoofditem
  for (const exc of exceptions) {
    const master = byUid.get(exc.uid);
    if (master) {
      try { master.relateException(exc); continue; } catch (e) { /* val terug op los item */ }
    }
    if (!isCancelled(exc)) push(exc.summary, exc.startDate, exc.endDate);
  }

  for (const ev of masters) {
    if (isCancelled(ev)) continue;

    if (!ev.isRecurring()) {
      push(ev.summary, ev.startDate, ev.endDate);
      continue;
    }

    const it = ev.iterator();
    let next;
    let n = 0;
    while ((next = it.next()) && n++ < 5000) {
      const d = ev.getOccurrenceDetails(next);
      if (d.startDate.toJSDate() > windowEnd) break;
      if (isCancelled(d.item)) continue;
      push(d.item.summary, d.startDate, d.endDate);
    }
  }

  events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));

  fs.mkdirSync('_site', { recursive: true });
  fs.writeFileSync(
    '_site/events.json',
    JSON.stringify({ generated: new Date().toISOString(), events }, null, 1)
  );
  console.log('Agenda opgehaald: ' + events.length + ' activiteiten.');
})().catch(err => {
  console.error('Mislukt:', err.message);
  process.exit(1);
});
