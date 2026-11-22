// Stage 39 — repeating Buoy events.
//
// One small RRULE subset shared by the Add Event dialog (build/describe), the
// server (validate) and the ICS emitter. Stored on buoy_events.rrule as a
// plain RRULE value (no "RRULE:" prefix), e.g.
//   FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20270630
//   FREQ=MONTHLY;BYDAY=2TU;COUNT=10
//   FREQ=MONTHLY;BYDAY=-1FR
// Supported: FREQ DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL 1-99, BYDAY (plain day
// codes for WEEKLY; one ordinal day for MONTHLY, 1-4 or -1 = last), and at
// most one of UNTIL (date-only YYYYMMDD, inclusive) or COUNT (1-999).
// Anything else is rejected so the planner and the phone always agree.

export type RepeatFreq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
export type RepeatPreset =
  | "none"
  | "daily"
  | "weekly"
  | "fortnightly"
  | "monthly"
  | "yearly"
  | "custom";
export type MonthlyMode = "day" | "nth" | "last";
export type RepeatEnds = "never" | "until" | "count";

export interface RepeatSpec {
  preset: RepeatPreset;
  // Custom fields (also used to carry ends for presets).
  freq: RepeatFreq;
  interval: number;
  byDay: string[]; // WEEKLY only, e.g. ["MO","TH"]
  monthlyMode: MonthlyMode;
  ends: RepeatEnds;
  until: string; // YYYY-MM-DD
  count: number;
}

export const DAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const DAY_SHORT: Record<string, string> = {
  MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat", SU: "Sun",
};
const DAY_LONG: Record<string, string> = {
  MO: "Monday", TU: "Tuesday", WE: "Wednesday", TH: "Thursday", FR: "Friday", SA: "Saturday", SU: "Sunday",
};
const ORDINAL: Record<string, string> = { "1": "first", "2": "second", "3": "third", "4": "fourth", "-1": "last" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function defaultRepeatSpec(): RepeatSpec {
  return {
    preset: "none", freq: "WEEKLY", interval: 1, byDay: [], monthlyMode: "day",
    ends: "never", until: "", count: 10,
  };
}

/** Day code (MO..SU) for a YYYY-MM-DD calendar date. */
export function dayCodeOf(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return DAY_CODES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** Ordinal week of the month for a date (1-5) and whether it is the last such weekday. */
export function weekdayOrdinal(ymd: string): { n: number; isLast: boolean } {
  const [y, m, d] = ymd.split("-").map(Number);
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { n: Math.ceil(d / 7), isLast: d + 7 > dim };
}

function compactDate(ymd: string): string {
  return ymd.replace(/-/g, "");
}

/** Build an RRULE value from the dialog state. Returns null for "does not repeat". */
export function buildRrule(spec: RepeatSpec, startYmd: string): string | null {
  if (spec.preset === "none") return null;
  const parts: string[] = [];
  let freq: RepeatFreq;
  let interval = 1;
  let byDay: string | null = null;
  switch (spec.preset) {
    case "daily": freq = "DAILY"; break;
    case "weekly": freq = "WEEKLY"; break;
    case "fortnightly": freq = "WEEKLY"; interval = 2; break;
    case "monthly": freq = "MONTHLY"; break;
    case "yearly": freq = "YEARLY"; break;
    default: {
      freq = spec.freq;
      interval = Math.min(99, Math.max(1, Math.floor(spec.interval) || 1));
      if (freq === "WEEKLY") {
        const days = DAY_CODES.filter((c) => spec.byDay.includes(c));
        // Monday-first order reads naturally.
        const ordered = [...days.filter((c) => c !== "SU"), ...days.filter((c) => c === "SU")];
        if (ordered.length && !(ordered.length === 1 && ordered[0] === dayCodeOf(startYmd))) {
          byDay = ordered.join(",");
        }
      } else if (freq === "MONTHLY" && spec.monthlyMode !== "day") {
        const code = dayCodeOf(startYmd);
        const { n } = weekdayOrdinal(startYmd);
        byDay = spec.monthlyMode === "last" ? `-1${code}` : `${Math.min(n, 4)}${code}`;
      }
    }
  }
  parts.push(`FREQ=${freq}`);
  if (interval > 1) parts.push(`INTERVAL=${interval}`);
  if (byDay) parts.push(`BYDAY=${byDay}`);
  if (spec.ends === "until" && /^\d{4}-\d{2}-\d{2}$/.test(spec.until)) {
    parts.push(`UNTIL=${compactDate(spec.until)}`);
  } else if (spec.ends === "count") {
    parts.push(`COUNT=${Math.min(999, Math.max(1, Math.floor(spec.count) || 1))}`);
  }
  return parts.join(";");
}

export interface ParsedRule {
  freq: RepeatFreq;
  interval: number;
  byDay: string[]; // WEEKLY plain codes, or one ordinal code for MONTHLY ("2TU")
  until: string | null; // YYYYMMDD
  count: number | null;
}

/** Strict parser for the supported subset. Throws on anything else. */
export function parseRrule(value: string): ParsedRule {
  const raw = String(value ?? "").trim().replace(/^RRULE:/i, "");
  if (!raw) throw new Error("repeat rule empty");
  if (raw.length > 200) throw new Error("repeat rule too long");
  const map: Record<string, string> = {};
  for (const part of raw.split(";")) {
    if (!part) continue;
    const [k, v] = part.split("=");
    if (!k || v == null || v === "") throw new Error("repeat rule malformed");
    const key = k.toUpperCase();
    if (key in map) throw new Error(`repeat rule repeats ${key}`);
    map[key] = v.toUpperCase();
  }
  const allowed = new Set(["FREQ", "INTERVAL", "BYDAY", "UNTIL", "COUNT"]);
  for (const k of Object.keys(map)) if (!allowed.has(k)) throw new Error(`repeat rule: ${k} not supported`);
  const freq = map.FREQ as RepeatFreq;
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) throw new Error("repeat rule: FREQ must be DAILY, WEEKLY, MONTHLY or YEARLY");
  let interval = 1;
  if (map.INTERVAL != null) {
    if (!/^\d{1,2}$/.test(map.INTERVAL) || +map.INTERVAL < 1) throw new Error("repeat rule: INTERVAL must be 1-99");
    interval = +map.INTERVAL;
  }
  let byDay: string[] = [];
  if (map.BYDAY != null) {
    const items = map.BYDAY.split(",");
    if (freq === "WEEKLY") {
      if (!items.every((c) => (DAY_CODES as readonly string[]).includes(c))) throw new Error("repeat rule: bad weekday");
      if (new Set(items).size !== items.length) throw new Error("repeat rule: duplicate weekday");
      byDay = items;
    } else if (freq === "MONTHLY") {
      if (items.length !== 1 || !/^(-1|[1-4])(MO|TU|WE|TH|FR|SA|SU)$/.test(items[0])) {
        throw new Error("repeat rule: monthly BYDAY must be one of 1-4 or -1 plus a weekday");
      }
      byDay = items;
    } else {
      throw new Error("repeat rule: BYDAY only for weekly or monthly");
    }
  }
  if (map.UNTIL != null && map.COUNT != null) throw new Error("repeat rule: use UNTIL or COUNT, not both");
  let until: string | null = null;
  if (map.UNTIL != null) {
    if (!/^\d{8}$/.test(map.UNTIL)) throw new Error("repeat rule: UNTIL must be YYYYMMDD");
    until = map.UNTIL;
  }
  let count: number | null = null;
  if (map.COUNT != null) {
    if (!/^\d{1,3}$/.test(map.COUNT) || +map.COUNT < 1) throw new Error("repeat rule: COUNT must be 1-999");
    count = +map.COUNT;
  }
  return { freq, interval, byDay, until, count };
}

/** Canonical string form (validates). */
export function normaliseRrule(value: string): string {
  const r = parseRrule(value);
  const parts = [`FREQ=${r.freq}`];
  if (r.interval > 1) parts.push(`INTERVAL=${r.interval}`);
  if (r.byDay.length) parts.push(`BYDAY=${r.byDay.join(",")}`);
  if (r.until) parts.push(`UNTIL=${r.until}`);
  if (r.count) parts.push(`COUNT=${r.count}`);
  return parts.join(";");
}

/** Turn a stored rule back into dialog state (for editing). */
export function specFromRrule(value: string | null | undefined): RepeatSpec {
  const spec = defaultRepeatSpec();
  if (!value) return spec;
  let r: ParsedRule;
  try { r = parseRrule(value); } catch { return spec; }
  spec.freq = r.freq;
  spec.interval = r.interval;
  if (r.until) {
    spec.ends = "until";
    spec.until = `${r.until.slice(0, 4)}-${r.until.slice(4, 6)}-${r.until.slice(6, 8)}`;
  } else if (r.count) {
    spec.ends = "count";
    spec.count = r.count;
  }
  if (r.freq === "MONTHLY" && r.byDay.length) {
    spec.monthlyMode = r.byDay[0].startsWith("-1") ? "last" : "nth";
  } else if (r.freq === "WEEKLY") {
    spec.byDay = r.byDay;
  }
  const simple = r.byDay.length === 0;
  if (simple && r.interval === 1) {
    spec.preset = ({ DAILY: "daily", WEEKLY: "weekly", MONTHLY: "monthly", YEARLY: "yearly" } as const)[r.freq];
  } else if (simple && r.interval === 2 && r.freq === "WEEKLY") {
    spec.preset = "fortnightly";
  } else {
    spec.preset = "custom";
  }
  return spec;
}

function fmtYmd(compact: string): string {
  const y = compact.slice(0, 4), m = +compact.slice(4, 6), d = +compact.slice(6, 8);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** Plain-English summary, e.g. "Every 2 weeks on Mon, Thu, until 30 Jun 2027". */
export function describeRrule(value: string | null | undefined, startYmd?: string): string {
  if (!value) return "Does not repeat";
  let r: ParsedRule;
  try { r = parseRrule(value); } catch { return "Repeats (custom rule)"; }
  const unit = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" }[r.freq];
  let text: string;
  if (r.freq === "WEEKLY" && r.interval === 2 && !r.byDay.length) text = "Every fortnight";
  else if (r.interval === 1) text = { DAILY: "Daily", WEEKLY: "Weekly", MONTHLY: "Monthly", YEARLY: "Yearly" }[r.freq];
  else text = `Every ${r.interval} ${unit}s`;
  if (r.freq === "WEEKLY" && r.byDay.length) {
    text += ` on ${r.byDay.map((c) => DAY_SHORT[c]).join(", ")}`;
  } else if (r.freq === "WEEKLY" && startYmd) {
    text += ` on ${DAY_LONG[dayCodeOf(startYmd)]}`;
  } else if (r.freq === "MONTHLY" && r.byDay.length) {
    const m = r.byDay[0].match(/^(-1|[1-4])([A-Z]{2})$/)!;
    text += ` on the ${ORDINAL[m[1]]} ${DAY_LONG[m[2]]}`;
  } else if (r.freq === "MONTHLY" && startYmd) {
    text += ` on day ${+startYmd.slice(8, 10)}`;
  }
  if (r.until) text += `, until ${fmtYmd(r.until)}`;
  else if (r.count) text += `, ${r.count} time${r.count === 1 ? "" : "s"}`;
  return text;
}
