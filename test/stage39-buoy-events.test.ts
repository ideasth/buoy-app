// Stage 39 — Work/Personal/Social calendars, repeating events, private phone
// feeds, and local-first event parsing.
import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import {
  buildRrule, describeRrule, defaultRepeatSpec, normaliseRrule, parseRrule, specFromRrule,
} from "../shared/recurrence";
import {
  _setBuoyEventsTestDb, createBuoyEvent, patchBuoyEvent, listBuoyEvents, getBuoyEvent,
} from "../server/buoy-events-storage";
import { rowToCalEvents, withLiveAdhoc, adhocCalEvents } from "../server/buoy-events-calendar";
import { emitAdhocCategoryIcs, emitEmptyAdhocIcs } from "../server/buoy-events-ics";
import { parseIcs, expandRecurringEvents } from "../server/ics";
import { parseFreeTextEvent, parseWithLocal, chooseCategory, buildLocalPrompt } from "../server/buoy-events-parse";

const melb = (iso: string) =>
  new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne", weekday: "short", day: "2-digit", month: "2-digit",
    year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(iso));

describe("recurrence rules", () => {
  it("builds presets", () => {
    const s = defaultRepeatSpec();
    expect(buildRrule({ ...s, preset: "none" }, "2026-11-24")).toBeNull();
    expect(buildRrule({ ...s, preset: "weekly" }, "2026-11-24")).toBe("FREQ=WEEKLY");
    expect(buildRrule({ ...s, preset: "fortnightly" }, "2026-11-24")).toBe("FREQ=WEEKLY;INTERVAL=2");
    expect(buildRrule({ ...s, preset: "monthly", ends: "count", count: 6 }, "2026-11-24")).toBe("FREQ=MONTHLY;COUNT=6");
  });
  it("builds custom weekly with weekdays and an end date", () => {
    const r = buildRrule({ ...defaultRepeatSpec(), preset: "custom", freq: "WEEKLY", interval: 2, byDay: ["TH", "MO"], ends: "until", until: "2027-06-30" }, "2026-11-23");
    expect(r).toBe("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20270630");
    expect(describeRrule(r, "2026-11-23")).toBe("Every 2 weeks on Mon, Thu, until 30 Jun 2027");
  });
  it("builds custom monthly nth and last weekday", () => {
    // 24 Nov 2026 is the 4th Tuesday; 30 Nov 2026 is the last Monday.
    expect(buildRrule({ ...defaultRepeatSpec(), preset: "custom", freq: "MONTHLY", monthlyMode: "nth" }, "2026-11-24")).toBe("FREQ=MONTHLY;BYDAY=4TU");
    expect(buildRrule({ ...defaultRepeatSpec(), preset: "custom", freq: "MONTHLY", monthlyMode: "last" }, "2026-11-30")).toBe("FREQ=MONTHLY;BYDAY=-1MO");
    expect(describeRrule("FREQ=MONTHLY;BYDAY=2TU;COUNT=3")).toBe("Monthly on the second Tuesday, 3 times");
  });
  it("rejects unsupported rules", () => {
    expect(() => parseRrule("FREQ=HOURLY")).toThrow();
    expect(() => parseRrule("FREQ=WEEKLY;UNTIL=20270101;COUNT=3")).toThrow();
    expect(() => parseRrule("FREQ=DAILY;BYDAY=MO")).toThrow();
    expect(() => parseRrule("FREQ=WEEKLY;BYSETPOS=1")).toThrow();
    expect(normaliseRrule("freq=weekly;byday=mo,we")).toBe("FREQ=WEEKLY;BYDAY=MO,WE");
  });
  it("round-trips into the dialog state", () => {
    expect(specFromRrule("FREQ=WEEKLY;INTERVAL=2").preset).toBe("fortnightly");
    const c = specFromRrule("FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20271231");
    expect(c.preset).toBe("custom");
    expect(c.monthlyMode).toBe("last");
    expect(c.until).toBe("2027-12-31");
  });
});

describe("storage: categories, migration, rrule", () => {
  beforeEach(() => {
    _setBuoyEventsTestDb(new Database(":memory:"));
  });
  it("accepts social, rejects family", () => {
    const ev = createBuoyEvent({ category: "social", title: "Drinks", start_utc: "2026-11-27T08:00:00.000Z", end_utc: "2026-11-27T10:00:00.000Z" });
    expect(ev.category).toBe("social");
    expect(() => createBuoyEvent({ category: "family" as any, title: "x", start_utc: "2026-11-27T08:00:00.000Z", end_utc: "2026-11-27T09:00:00.000Z" })).toThrow();
  });
  it("stores, normalises and clears a repeat rule", () => {
    const ev = createBuoyEvent({ category: "oliver_work", title: "MDM", start_utc: "2026-11-25T22:00:00.000Z", end_utc: "2026-11-25T23:00:00.000Z", rrule: "freq=weekly;interval=2" });
    expect(ev.rrule).toBe("FREQ=WEEKLY;INTERVAL=2");
    expect(patchBuoyEvent(ev.id, { rrule: null })!.rrule).toBeNull();
    expect(() => patchBuoyEvent(ev.id, { rrule: "FREQ=SECONDLY" })).toThrow();
  });
  it("migrates an old table: family -> personal, adds rrule", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE buoy_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL CHECK (category IN ('oliver_work','oliver_personal','family')),
      title TEXT NOT NULL, start_utc TEXT NOT NULL, end_utc TEXT NOT NULL,
      all_day INTEGER NOT NULL DEFAULT 0, location TEXT, notes TEXT, added_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT);
      INSERT INTO buoy_events (category, title, start_utc, end_utc) VALUES ('family','School concert','2026-12-01T08:00:00Z','2026-12-01T09:00:00Z');
      INSERT INTO buoy_events (category, title, start_utc, end_utc) VALUES ('oliver_work','Clinic','2026-12-02T22:00:00Z','2026-12-02T23:00:00Z');`);
    _setBuoyEventsTestDb(db);
    expect(getBuoyEvent(1)!.category).toBe("oliver_personal");
    expect(getBuoyEvent(2)!.category).toBe("oliver_work");
    expect(getBuoyEvent(1)!.rrule).toBeNull();
    // Idempotent and social now allowed.
    _setBuoyEventsTestDb(db);
    expect(createBuoyEvent({ category: "social", title: "BBQ", start_utc: "2026-12-05T04:00:00Z", end_utc: "2026-12-05T06:00:00Z" }).id).toBe(3);
  });
  it("lists a repeating series that began before the window", () => {
    createBuoyEvent({ category: "oliver_personal", title: "Cello", start_utc: "2026-01-06T08:00:00.000Z", end_utc: "2026-01-06T09:00:00.000Z", rrule: "FREQ=WEEKLY" });
    const rows = listBuoyEvents({ fromUtc: "2026-11-01T00:00:00Z", toUtc: "2026-12-01T00:00:00Z" });
    expect(rows.map((r) => r.title)).toEqual(["Cello"]);
  });
});

describe("expansion into planner events", () => {
  beforeEach(() => {
    _setBuoyEventsTestDb(new Database(":memory:"));
  });
  it("keeps local time across the October daylight-saving change", () => {
    // Tue 29 Sep 2026 18:30 AEST (08:30Z) weekly x3 -> 6 Oct and 13 Oct are AEDT.
    const ev = createBuoyEvent({ category: "oliver_personal", title: "Choir", start_utc: "2026-09-29T08:30:00.000Z", end_utc: "2026-09-29T10:00:00.000Z", rrule: "FREQ=WEEKLY;COUNT=3" });
    const occ = rowToCalEvents(ev, Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1));
    expect(occ).toHaveLength(3);
    for (const o of occ) expect(melb(o.start)).toMatch(/18:30/);
    expect(occ[2].start).toBe("2026-10-13T07:30:00.000Z");
    expect(occ.every((o) => o.adhocId === ev.id && o.adhocRrule === "FREQ=WEEKLY;COUNT=3")).toBe(true);
    expect(occ[1].adhocSeriesStart).toBe("2026-09-29T08:30:00.000Z");
  });
  it("expands custom weekdays and monthly nth weekday", () => {
    const a = createBuoyEvent({ category: "oliver_work", title: "Ward round", start_utc: "2026-11-22T21:00:00.000Z", end_utc: "2026-11-22T22:00:00.000Z", rrule: "FREQ=WEEKLY;BYDAY=MO,TH;COUNT=4" });
    const days = rowToCalEvents(a, Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1)).map((o) => melb(o.start).slice(0, 3));
    expect(days).toEqual(["Mon", "Thu", "Mon", "Thu"]);
    // 2nd Tuesday: 10 Nov 2026 10:00 AEDT.
    const b = createBuoyEvent({ category: "oliver_work", title: "Board", start_utc: "2026-11-09T23:00:00.000Z", end_utc: "2026-11-10T00:00:00.000Z", rrule: "FREQ=MONTHLY;BYDAY=2TU;COUNT=3" });
    const dates = rowToCalEvents(b, Date.UTC(2026, 0, 1), Date.UTC(2028, 0, 1)).map((o) => melb(o.start));
    expect(dates[1]).toMatch(/08\/12\/2026/);
    expect(dates[2]).toMatch(/12\/01\/2027/);
    // Last Friday.
    const c = createBuoyEvent({ category: "social", title: "Drinks", start_utc: "2026-11-27T07:00:00.000Z", end_utc: "2026-11-27T09:00:00.000Z", rrule: "FREQ=MONTHLY;BYDAY=-1FR;COUNT=2" });
    expect(melb(rowToCalEvents(c, Date.UTC(2026, 0, 1), Date.UTC(2028, 0, 1))[1].start)).toMatch(/25\/12\/2026/);
  });
  it("expands all-day repeats without date drift", () => {
    const ev = createBuoyEvent({ category: "oliver_personal", title: "Bins", start_utc: "2026-11-24T00:00:00.000Z", end_utc: "2026-11-25T00:00:00.000Z", all_day: 1, rrule: "FREQ=WEEKLY;UNTIL=20261215" });
    const occ = rowToCalEvents(ev, Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1));
    expect(occ.map((o) => o.start.slice(0, 10))).toEqual(["2026-11-24", "2026-12-01", "2026-12-08", "2026-12-15"]);
    expect(occ.every((o) => o.allDay)).toBe(true);
  });
  it("replaces stale roster copies with live database events", () => {
    createBuoyEvent({ category: "oliver_work", title: "Live", start_utc: "2026-11-25T22:00:00.000Z", end_utc: "2026-11-25T23:00:00.000Z" });
    const merged = withLiveAdhoc([
      { uid: "buoy-adhoc-oliver_work-99@buoy", summary: "Stale", start: "2026-11-01T00:00:00Z", end: "2026-11-01T01:00:00Z", allDay: false },
      { uid: "roster-1@build", summary: "Clinic", start: "2026-11-02T00:00:00Z", end: "2026-11-02T01:00:00Z", allDay: false },
    ], { fromMs: Date.UTC(2026, 0, 1), toMs: Date.UTC(2027, 0, 1) });
    expect(merged.map((e) => e.summary)).toEqual(["Clinic", "Live"]);
    expect(adhocCalEvents({ fromMs: Date.UTC(2026, 0, 1), toMs: Date.UTC(2027, 0, 1) })).toHaveLength(1);
  });
});

describe("private phone feeds", () => {
  beforeEach(() => {
    _setBuoyEventsTestDb(new Database(":memory:"));
  });
  it("emits TZID times, RRULE with UTC UNTIL, and a VTIMEZONE", () => {
    const ev = createBuoyEvent({ category: "social", title: "Book club", start_utc: "2026-11-26T08:00:00.000Z", end_utc: "2026-11-26T10:00:00.000Z", rrule: "FREQ=MONTHLY;BYDAY=4TH;UNTIL=20270630", location: "Carlton, VIC" });
    const ics = emitAdhocCategoryIcs("social", [ev]);
    expect(ics).toContain("X-WR-CALNAME:Buoy Social");
    expect(ics).toContain("BEGIN:VTIMEZONE");
    expect(ics).toContain("DTSTART;TZID=Australia/Melbourne:20261126T190000");
    expect(ics).toContain("RRULE:FREQ=MONTHLY;BYDAY=4TH;UNTIL=20270630T135959Z");
    expect(ics).toContain("LOCATION:Carlton\\, VIC");
    // Our own parser reads it back and expands to the same local time.
    const parsed = parseIcs(ics);
    const occ = expandRecurringEvents(parsed, Date.UTC(2026, 0, 1), Date.UTC(2028, 0, 1));
    expect(occ.length).toBe(8); // Nov 2026 .. Jun 2027
    for (const o of occ) expect(melb(o.start)).toMatch(/19:00/);
  });
  it("legacy roster endpoints are empty", () => {
    const ics = emitEmptyAdhocIcs("Buoy Adhoc — Oliver Work");
    expect(ics).not.toContain("BEGIN:VEVENT");
    expect(ics).toContain("END:VCALENDAR");
  });
});

describe("local-first parsing", () => {
  const REF = "2026-11-23T01:00:00.000Z"; // Mon 23 Nov 2026 12:00 AEDT

  it("converts local wall-clock to UTC and reads repeats", async () => {
    const out = await parseWithLocal("Physio every Tuesday 7.30am for 45 min until end of Feb", REF, async () => JSON.stringify({
      title: "Physio", start_local: "2026-11-24T07:30", end_local: "2026-11-24T08:15", all_day: false,
      location: "", notes: "", is_work: false,
      repeat: { freq: "weekly", interval: 1, weekdays: ["TU"], monthly_nth: 0, until: "2027-02-28", count: 0 },
      confidence: "high", warnings: [],
    }));
    expect(out.engine).toBe("local");
    expect(out.start_utc).toBe("2026-11-23T20:30:00.000Z");
    expect(out.end_utc).toBe("2026-11-23T21:15:00.000Z");
    expect(out.category).toBe("oliver_personal");
    expect(out.rrule).toBe("FREQ=WEEKLY;BYDAY=TU;UNTIL=20270228");
  });
  it("all-day dates stay as floating midnights", async () => {
    const out = await parseWithLocal("Conference day 3 Dec", REF, async () => JSON.stringify({
      title: "Conference", start_local: "2026-12-03T00:00", end_local: "2026-12-04T00:00", all_day: true,
      is_work: true, repeat: { freq: "none" }, confidence: "medium", warnings: ["assumed all day"],
    }));
    expect(out.start_utc).toBe("2026-12-03T00:00:00.000Z");
    expect(out.end_utc).toBe("2026-12-04T00:00:00.000Z");
    expect(out.category).toBe("oliver_work");
    expect(out.rrule).toBeNull();
  });
  it("falls back to Sonar when the local model fails", async () => {
    const out = await parseFreeTextEvent("Dinner with Kate Friday 7pm social", REF, {
      localCall: async () => { throw new Error("ollama HTTP 500"); },
      sonarCall: async () => ({
        title: "Dinner with Kate", start_utc: "2026-11-27T08:00:00Z", end_utc: "2026-11-27T09:00:00Z",
        all_day: false, location: "", notes: "", confidence: "high", warnings: [], is_work: false,
      }),
    });
    expect(out.engine).toBe("sonar");
    expect(out.category).toBe("social");
    expect(out.warnings.join(" ")).toMatch(/local AI was unavailable/);
  });
  it("falls back when the local model returns junk", async () => {
    const out = await parseFreeTextEvent("Theatre list Wed", REF, {
      localCall: async () => "not json",
      sonarCall: async () => ({
        title: "Theatre list", start_utc: "2026-11-24T22:00:00Z", end_utc: "2026-11-24T23:00:00Z",
        all_day: false, location: "", notes: "", confidence: "medium", warnings: [],
      }),
    });
    expect(out.engine).toBe("sonar");
    expect(out.category).toBe("oliver_work"); // keyword fallback
  });
  it("category defaults", () => {
    expect(chooseCategory("clinic at Elgin House", undefined)).toBe("oliver_work");
    expect(chooseCategory("haircut", undefined)).toBe("oliver_personal");
    expect(chooseCategory("social: trivia night", true)).toBe("social");
  });
  it("prompt carries a Melbourne date table", () => {
    const p = buildLocalPrompt("x", REF);
    expect(p).toContain("Mon 2026-11-23 (today)");
    expect(p).toContain("Tue 2026-11-24 (tomorrow)");
  });
});
