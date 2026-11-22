// Stage 39 — Buoy adhoc events as planner CalEvents, with repeats expanded.
//
// Used by the planner (getMergedPlannerEvents), availability and private.ics
// so events added in Buoy count straight away, without waiting for the
// build_calendars.py rebuild. Any adhoc copies still sitting in the master
// roster ICS (from before Stage 39) are dropped in favour of the database rows,
// so nothing shows twice.

import type { CalEvent } from "./ics";
import { classifyEventSource, expandRecurringEvents } from "./ics";
import { listBuoyEvents, type BuoyEvent } from "./buoy-events-storage";

const DAY = 86_400_000;

export function adhocUid(row: Pick<BuoyEvent, "category" | "id">): string {
  return `buoy-adhoc-${row.category.replace(/_/g, "-")}-${row.id}@buoy`;
}

export function rowToCalEvents(row: BuoyEvent, fromMs: number, toMs: number): CalEvent[] {
  const base: CalEvent = {
    uid: adhocUid(row),
    summary: row.title,
    start: new Date(row.start_utc).toISOString(),
    end: new Date(row.end_utc).toISOString(),
    allDay: !!row.all_day,
    description: row.notes || undefined,
    location: row.location || undefined,
    source: "adhoc",
    adhocId: row.id,
    adhocCategory: row.category,
    ...(row.rrule
      ? {
          adhocRrule: row.rrule,
          adhocSeriesStart: new Date(row.start_utc).toISOString(),
          adhocSeriesEnd: new Date(row.end_utc).toISOString(),
        }
      : {}),
  };
  if (!row.rrule) return [base];
  // All-day rows are stored as floating UTC midnights; expand them in UTC so
  // the date never drifts. Timed rows expand on Melbourne wall-clock so a
  // 9am event stays 9am across daylight-saving changes.
  const seed: CalEvent = {
    ...base,
    allDay: false,
    tzid: row.all_day ? "UTC" : "Australia/Melbourne",
    rrule: row.rrule,
  };
  return expandRecurringEvents([seed], fromMs, toMs).map((o) => {
    const { rrule: _r, tzid: _t, exdates: _x, recurrenceId: _rid, ...e } = o;
    return { ...e, allDay: !!row.all_day };
  });
}

export function adhocCalEvents(opts: { fromMs?: number; toMs?: number } = {}): CalEvent[] {
  const now = Date.now();
  const fromMs = opts.fromMs ?? now - 400 * DAY;
  const toMs = opts.toMs ?? now + 550 * DAY;
  const rows = listBuoyEvents({
    fromUtc: new Date(fromMs).toISOString(),
    toUtc: new Date(toMs).toISOString(),
  });
  const out: CalEvent[] = [];
  for (const row of rows) out.push(...rowToCalEvents(row, fromMs, toMs));
  return out;
}

/** Drop stale adhoc copies from feed events, then append the live database events. */
export function withLiveAdhoc(feedEvents: CalEvent[], opts: { fromMs?: number; toMs?: number } = {}): CalEvent[] {
  const kept = feedEvents.filter((e) => classifyEventSource(e.uid) !== "adhoc");
  try {
    return [...kept, ...adhocCalEvents(opts)];
  } catch (e) {
    console.warn("[adhoc] failed to merge Buoy events:", (e as Error).message);
    return kept;
  }
}
