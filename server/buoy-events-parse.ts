// Free-text event parser.
//
// Stage 39: Buoy's local model on the VPS (Ollama, same one email triage
// uses) is tried first, so the text never leaves the server. If it is down,
// slow or returns something unusable, Perplexity Sonar is the fallback. The
// response says which engine was used (engine: "local" | "sonar").
// The local model returns Melbourne wall-clock times; the conversion to UTC
// is done in code (small models are unreliable at timezone arithmetic).
//
// Original notes (Sonar):
// Takes a natural-language event description ("Coffee with Sam next Thurs 3pm
// at Higher Ground") and returns structured event fields the frontend can
// pre-fill in the Add Event dialog. The user then confirms before we persist.
//
// Uses the baked Perplexity key that already ships with the Coach page. If no
// key is available (local dev without VPS bake), the endpoint returns 503.
//
// Contract:
//   POST /api/events/parse   { text: string, referenceDate?: ISO string }
//   200  { title, start_utc, end_utc, all_day, location, notes, confidence, warnings,
//          category, rrule, engine }
//   400  { error: "text required" }
//   503  { error: "parse service unavailable" }
//   502  { error: "parse failed", details }
//
// The reference date is what the LLM should interpret "next Thursday", "tomorrow"
// etc against. Frontend sends the current Melbourne wall-clock so relative dates
// resolve correctly regardless of server timezone.

import { BAKED_PERPLEXITY_KEY } from "./baked-llm-keys";
import { zonedWallClockToUtc } from "./ics";
import { normaliseRrule } from "@shared/recurrence";

const PERPLEXITY_URL = "https://api.perplexity.ai/chat/completions";

// Small, fast model. Free-text event parsing doesn't need deep reasoning.
const PARSE_MODEL = "sonar";

export interface ParsedEvent {
  title: string;
  start_utc: string;   // ISO 8601 UTC
  end_utc: string;     // ISO 8601 UTC
  all_day: boolean;
  location: string;
  notes: string;
  confidence: "high" | "medium" | "low";
  warnings: string[];
  // Stage 39 additions.
  category: "oliver_work" | "oliver_personal" | "social";
  rrule: string | null;
  engine: "local" | "sonar";
}

export interface ParseOptions {
  ollamaUrl?: string;
  ollamaModel?: string;
  localTimeoutMs?: number;
  // Test seams.
  localCall?: (prompt: string) => Promise<string>;
  sonarCall?: (text: string, referenceDate: string) => Promise<Omit<ParsedEvent, "category" | "rrule" | "engine"> & { is_work?: boolean }>;
}

function getApiKey(): string {
  return process.env.PERPLEXITY_API_KEY || BAKED_PERPLEXITY_KEY || "";
}

function buildPrompt(text: string, referenceDate: string): string {
  return `You extract calendar event details from free text.

Reference date/time (Melbourne, Australia/Melbourne): ${referenceDate}

Interpret relative dates ("tomorrow", "next Thursday", "Friday", "in two weeks") against this reference. Assume Melbourne local time for all wall-clock times unless a timezone is explicitly stated.

General rules:
- If the text mentions no time and no all-day marker, assume 09:00 local for 1 hour.
- If it says "all day" or gives only a date, set all_day=true and use midnight-to-midnight in Melbourne time.
- If a duration is given ("for 30 min", "2 hours"), use it; else default to 60 minutes.
- location: the venue and address if given ("Higher Ground, 650 Spencer St"), not the whole city.
- notes: anything meaningful that isn't title/time/location (booking reference, contact numbers, room count, guest count). Empty string if none.
- warnings: list any assumptions you made ("assumed 9am start", "guessed year=2026", "multi-day booking — verify checkout time").

Title selection (prefer venue/organisation over time-words):
- Prefer the venue or organisation name from the first line of a pasted itinerary ("Holiday Inn Express Sydney Airport", "Qantas QF400", "Frances Perry House").
- Do NOT use time-words as the title ("Check in", "Boarding", "Doors open", "Arrival", "Departure") — those are activity labels, not events.
- For casual notes without a venue ("coffee with Sam"), use a short imperative title ("Coffee with Sam").
- Strip location, time, and person-count words from the title.

Multi-day booking pattern (CRITICAL):
When the text describes a booking that spans multiple days with distinct check-in/check-out or arrival/departure markers, emit ONE event spanning the whole booking, not two separate events, and not one same-day event.
- Recognise patterns: "Check in X / Check out Y" with a date range "Dates A-B" or "A to B".
- start_utc = first date (A) at the check-in / arrival / start time.
- end_utc = last date (B) at the check-out / departure / end time.
- title = venue/organisation name.
- Add warning "multi-day booking — verify checkout time" and set confidence="medium".

Confidence:
- "high" only when date, time, and title are all unambiguously stated in the text.
- "medium" when you picked a default (duration, year, checkout time) or applied the multi-day booking pattern.
- "low" when the input is genuinely ambiguous.

Example (multi-day hotel booking):
Input:
  Holiday Inn Express Sydney Airport
  2-12 Sarah Street, Mascot, NSW 2020
  Reservations: 1-888-465-4329
  Check in 2:00 pm / Check out 10:00 am
  Dates Aug 9-10, 2026
  1 room, 1 guest
Output (with reference year 2026, Melbourne local):
  title: "Holiday Inn Express Sydney Airport"
  start_utc: "2026-08-09T04:00:00Z"   (9 Aug 14:00 AEST)
  end_utc:   "2026-08-10T00:00:00Z"   (10 Aug 10:00 AEST)
  all_day: false
  location: "2-12 Sarah Street, Mascot, NSW 2020"
  notes: "Reservations 1-888-465-4329. 1 room, 1 guest."
  confidence: "medium"
  warnings: ["multi-day booking — verify checkout time"]

is_work: true if this is a work or professional commitment (clinic, theatre, hospital, meeting, medicolegal, conference, college/RANZCOG, teaching), false otherwise.

Return ONLY a JSON object with these exact keys: title, start_utc, end_utc, all_day, location, notes, confidence, warnings, is_work.
Both start_utc and end_utc MUST be ISO 8601 with a trailing Z (UTC).

Text to parse:
"""
${text}
"""`;
}

async function parseWithSonar(
  text: string,
  referenceDateIso: string,
): Promise<Omit<ParsedEvent, "category" | "rrule" | "engine"> & { is_work?: boolean }> {
  const key = getApiKey();
  if (!key) {
    const err: any = new Error("parse service unavailable");
    err.status = 503;
    throw err;
  }

  // Perplexity's chat/completions API requires json_schema (not json_object)
  // for structured JSON. See https://docs.perplexity.ai/api-reference/structured-outputs.
  const body = {
    model: PARSE_MODEL,
    messages: [
      {
        role: "system",
        content:
          "You are a strict JSON extractor. Return only a single JSON object, no prose, no markdown fences.",
      },
      { role: "user", content: buildPrompt(text, referenceDateIso) },
    ],
    temperature: 0.1,
    max_tokens: 400,
    disable_search: true,
    response_format: {
      type: "json_schema" as const,
      json_schema: {
        schema: {
          type: "object",
          properties: {
            title: { type: "string" },
            start_utc: { type: "string" },
            end_utc: { type: "string" },
            all_day: { type: "boolean" },
            location: { type: ["string", "null"] },
            notes: { type: ["string", "null"] },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            warnings: { type: "array", items: { type: "string" } },
            is_work: { type: "boolean" },
          },
          required: [
            "title",
            "start_utc",
            "end_utc",
            "all_day",
            "confidence",
            "warnings",
          ],
          additionalProperties: false,
        },
      },
    },
  };

  const resp = await fetch(PERPLEXITY_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    const err: any = new Error(`parse failed: ${resp.status}`);
    err.status = 502;
    err.details = detail.slice(0, 500);
    throw err;
  }

  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content?.trim() ?? "";
  if (!content) {
    const err: any = new Error("empty parse response");
    err.status = 502;
    throw err;
  }

  // Guard against models that wrap JSON in ```json ... ``` fences even when
  // response_format=json_object is requested.
  const stripped = content
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: any;
  try {
    parsed = JSON.parse(stripped);
  } catch (e) {
    const err: any = new Error("model returned invalid JSON");
    err.status = 502;
    err.details = stripped.slice(0, 500);
    throw err;
  }

  // Normalise + validate.
  const out = {
    is_work: typeof parsed.is_work === "boolean" ? parsed.is_work : undefined,
    title: String(parsed.title ?? "").trim(),
    start_utc: String(parsed.start_utc ?? "").trim(),
    end_utc: String(parsed.end_utc ?? "").trim(),
    all_day: Boolean(parsed.all_day),
    location: String(parsed.location ?? "").trim(),
    notes: String(parsed.notes ?? "").trim(),
    confidence:
      parsed.confidence === "high" || parsed.confidence === "low"
        ? (parsed.confidence as "high" | "low")
        : ("medium" as const),
    warnings: Array.isArray(parsed.warnings)
      ? parsed.warnings.map((w: any) => String(w).slice(0, 200))
      : [],
  };
  if (!out.title || !out.start_utc || !out.end_utc) {
    const err: any = new Error("model returned incomplete event");
    err.status = 502;
    err.details = JSON.stringify(parsed).slice(0, 500);
    throw err;
  }
  // Sanity-check ISO 8601-ish
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(out.start_utc) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(out.end_utc)) {
    const err: any = new Error("model returned non-ISO timestamps");
    err.status = 502;
    err.details = `start=${out.start_utc} end=${out.end_utc}`;
    throw err;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stage 39 — local model (Ollama) first, Sonar fallback.
// ---------------------------------------------------------------------------

const WORK_WORDS = /\b(clinic|theatre|theater|surgery|operating|hospital|ward|round|meeting|mdm|medico-?legal|solicitor|court|conference|congress|ranzcog|iuga|ugsa|ics|lecture|teaching|tutorial|registrar|patient|consult|elgin|monash|peninsula|frances perry|epworth|cabrini|safer care|aupfhs|credentialing|webinar|board)\b/i;

export function chooseCategory(text: string, isWork: boolean | undefined): ParsedEvent["category"] {
  if (/\bsocial\b/i.test(text)) return "social";
  if (isWork === true) return "oliver_work";
  if (isWork === false) return "oliver_personal";
  return WORK_WORDS.test(text) ? "oliver_work" : "oliver_personal";
}

function melbParts(ms: number) {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(ms));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { wd: g("weekday"), y: g("year"), m: g("month"), d: g("day"), hh: String(Number(g("hour")) % 24).padStart(2, "0"), mm: g("minute") };
}

// A short lookup table makes "next Thursday" reliable for a 7B model.
export function buildLocalPrompt(text: string, referenceDateIso: string): string {
  const ref = Date.parse(referenceDateIso) || Date.now();
  const now = melbParts(ref);
  const rows: string[] = [];
  for (let i = 0; i < 21; i++) {
    const p = melbParts(ref + i * 86_400_000);
    rows.push(`${p.wd} ${p.y}-${p.m}-${p.d}${i === 0 ? " (today)" : i === 1 ? " (tomorrow)" : ""}`);
  }
  return `Extract one calendar event from the text. Reply with JSON only.

Now in Melbourne: ${now.wd} ${now.y}-${now.m}-${now.d} ${now.hh}:${now.mm}
Next 21 days:
${rows.join("\n")}

Rules:
- Times are Melbourne local. Output start_local and end_local as "YYYY-MM-DDTHH:MM" (24-hour).
- "next <weekday>" or a bare weekday means the first such day after today in the table.
- No time given and not all-day: 09:00 for 60 minutes. Duration given: use it. Otherwise 60 minutes.
- All-day or date only: all_day true, start_local "YYYY-MM-DDT00:00", end_local = the day after the last day at "T00:00".
- title: short, e.g. "Coffee with Sam". Leave out the time, date and place words.
- location: venue or address if given, else "".
- notes: other useful details (phone, booking ref), else "".
- is_work: true for work or professional things (clinic, theatre, hospital, meeting, medicolegal, conference, teaching), else false.
- repeat: if the text says it repeats, fill it; otherwise freq "none".
  freq: "none" | "daily" | "weekly" | "monthly" | "yearly"; interval: number (2 for fortnightly);
  weekdays: list of "MO","TU","WE","TH","FR","SA","SU" (weekly only, may be empty);
  monthly_nth: 0, or 1-4 for "first..fourth <weekday> of the month", or -1 for "last <weekday>";
  until: "YYYY-MM-DD" or ""; count: number or 0.
- confidence: "high" if date, time and title are all clear; "medium" if you assumed something; "low" if unclear.
- warnings: list of assumptions you made.

JSON keys: title, start_local, end_local, all_day, location, notes, is_work, repeat, confidence, warnings.

Text:
"""
${text}
"""`;
}

function localToUtcIso(local: string, allDay: boolean): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(local.trim());
  if (!m) throw new Error(`bad local time: ${local}`);
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (allDay) return new Date(Date.UTC(y, mo - 1, d)).toISOString();
  const hh = m[4] != null ? +m[4] : 9;
  const mm = m[5] != null ? +m[5] : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) throw new Error(`bad local time: ${local}`);
  return zonedWallClockToUtc("Australia/Melbourne", y, mo, d, hh, mm, 0).toISOString();
}

function repeatToRrule(rep: any, startYmd: string): string | null {
  if (!rep || typeof rep !== "object") return null;
  const freq = String(rep.freq ?? "none").toUpperCase();
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return null;
  const parts = [`FREQ=${freq}`];
  const interval = Math.floor(Number(rep.interval) || 1);
  if (interval > 1 && interval < 100) parts.push(`INTERVAL=${interval}`);
  if (freq === "WEEKLY" && Array.isArray(rep.weekdays)) {
    const days = rep.weekdays.map((d: any) => String(d).toUpperCase().slice(0, 2)).filter((d: string) => ["MO","TU","WE","TH","FR","SA","SU"].includes(d));
    const uniq = Array.from(new Set(days));
    if (uniq.length) parts.push(`BYDAY=${uniq.join(",")}`);
  }
  if (freq === "MONTHLY") {
    const n = Math.floor(Number(rep.monthly_nth) || 0);
    if (n === -1 || (n >= 1 && n <= 4)) {
      const [y, m, d] = startYmd.split("-").map(Number);
      const code = ["SU","MO","TU","WE","TH","FR","SA"][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
      parts.push(`BYDAY=${n}${code}`);
    }
  }
  if (typeof rep.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rep.until)) parts.push(`UNTIL=${rep.until.replace(/-/g, "")}`);
  else if (Number(rep.count) >= 1) parts.push(`COUNT=${Math.min(999, Math.floor(Number(rep.count)))}`);
  try { return normaliseRrule(parts.join(";")); } catch { return null; }
}

function ollamaCall(url: string, model: string, timeoutMs: number) {
  return async (prompt: string): Promise<string> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${url}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, prompt, stream: false, format: "json", options: { temperature: 0.1, num_predict: 400 }, keep_alive: "30m" }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
      const j = (await res.json()) as { response?: string };
      return j.response ?? "";
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function parseWithLocal(
  text: string,
  referenceDateIso: string,
  call: (prompt: string) => Promise<string>,
): Promise<ParsedEvent> {
  const raw = (await call(buildLocalPrompt(text, referenceDateIso))).trim()
    .replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const j = JSON.parse(raw);
  const title = String(j.title ?? "").trim().slice(0, 200);
  const allDay = j.all_day === true || j.all_day === "true";
  if (!title || !j.start_local) throw new Error("local model returned an incomplete event");
  const startUtc = localToUtcIso(String(j.start_local), allDay);
  let endUtc: string;
  try {
    endUtc = j.end_local ? localToUtcIso(String(j.end_local), allDay) : "";
  } catch { endUtc = ""; }
  const warnings: string[] = Array.isArray(j.warnings) ? j.warnings.map((w: any) => String(w).slice(0, 200)).slice(0, 8) : [];
  if (!endUtc || endUtc <= startUtc) {
    endUtc = new Date(Date.parse(startUtc) + (allDay ? 86_400_000 : 3_600_000)).toISOString();
    warnings.push(allDay ? "assumed one day" : "assumed 60 minutes");
  }
  const startYmd = allDay ? startUtc.slice(0, 10) : (() => {
    const p = melbParts(Date.parse(startUtc)); return `${p.y}-${p.m}-${p.d}`;
  })();
  const isWork = typeof j.is_work === "boolean" ? j.is_work : undefined;
  return {
    title,
    start_utc: startUtc,
    end_utc: endUtc,
    all_day: allDay,
    location: String(j.location ?? "").trim().slice(0, 300),
    notes: String(j.notes ?? "").trim().slice(0, 2000),
    confidence: j.confidence === "high" || j.confidence === "low" ? j.confidence : "medium",
    warnings,
    category: chooseCategory(text, isWork),
    rrule: repeatToRrule(j.repeat, startYmd),
    engine: "local",
  };
}

export async function parseFreeTextEvent(
  text: string,
  referenceDateIso: string,
  opts: ParseOptions = {},
): Promise<ParsedEvent> {
  const call = opts.localCall ?? (opts.ollamaUrl && opts.ollamaModel
    ? ollamaCall(opts.ollamaUrl, opts.ollamaModel, opts.localTimeoutMs ?? 60_000)
    : null);
  let localError: string | null = null;
  if (call) {
    try {
      return await parseWithLocal(text, referenceDateIso, call);
    } catch (e: any) {
      localError = String(e?.name === "AbortError" ? "timed out" : e?.message ?? e).slice(0, 200);
      console.warn("[events/parse] local model failed, falling back to Sonar:", localError);
    }
  }
  const sonar = opts.sonarCall ?? parseWithSonar;
  const s = await sonar(text, referenceDateIso);
  const { is_work, ...rest } = s as any;
  return {
    ...rest,
    warnings: localError ? [...rest.warnings, "Buoy's local AI was unavailable, so Sonar was used"] : rest.warnings,
    category: chooseCategory(text, is_work),
    rrule: null,
    engine: "sonar",
  };
}
