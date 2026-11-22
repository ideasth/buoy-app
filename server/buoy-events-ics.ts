// Per-category ICS emitter for Buoy adhoc events.
//
// Stage 39: these feeds are served straight to Oliver's phone as private
// token links (/cal/events/<work|personal|social>.ics?t=...). Timed events use
// DTSTART;TZID=Australia/Melbourne (with a VTIMEZONE) so repeating events keep
// their local time across daylight-saving changes. The legacy
// /api/adhoc-events/*.ics endpoints that build_calendars.py fetched now return
// an empty calendar, so events are not doubled up in the roster bundles.
//
// UID convention: buoy-adhoc-<category>-<id>@buoy so the events are stable
// across rebuilds and de-duplicable if they ever leak into multiple bundles.

import { BuoyEvent, BuoyEventCategory } from "./buoy-events-storage";
import { parseRrule } from "@shared/recurrence";

const CAL_NAMES: Record<BuoyEventCategory, string> = {
  oliver_work: "Buoy Work",
  oliver_personal: "Buoy Personal",
  social: "Buoy Social",
};

const MELB_VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:Australia/Melbourne",
  "BEGIN:STANDARD",
  "DTSTART:19700405T030000",
  "TZOFFSETFROM:+1100",
  "TZOFFSETTO:+1000",
  "RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU",
  "TZNAME:AEST",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:19701004T020000",
  "TZOFFSETFROM:+1000",
  "TZOFFSETTO:+1100",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU",
  "TZNAME:AEDT",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
];

function melbourneWallIcs(utcMs: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(new Date(utcMs));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const hh = String(Number(g("hour")) % 24).padStart(2, "0");
  return `${g("year")}${g("month")}${g("day")}T${hh}${g("minute")}${g("second")}`;
}

// UNTIL is stored date-only (inclusive, Melbourne). RFC 5545 needs a UTC
// date-time when DTSTART is a date-time, so convert to 23:59:59 Melbourne.
function icsRrule(rrule: string, allDay: boolean): string | null {
  try {
    const r = parseRrule(rrule);
    const parts = [`FREQ=${r.freq}`];
    if (r.interval > 1) parts.push(`INTERVAL=${r.interval}`);
    if (r.byDay.length) parts.push(`BYDAY=${r.byDay.join(",")}`);
    if (r.until) {
      if (allDay) parts.push(`UNTIL=${r.until}`);
      else {
        const y = +r.until.slice(0, 4), m = +r.until.slice(4, 6), d = +r.until.slice(6, 8);
        // 23:59:59 Melbourne = 12:59:59 or 13:59:59 UTC; take the later-safe
        // value by computing the offset for that day.
        const probe = Date.UTC(y, m - 1, d, 12, 0, 0);
        const wall = melbourneWallIcs(probe); // e.g. 20270630T220000
        const offsetH = (Number(wall.slice(9, 11)) - 12 + 24) % 24; // 10 or 11
        parts.push(`UNTIL=${fmtUtcIcs(Date.UTC(y, m - 1, d, 23 - offsetH, 59, 59))}`);
      }
    }
    if (r.count) parts.push(`COUNT=${r.count}`);
    return parts.join(";");
  } catch {
    return null;
  }
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, "0");
}

function fmtUtcIcs(utcMs: number): string {
  const d = new Date(utcMs);
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function melbourneDateStr(utcMs: number): string {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return dtf.format(new Date(utcMs));
}

function icsEscape(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

// Fold long lines to 75 octets per RFC 5545. Not strict octet counting — a
// character-based approximation is fine for the small titles/locations we
// emit here (no CJK content), and folding wrong just makes long lines less
// pretty, not invalid, for the downstream Python parser.
function fold(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [];
  let i = 0;
  chunks.push(line.slice(0, 75));
  i = 75;
  while (i < line.length) {
    chunks.push(" " + line.slice(i, i + 74));
    i += 74;
  }
  return chunks.join("\r\n");
}

export function emitAdhocCategoryIcs(
  category: BuoyEventCategory,
  events: BuoyEvent[],
): string {
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Buoy//Adhoc Events//EN",
    `X-WR-CALNAME:${CAL_NAMES[category]}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    // Ask subscribing apps to refresh hourly (iOS honours this as a hint).
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...MELB_VTIMEZONE,
  ];

  for (const ev of events) {
    if (ev.deleted_at) continue;
    if (ev.category !== category) continue;

    const startMs = new Date(ev.start_utc).getTime();
    const endMs = new Date(ev.end_utc).getTime();
    if (isNaN(startMs) || isNaN(endMs)) continue;

    lines.push("BEGIN:VEVENT");
    lines.push(fold(`UID:buoy-adhoc-${ev.category}-${ev.id}@buoy`));
    if (ev.all_day) {
      // Date-only: Melbourne wall-clock start date; end date is exclusive per iCal.
      const startYmd = melbourneDateStr(startMs).replace(/-/g, "");
      const endYmd = melbourneDateStr(endMs).replace(/-/g, "");
      lines.push(`DTSTART;VALUE=DATE:${startYmd}`);
      lines.push(`DTEND;VALUE=DATE:${endYmd}`);
    } else {
      lines.push(`DTSTART;TZID=Australia/Melbourne:${melbourneWallIcs(startMs)}`);
      lines.push(`DTEND;TZID=Australia/Melbourne:${melbourneWallIcs(endMs)}`);
    }
    if (ev.rrule) {
      const rr = icsRrule(ev.rrule, !!ev.all_day);
      if (rr) lines.push(`RRULE:${rr}`);
    }
    lines.push(fold(`SUMMARY:${icsEscape(ev.title)}`));
    if (ev.location) lines.push(fold(`LOCATION:${icsEscape(ev.location)}`));
    if (ev.notes) lines.push(fold(`DESCRIPTION:${icsEscape(ev.notes)}`));
    // SQLite datetime('now') returns 'YYYY-MM-DD HH:MM:SS' (UTC, no Z).
    // Parse defensively and fall back to the event start if updated_at
    // isn't a recognisable timestamp.
    const dtstampMs = (() => {
      const raw = ev.updated_at || "";
      const iso = /T|Z$/.test(raw) ? raw : raw.replace(" ", "T") + "Z";
      const t = Date.parse(iso);
      return isNaN(t) ? startMs : t;
    })();
    lines.push(`DTSTAMP:${fmtUtcIcs(dtstampMs)}`);
    lines.push("STATUS:CONFIRMED");
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

/** Legacy build_calendars.py endpoint body — intentionally empty (Stage 39). */
export function emitEmptyAdhocIcs(name: string): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Buoy//Adhoc Events//EN",
    `X-WR-CALNAME:${name}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "END:VCALENDAR",
  ].join("\r\n") + "\r\n";
}
