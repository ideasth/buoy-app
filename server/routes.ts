import crypto from "node:crypto";
import { elginEvents, fitElginBlocks, synthElginSessions, elginStatus, storeElginIcs, validateElginIcs, rotateElginToken, checkElginToken, ELGIN_KEY } from "./elgin-feed";
import type { Express, Request, Response, NextFunction } from "express";
import type { Server } from "node:http";
import { storage, rawSqlite, legacyStatusForPmtStatus, pmtStatusForLegacyStatus } from "./storage";
import {
  insertTaskSchema,
  insertHabitSchema,
  insertHabitLogSchema,
  insertTimeBlockSchema,
  insertReflectionSchema,
  insertGoalSchema,
  insertDailyCheckInSchema,
} from "@shared/schema";
import { upsertDailyCheckIn } from "./storage";
import { getCachedEvents, getCachedEventsForFeeds, eventsForDate } from "./ics";
import { sharedFeedSpec, normaliseFeedUrl, busyOnly } from "./shared-calendar";
import { withLiveAdhoc } from "./buoy-events-calendar";
import { computeAvailableHoursThisWeek, computeAvailableHoursToday } from "./available-hours";
import { resolveTravel } from "./travel";
import { registerOnTimeRoutes } from "./ontime/routes";
import { ProjectEventStore, PROJECT_EVENT_KINDS } from "./project-events";
import { validateCapture, saveCapture, shouldClearCheck, stripProjectCheck, fileTaskToProject, type CaptureDeps } from "./capture";
import { CaptureTokenStore, shareCaptureHandler } from "./capture-tokens";
import { registerCoachRoutes } from "./coach-routes";
// Stage 19 (2026-05-16) — sibling LLM proxy. Mounted alongside Coach so it
// can reuse the same LLMAdapter abstraction. Lives at /api/llm/*.
import { registerLLMProxyRoutes } from "./llm-proxy-routes";
import { registerThreadLogRoutes } from "./thread-log";
// Stage 23 — Notes-timeline thread pointer: server-side page-title fetch.
import { resolveNoteSource } from "./thread-title";
import { computeCalmReviewAggregates } from "./calm-review";
import {
  listRelationshipsHandler,
  createRelationshipHandler,
  patchRelationshipHandler,
  deleteRelationshipHandler,
} from "./relationships-handlers";
import {
  resolveSyncSecret,
  readSyncSecretHeader as readSyncSecretHeaderShared,
} from "./sync-secret";
import { buildPlannerXlsx } from "./planner";
import {
  inferDomain,
  melbourneDateStr,
  shiftDate,
  parseIdArray,
  selectMorningEligible,
  planPark,
} from "./morning-helpers";
import { approveAsTask } from "./inbox-scanner";
import { getCurrentSession } from "./auth";
import { BAKED_SYNC_SECRET } from "./baked-secret";
import { evaluateEmailPriority } from "@shared/email-priority";
import type { Task } from "@shared/schema";
import {
  calibrate,
  estimateLast24h,
  actualLast24h,
  lastBalance,
  runs24hByType,
} from "./usage-calibration";
import { registerAdminDbRoutes } from "./admin-db";
import { handleSchedulingSearch } from "./scheduling-handlers";
import { classifyHost, isRetiredHost } from "./hostname-router";
import { makeAvailabilityRouter } from "./availability-routes";
import {
  getSetting,
  setSetting,
  rotateToken,
  KEY,
  isAllowedLandingRoute,
} from "./app-settings";
import {
  listPublicCalendarBlocks,
  createPublicCalendarBlock,
  deletePublicCalendarBlock,
} from "./calendar-blocks-storage";
import bcrypt from "bcryptjs";

// Orchestrator-only auth: protects endpoints that the cron calls from outside
// the browser. Reads the shared secret from env first, falling back to a
// build-time baked value (used for publish_website where env injection is
// not supported). In production, if neither is set, the gate FAILS CLOSED.
//
// Stage 14 (2026-05-12): the env var rename Anchor -> Buoy is staged.
// resolveSyncSecret prefers BUOY_SYNC_SECRET and falls back through
// ANCHOR_SYNC_SECRET → BAKED_SYNC_SECRET.
const SYNC_SECRET = resolveSyncSecret(process.env, BAKED_SYNC_SECRET);
const IS_PROD_ROUTES = process.env.NODE_ENV === "production";
if (!SYNC_SECRET) {
  if (IS_PROD_ROUTES) {
    console.error(
      "[buoy] FATAL: BUOY_SYNC_SECRET (or legacy ANCHOR_SYNC_SECRET) is not set in production \u2014 sync/inbox endpoints will reject all requests.",
    );
  } else {
    console.warn(
      "[buoy] BUOY_SYNC_SECRET is not set \u2014 sync/inbox endpoints are unauthenticated (dev mode).",
    );
  }
}

// Stage 14: accept either the new X-Buoy-Sync-Secret or the legacy
// X-Anchor-Sync-Secret header during the rename transition. Cron URLs
// keep working unchanged on the legacy header.
function readSyncSecretHeader(req: Request): string {
  return readSyncSecretHeaderShared(req.headers as Record<string, string | string[] | undefined>);
}

function requireOrchestrator(req: Request, res: Response): boolean {
  if (!SYNC_SECRET) {
    if (IS_PROD_ROUTES) {
      res.status(503).json({ error: "orchestrator secret not configured" });
      return false;
    }
    return true; // dev mode: no secret configured
  }
  const provided = readSyncSecretHeader(req);
  if (provided && provided === SYNC_SECRET) return true;
  res.status(401).json({ error: "orchestrator auth required" });
  return false;
}

// For read endpoints used by both the UI (user session) and the cron
// (orchestrator secret). Accepts either; rejects if neither.
function requireUserOrOrchestrator(req: Request, res: Response): boolean {
  if (SYNC_SECRET) {
    const provided = readSyncSecretHeader(req);
    if (provided && provided === SYNC_SECRET) return true;
  }
  const session = getCurrentSession(req);
  if (session) {
    (req as any).authSession = session;
    return true;
  }
  res.status(401).json({ error: "auth required" });
  return false;
}

function todayStr(): string {
  // YYYY-MM-DD in Australia/Melbourne (server runs in UTC).
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

function addDays(date: string, n: number): string {
  // Operate on UTC midnight so getUTC* fields hold the wall-clock date.
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

const REFLECTION_PROMPTS = [
  "What did you avoid today?",
  "What drained your energy?",
  "What are you proud of today?",
  "What needs to slow down?",
  "Where did time evaporate?",
  "What was today's anchor?",
  "Who did you show up for?",
  "What would yesterday-you thank you for?",
];

export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  // Stage 17 — hostname routing. The availability router is mounted first,
  // before any apex routes. (The family hostname and router were retired on
  // 9 Nov 2026; buoy-family.thinhalo.com now falls through as an unknown host.)

  const availabilityRouter = makeAvailabilityRouter();

  app.use((req: Request, res: Response, next: NextFunction) => {
    // Retired family hostname: never fall back to apex.
    if (isRetiredHost(req.hostname)) return void res.status(404).send("Not Found");
    const kind = classifyHost(req.hostname);
    if (kind === "availability") {
      return availabilityRouter(req, res, next);
    }
    // Retired family API paths: 404 rather than falling through to the SPA.
    if (req.path.startsWith("/family/api/")) {
      return void res.status(404).json({ error: "not found" });
    }
    next();
  });

  // Admin DB export/import. Both behind requireOrchestrator; import is
  // additionally gated by ANCHOR_DB_IMPORT_ENABLED=1. The sync-secret
  // predicate is used by /api/admin/health to decide whether to reveal
  // full ICS URLs (sync-secret only) vs masked URLs (cookie auth).
  const hasSyncSecret = (req: Request): boolean => {
    if (!SYNC_SECRET) return false;
    const provided = readSyncSecretHeader(req);
    return provided.length > 0 && provided === SYNC_SECRET;
  };
  registerAdminDbRoutes(
    app,
    requireOrchestrator,
    requireUserOrOrchestrator,
    hasSyncSecret,
  );

  // ---- Stage 24: Relationship Transition module ----
  // Schema + seed run once at boot; register routes on the apex app.
  try {
    const { ensureTransitionSchema, seedTransitionModule } = await import(
      "./transition-storage"
    );
    const { registerTransitionRoutes } = await import("./transition-routes");
    ensureTransitionSchema();
    seedTransitionModule();
    registerTransitionRoutes(app);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[transition] failed to initialise Stage 24 module:", err);
  }

  // ---- Tasks ----
  app.get("/api/tasks", (_req, res) => res.json(storage.listTasks()));

  app.post("/api/tasks", (req, res) => {
    const parsed = insertTaskSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.message });
    res.json(storage.createTask(parsed.data));
  });

  app.patch("/api/tasks/:id", (req, res) => {
    const id = Number(req.params.id);
    // Stage 26b — engaging with a captured item clears its "check" tag.
    const body = { ...(req.body ?? {}) };
    if (shouldClearCheck(storage.getTask(id) as any, body)) body.tag = null;
    const updated = storage.updateTask(id, body);
    if (!updated) return res.status(404).json({ message: "not found" });
    res.json(updated);
  });

  app.delete("/api/tasks/:id", (req, res) => {
    storage.deleteTask(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Top three ----
  app.get("/api/top-three", (req, res) => {
    const date = (req.query.date as string) || todayStr();
    res.json(storage.getTopThree(date) ?? { date, taskId1: null, taskId2: null, taskId3: null, lockedAt: null });
  });

  app.put("/api/top-three", (req, res) => {
    const date = (req.body.date as string) || todayStr();
    const ids = {
      taskId1: req.body.taskId1 ?? null,
      taskId2: req.body.taskId2 ?? null,
      taskId3: req.body.taskId3 ?? null,
    };
    res.json(storage.setTopThree(date, ids));
  });

  app.post("/api/top-three/lock", (req, res) => {
    const date = (req.body.date as string) || todayStr();
    res.json(storage.lockTopThree(date));
  });

  // ---- Habits ----
  app.get("/api/habits", (_req, res) => res.json(storage.listHabits()));
  app.post("/api/habits", (req, res) => {
    const parsed = insertHabitSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.message });
    res.json(storage.createHabit(parsed.data));
  });
  app.patch("/api/habits/:id", (req, res) => {
    const updated = storage.updateHabit(Number(req.params.id), req.body);
    if (!updated) return res.status(404).json({ message: "not found" });
    res.json(updated);
  });
  app.delete("/api/habits/:id", (req, res) => {
    storage.deleteHabit(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Habit logs ----
  app.get("/api/habit-logs", (req, res) => {
    const from = req.query.from as string | undefined;
    res.json(storage.listHabitLogs(from));
  });
  app.post("/api/habit-logs", (req, res) => {
    const parsed = insertHabitLogSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.message });
    res.json(storage.upsertHabitLog(parsed.data));
  });

  // ---- Time blocks ----
  app.get("/api/time-blocks", (_req, res) => res.json(storage.listTimeBlocks()));
  app.post("/api/time-blocks", (req, res) => {
    const parsed = insertTimeBlockSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.message });
    res.json(storage.createTimeBlock(parsed.data));
  });
  app.patch("/api/time-blocks/:id", (req, res) => {
    const updated = storage.updateTimeBlock(Number(req.params.id), req.body);
    if (!updated) return res.status(404).json({ message: "not found" });
    res.json(updated);
  });
  app.delete("/api/time-blocks/:id", (req, res) => {
    storage.deleteTimeBlock(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Reflections ----
  app.get("/api/reflections", (_req, res) => res.json(storage.listReflections()));
  app.post("/api/reflections", (req, res) => {
    const parsed = insertReflectionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.message });
    res.json(storage.createReflection(parsed.data));
  });
  app.patch("/api/reflections/:id", (req, res) => {
    const updated = storage.updateReflection(Number(req.params.id), req.body);
    if (!updated) return res.status(404).json({ message: "not found" });
    res.json(updated);
  });
  app.delete("/api/reflections/:id", (req, res) => {
    storage.deleteReflection(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Daily check-ins (Stage 8 — 2026-05-10) ----
  // Quick chip-only capture surface usable any time of day. Reads/writes
  // the unified daily_check_ins table introduced in Stage 7. Schemes:
  //   GET    /api/checkins?date=YYYY-MM-DD       array, capturedAt DESC
  //   GET    /api/checkins/latest?date=YYYY-MM-DD  single most recent row
  //   POST   /api/checkins                       insertDailyCheckInSchema
  //   PATCH  /api/checkins/:id                   partial update, re-derives
  //                                              numeric shadows server-side
  app.get("/api/checkins", (req, res) => {
    const date = String(req.query.date ?? "").trim() || melbourneDateStr();
    res.json(storage.listDailyCheckInsForDate(date));
  });
  app.get("/api/checkins/latest", (req, res) => {
    const date = String(req.query.date ?? "").trim() || melbourneDateStr();
    const row = storage.getLatestDailyCheckIn(date);
    if (!row) return res.json(null);
    res.json(row);
  });
  app.post("/api/checkins", (req, res) => {
    const parsed = insertDailyCheckInSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.message });
    }
    // Default source to checkin_page when the client omits it (the
    // /checkin surface is the most common caller). Phase is required by
    // the schema; if the client wants auto-derivation it should compute
    // the phase locally and include it in the body.
    const data = parsed.data;
    const source = (data.source as string | undefined) ?? "checkin_page";
    const date = data.date || melbourneDateStr();
    // Strip out the keys upsertDailyCheckIn places back into the row so
    // we don't pass them in `fields` and double-set them.
    const { date: _d, phase: _p, source: _s, ...rest } = data as Record<
      string,
      unknown
    >;
    const row = upsertDailyCheckIn({
      date,
      phase: data.phase as "morning" | "midday" | "evening" | "adhoc",
      source: source as
        | "morning_page"
        | "evening_page"
        | "checkin_page"
        | "coach_pre_session",
      fields: rest,
    });
    res.json(row);
  });
  app.patch("/api/checkins/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ message: "invalid id" });
    }
    const updated = storage.updateDailyCheckIn(id, req.body);
    if (!updated) return res.status(404).json({ message: "not found" });
    res.json(updated);
  });

  // ---- Goals ----
  app.get("/api/goals", (_req, res) => res.json(storage.listGoals()));
  app.post("/api/goals", (req, res) => {
    const parsed = insertGoalSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.message });
    res.json(storage.createGoal(parsed.data));
  });
  app.patch("/api/goals/:id", (req, res) => {
    const updated = storage.updateGoal(Number(req.params.id), req.body);
    if (!updated) return res.status(404).json({ message: "not found" });
    res.json(updated);
  });
  app.delete("/api/goals/:id", (req, res) => {
    storage.deleteGoal(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Settings ----
  app.get("/api/settings", (_req, res) => {
    const s = storage.getSettings();
    // Never leak the calendar URL (contains a PAT) or the passphrase hash
    const { calendar_ics_url, passphrase_hash, shared_ics_url, ...safe } = s;
    const masked = calendar_ics_url
      ? calendar_ics_url.replace(/\/\/.*@/, "//[secret]@")
      : "";
    // Stage 18 — surface the default landing route from the KV table so the
    // client can decide whether to redirect on first paint.
    const defaultLandingRoute = getSetting(KEY.DEFAULT_LANDING_ROUTE) ?? "/";
    res.json({
      ...safe,
      calendar_ics_url_masked: masked,
      shared_ics_url_set: Boolean(shared_ics_url),
      defaultLandingRoute,
    });
  });
  app.patch("/api/settings", (req, res) => {
    // Stage 18 — validate defaultLandingRoute against the server-side
    // allow-list before doing anything else. A bad value short-circuits the
    // whole patch so we don't half-apply other fields.
    if ("defaultLandingRoute" in req.body) {
      if (!isAllowedLandingRoute(req.body.defaultLandingRoute)) {
        return res.status(400).json({ error: "invalid_route" });
      }
    }

    const allowed: any = {};
    const fields = [
      "adhd_tax_coefficient",
      "briefing_time",
      "calendar_ics_url",
      "aupfhs_ics_url",
      "shared_ics_url",
      "timezone",
      "theme",
      "home_address",
      "maps_provider",
      "coach_telemetry_enabled",
    ];
    for (const f of fields) if (f in req.body) allowed[f] = req.body[f];
    if ("shared_ics_url" in allowed) allowed.shared_ics_url = normaliseFeedUrl(allowed.shared_ics_url);
    const merged = storage.updateSettings(allowed);

    // Stage 18 — persist the validated landing route to the KV table.
    if ("defaultLandingRoute" in req.body) {
      setSetting(KEY.DEFAULT_LANDING_ROUTE, req.body.defaultLandingRoute);
    }

    const { calendar_ics_url, passphrase_hash, shared_ics_url, ...safe } = merged;
    const masked = calendar_ics_url
      ? calendar_ics_url.replace(/\/\/.*@/, "//[secret]@")
      : "";
    const defaultLandingRoute = getSetting(KEY.DEFAULT_LANDING_ROUTE) ?? "/";
    res.json({
      ...safe,
      calendar_ics_url_masked: masked,
      shared_ics_url_set: Boolean(shared_ics_url),
      defaultLandingRoute,
    });
  });

  // ---- Relationships (Stage 14b, 2026-05-12) ----
  // CRUD over the relationships table that powers Reflect-mode coach
  // prompts. Soft-delete only; hard delete intentionally not exposed so
  // historic coach prompts remain reproducible.
  app.get("/api/relationships", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const result = listRelationshipsHandler(
      storage,
      req.query as Record<string, unknown>,
    );
    res.status(result.status).json(result.body);
  });
  app.post("/api/relationships", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const result = createRelationshipHandler(
      storage,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.body);
  });
  app.patch("/api/relationships/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const result = patchRelationshipHandler(
      storage,
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.body);
  });
  app.delete("/api/relationships/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const result = deleteRelationshipHandler(storage, req.params.id);
    res.status(result.status).json(result.body);
  });

  // ---- Stage 33: private Elgin House (Xestro) feed ----
  const elginKv = { get: getSetting, set: setSetting };
  app.post("/api/calendar/elgin-feed", (req, res) => {
    if (!requireOrchestrator(req, res)) return;
    const v = validateElginIcs(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    storeElginIcs(elginKv, v.ics);
    res.json({ ok: true, eventCount: v.count });
  });
  app.get("/api/calendar/elgin-feed/status", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    res.json(elginStatus(elginKv));
  });
  // Rotating invalidates the old subscription link. Returns the token once.
  app.post("/api/calendar/elgin-feed/token", (req, res) => {
    if (!requireOrchestrator(req, res)) return;
    res.json({ token: rotateElginToken(elginKv) });
  });
  // Token-only subscription feed for Oliver's own calendar apps.
  app.get("/api/calendar/elgin.ics", (req, res) => {
    const ics = elginKv.get(ELGIN_KEY.ICS);
    if (!ics || !checkElginToken(elginKv, req.query.t)) return res.status(404).send("Not Found");
    res.set("Cache-Control", "private, no-store");
    res.set("X-Robots-Tag", "noindex");
    res.type("text/calendar; charset=utf-8").send(ics);
  });

  // ---- Calendar events ----
  async function getMergedPlannerEvents(force = false) {
    const s = storage.getSettings();
    const feedEvents = await getCachedEventsForFeeds([
      { url: s.calendar_ics_url },
      { url: s.aupfhs_ics_url || "", summaryPrefix: "[Personal]", forceSource: "external" },
      sharedFeedSpec(s.shared_ics_url),
    ], force);
    // Stage 33 — private Elgin House (Xestro) appointments, info-only.
    try {
      const seen = new Set(feedEvents.map((e) => e.uid));
      const appts = elginEvents(elginKv);
      // Stage 33b — reshape the AM/PM Elgin blocks to the day's appointments.
      const fitted = fitElginBlocks(feedEvents, appts);
      feedEvents.splice(0, feedEvents.length, ...fitted);
      // Stage 34b — session blocks for sessions the roster doesn't carry.
      feedEvents.push(...synthElginSessions(fitted, appts));
      for (const e of appts) if (!seen.has(e.uid)) feedEvents.push(e);
    } catch (e) {
      console.warn("[planner] failed to merge Elgin House feed");
    }
    // Stage 39 — Buoy adhoc events come straight from SQLite (repeats
    // expanded); any stale copies in the master roster ICS are dropped.
    return withLiveAdhoc(feedEvents);
  }

  // ---- Stage 26a: project change feed ----
  const projectEvents = new ProjectEventStore(rawSqlite as any);
  app.get("/api/updates", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const days = Math.min(Math.max(parseInt(String(req.query.days ?? "7"), 10) || 7, 1), 90);
    const pid = req.query.projectId != null && req.query.projectId !== "" ? parseInt(String(req.query.projectId), 10) : null;
    const kind = typeof req.query.kind === "string" && (PROJECT_EVENT_KINDS as readonly string[]).includes(req.query.kind)
      ? req.query.kind : null;
    const sinceMs = Date.now() - days * 86_400_000;
    res.json({ days, events: projectEvents.list({ sinceMs, projectId: Number.isFinite(pid as number) ? pid : null, kind }) });
  });

  // ---- Stage 26b: capture (shared save rules) ----
  const captureDeps: CaptureDeps = {
    getProject: (id) => storage.getProject(id) as any,
    createTask: (t) => storage.createTask(t as any),
    createProjectTask: (t) => storage.createProjectTask(t as any),
    recordEvent: (projectId, summary, detail) => projectEvents.record(projectId, "capture", summary, detail),
  };
  app.post("/api/capture/item", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const v = validateCapture(req.body);
    if (!v.ok) return res.status(v.status).json({ error: v.error });
    const r = saveCapture(captureDeps, v.value);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.json(r);
  });
  // Undo within the toast window: remove the item (and a project capture's event).
  app.delete("/api/capture/item/:kind/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "invalid_id" });
    if (req.params.kind === "task") {
      storage.deleteTask(id);
    } else if (req.params.kind === "project_task") {
      storage.deleteProjectTask(id);
      projectEvents.deleteCaptureEvent(id);
    } else {
      return res.status(400).json({ error: "invalid_kind" });
    }
    res.json({ ok: true });
  });

  // Stage 31 — "File to project" from Needs a look: general task -> project task.
  app.post("/api/capture/item/task/:id/file-to-project", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "invalid_id" });
    const r = fileTaskToProject({
      getTask: (tid) => storage.getTask(tid) as any,
      getProject: (pid) => storage.getProject(pid) as any,
      createProjectTask: (t) => storage.createProjectTask(t as any),
      deleteTask: (tid) => storage.deleteTask(tid),
      recordEvent: (pid, summary, detail) => projectEvents.record(pid, "capture", summary, detail),
    }, id, (req.body ?? {}).projectId);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.json(r);
  });

  // ---- Stage 26c: Share to Buoy (per-device capture token) ----
  // The token is checked only here, so it opens nothing else.
  const captureTokens = new CaptureTokenStore(rawSqlite as any);
  app.post("/api/capture", shareCaptureHandler(captureTokens, captureDeps));
  app.all("/api/capture", (_req, res) => res.status(405).json({ error: "method_not_allowed" }));

  app.get("/api/capture-tokens", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    res.json({ tokens: captureTokens.list() });
  });
  app.post("/api/capture-tokens", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const label = typeof req.body?.label === "string" ? req.body.label : "";
    if (!label.trim()) return res.status(400).json({ error: "label required" });
    const { row, token } = captureTokens.create(label);
    res.json({ token: row, secret: token }); // shown once; never logged
  });
  app.delete("/api/capture-tokens/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "invalid_id" });
    if (!captureTokens.revoke(id)) return res.status(404).json({ error: "not_found" });
    res.json({ ok: true });
  });

  // ---- Stage 25: On Time (leave-by cues, ntfy alerts, email triage) ----
  registerOnTimeRoutes(app, {
    db: rawSqlite as any,
    guard: requireUserOrOrchestrator,
    // Stage 26d — digest lines: stale "check" captures and project updates.
    getCaptureDigest: ({ checkOlderThanMs, updatesSinceMs }) => {
      const r = (rawSqlite as any)
        .prepare(`SELECT COUNT(*) AS n FROM tasks WHERE tag = 'check' AND status IN ('todo','doing') AND created_at < ?`)
        .get(checkOlderThanMs) as { n: number };
      return { needsLook: r.n, projectUpdates: projectEvents.countSince(updatesSinceMs) };
    },
    getEvents: () => getMergedPlannerEvents(),
    listTravelLocations: () => storage.listTravelLocations(),
    getTravelOverride: (uid) => storage.getTravelOverride(uid) ?? null,
    homeAddress: () => storage.getSettings().home_address ?? null,
    resolveTravel: (o) => resolveTravel(o),
    getTop3Titles: (date) => {
      const t = storage.getTopThree(date);
      if (!t) return [];
      return [t.taskId1, t.taskId2, t.taskId3]
        .filter((id): id is number => typeof id === "number")
        .map((id) => storage.getTask(id)?.title)
        .filter((x): x is string => Boolean(x));
    },
    createTask: ({ title, dueAt, notes }) => {
      try {
        return storage.createTask({ title, priority: "deadline", domain: "work", dueAt, notes } as any).id;
      } catch (e) {
        console.warn("[ontime] createTask failed:", (e as Error).message);
        return null;
      }
    },
    startEngine: !process.env.VITEST && process.env.NODE_ENV !== "test",
  });

  app.get("/api/today-events", async (_req, res) => {
    const events = await getMergedPlannerEvents();
    const today = new Date();
    res.json({
      date: today.toISOString(),
      events: eventsForDate(events, today),
    });
  });

  app.get("/api/calendar-events", async (req, res) => {
    const events = await getMergedPlannerEvents();
    const days = Math.min(parseInt((req.query.days as string) || "7", 10), 31);
    const now = new Date();
    const horizon = new Date(now);
    horizon.setDate(horizon.getDate() + days);
    const filtered = events
      .filter((e) => {
        const en = new Date(e.end);
        return en >= now && new Date(e.start) <= horizon;
      })
      .sort((a, b) => +new Date(a.start) - +new Date(b.start));
    res.json({ events: filtered });
  });

  // ---- Feature 1 — Travel locations + per-event travel resolution ----

  app.get("/api/travel-locations", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    res.json({ locations: storage.listTravelLocations() });
  });

  app.post("/api/travel-locations", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const { name, keywords, nominalMinutes, allowMinutes, destinationAddress, notes } = req.body ?? {};
    if (!name || typeof name !== "string" || name.trim().length === 0) {
      return res.status(400).json({ error: "name required" });
    }
    if (!Number.isFinite(nominalMinutes) || !Number.isFinite(allowMinutes)) {
      return res.status(400).json({ error: "nominalMinutes and allowMinutes required (integers)" });
    }
    if (nominalMinutes < 0 || nominalMinutes > 600 || allowMinutes < 0 || allowMinutes > 600) {
      return res.status(400).json({ error: "minutes out of range (0–600)" });
    }
    const created = storage.createTravelLocation({
      name: name.trim(),
      keywords: typeof keywords === "string" ? keywords : "",
      nominalMinutes,
      allowMinutes,
      destinationAddress: typeof destinationAddress === "string" ? destinationAddress : null,
      notes: typeof notes === "string" ? notes : null,
    });
    res.json(created);
  });

  app.patch("/api/travel-locations/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid id" });
    const allowed = ["name", "keywords", "nominalMinutes", "allowMinutes", "destinationAddress", "notes"];
    const updates: any = {};
    for (const k of allowed) if (k in req.body) updates[k] = req.body[k];
    if ("nominalMinutes" in updates) {
      if (!Number.isFinite(updates.nominalMinutes) || updates.nominalMinutes < 0 || updates.nominalMinutes > 600) {
        return res.status(400).json({ error: "nominalMinutes out of range" });
      }
    }
    if ("allowMinutes" in updates) {
      if (!Number.isFinite(updates.allowMinutes) || updates.allowMinutes < 0 || updates.allowMinutes > 600) {
        return res.status(400).json({ error: "allowMinutes out of range" });
      }
    }
    const updated = storage.updateTravelLocation(id, updates);
    if (!updated) return res.status(404).json({ error: "not found" });
    res.json(updated);
  });

  app.delete("/api/travel-locations/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid id" });
    storage.deleteTravelLocation(id);
    res.json({ ok: true });
  });

  // GET /api/travel/lookup?uid=<encoded>
  // Returns a TravelMatch for the given event uid, by re-fetching the merged
  // ICS calendar and running the matcher. UID is a query-param so it survives
  // arbitrary characters (slashes, equals signs in Outlook UIDs).
  app.get("/api/travel/lookup", async (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const uid = (req.query.uid as string) ?? "";
    if (!uid) return res.status(400).json({ error: "uid required" });
    const events = await getMergedPlannerEvents();
    const event = events.find((e) => e.uid === uid);
    if (!event) return res.status(404).json({ error: "event not found" });
    const locations = storage.listTravelLocations();
    const override = storage.getTravelOverride(uid) ?? null;
    const homeAddress = storage.getSettings().home_address ?? null;
    const match = resolveTravel({ event, locations, override, homeAddress });
    res.json({ event: { uid: event.uid, summary: event.summary, start: event.start, end: event.end, location: event.location }, ...match });
  });

  // GET /api/travel/today — returns travel info for every event today (Melbourne).
  // Convenience aggregator for the Today page and Morning briefing so the
  // client makes ONE call instead of N.
  app.get("/api/travel/today", async (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const events = await getMergedPlannerEvents();
    // Info-only events (Elgin House appointments, others' shared items) get
    // no travel badge or leave-by — the Elgin AM/PM block carries that.
    const todayEvents = eventsForDate(events, new Date());
    const locations = storage.listTravelLocations();
    const homeAddress = storage.getSettings().home_address ?? null;
    const items = todayEvents.map((event) => {
      const override = storage.getTravelOverride(event.uid) ?? null;
      const match = (event as any).infoOnly
        ? { matchedLocation: null, matchedKeyword: null, nominalMinutes: null, allowMinutes: null, outboundMapsUrl: null, returnMapsUrl: null, override: null }
        : resolveTravel({ event, locations, override, homeAddress });
      return {
        event: { uid: event.uid, summary: event.summary, start: event.start, end: event.end, location: event.location, allDay: event.allDay },
        ...match,
      };
    });
    res.json({ items });
  });

  // PUT /api/travel/override?uid=<encoded>  body: { nominalMinutesOverride?, allowMinutesOverride?, locationIdOverride? }
  // Upserts an override row. Pass null on a field to clear it.
  app.put("/api/travel/override", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const uid = (req.query.uid as string) ?? "";
    if (!uid) return res.status(400).json({ error: "uid required" });
    const patch: any = {};
    if ("nominalMinutesOverride" in req.body) patch.nominalMinutesOverride = req.body.nominalMinutesOverride;
    if ("allowMinutesOverride" in req.body) patch.allowMinutesOverride = req.body.allowMinutesOverride;
    if ("locationIdOverride" in req.body) patch.locationIdOverride = req.body.locationIdOverride;
    const row = storage.upsertTravelOverride(uid, patch);
    res.json(row);
  });

  app.delete("/api/travel/override", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const uid = (req.query.uid as string) ?? "";
    if (!uid) return res.status(400).json({ error: "uid required" });
    storage.deleteTravelOverride(uid);
    res.json({ ok: true });
  });

  // Available hours this week (Mon-Sun, Australia/Melbourne). Surfaces on
  // Morning + Review pages. See server/available-hours.ts for details.
  app.get("/api/available-hours/this-week", async (_req, res) => {
    try {
      const events = await getMergedPlannerEvents();
      const result = computeAvailableHoursThisWeek(events);
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // Available hours TODAY (single Melbourne day). Surfaces on the Morning page.
  // Includes a `transitMinutes` total derived from per-event travel allowMinutes
  // (same numbers the Today's-events Leave-by labels use).
  app.get("/api/available-hours/today", async (_req, res) => {
    try {
      const events = await getMergedPlannerEvents();
      const todayEvents = eventsForDate(events, new Date());
      const locations = storage.listTravelLocations();
      const homeAddress = storage.getSettings().home_address ?? null;
      const transitByUid = new Map<string, number>();
      for (const ev of todayEvents) {
        if (ev.allDay) continue;
        const override = storage.getTravelOverride(ev.uid) ?? null;
        const match = resolveTravel({ event: ev, locations, override, homeAddress });
        if (match.allowMinutes != null && match.allowMinutes > 0) {
          transitByUid.set(ev.uid, match.allowMinutes);
        }
      }
      const result = computeAvailableHoursToday(events, transitByUid);
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // ---- Planner ----
  app.get("/api/planner/events", async (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const from = (req.query.from as string) || todayStr();
    const to = (req.query.to as string) || addDays(todayStr(), 365);
    const all = await getMergedPlannerEvents();
    const fromDt = new Date(from + "T00:00:00");
    const toDt = new Date(to + "T23:59:59");
    const filtered = all
      .filter((e) => {
        const s = new Date(e.start);
        const en = new Date(e.end);
        return en >= fromDt && s <= toDt;
      })
      .sort((a, b) => +new Date(a.start) - +new Date(b.start));
    res.json({ events: filtered });
  });

  app.get("/api/planner/notes", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const from = (req.query.from as string) || todayStr();
    const to = (req.query.to as string) || addDays(todayStr(), 365);
    res.json({ notes: storage.listPlannerNotes(from, to) });
  });

  app.put("/api/planner/notes/:date", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const date = req.params.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: "invalid date" });
    }
    const note = (req.body?.note ?? "") as string;
    if (!note.trim()) {
      storage.deletePlannerNote(date);
      return res.json({ note: null });
    }
    res.json({ note: storage.upsertPlannerNote(date, note) });
  });

  // Public ICS feed of Family Notes — subscribable from iCloud/Outlook/Google.
  // No auth: subscription clients can't send custom headers. Each note line
  // becomes a separate all-day VEVENT prefixed with "[Family Notes] ".
  app.get("/api/planner/notes.ics", (_req, res) => {
    const from = todayStr();
    const to = addDays(from, 365);
    const notes = storage.listPlannerNotes(from, to);
    const lines: string[] = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Anchor//Family Notes//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:Family Notes",
      "X-WR-TIMEZONE:Australia/Melbourne",
    ];
    const dtstamp = new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "");
    function escIcs(s: string): string {
      return s
        .replace(/\\/g, "\\\\")
        .replace(/;/g, "\\;")
        .replace(/,/g, "\\,")
        .replace(/\r?\n/g, "\\n");
    }
    function nextDay(ymd: string): string {
      const d = new Date(ymd + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + 1);
      return d.toISOString().slice(0, 10).replace(/-/g, "");
    }
    for (const n of notes) {
      if (!n.note || !n.note.trim()) continue;
      const dateCompact = n.date.replace(/-/g, "");
      const dtend = nextDay(n.date);
      const items = n.note
        .split(/\r?\n+/)
        .map((l) => l.trim())
        .filter(Boolean);
      items.forEach((line, idx) => {
        const uid = `family-notes-${n.date}-${idx}@anchor-jod.pplx.app`;
        lines.push(
          "BEGIN:VEVENT",
          `UID:${uid}`,
          `DTSTAMP:${dtstamp}`,
          `DTSTART;VALUE=DATE:${dateCompact}`,
          `DTEND;VALUE=DATE:${dtend}`,
          `SUMMARY:${escIcs("[Family Notes] " + line)}`,
          "TRANSP:TRANSPARENT",
          "END:VEVENT",
        );
      });
    }
    lines.push("END:VCALENDAR");
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'inline; filename="family-notes.ics"',
    );
    res.send(lines.join("\r\n"));
  });

  app.get("/api/planner/export", async (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const from = (req.query.from as string) || todayStr();
    const to = (req.query.to as string) || addDays(todayStr(), 365);
    const all = await getMergedPlannerEvents();
    const fromDt = new Date(from + "T00:00:00");
    const toDt = new Date(to + "T23:59:59");
    const filtered = all.filter((e) => {
      const s = new Date(e.start);
      const en = new Date(e.end);
      return en >= fromDt && s <= toDt;
    });
    const notes = storage.listPlannerNotes(from, to);
    try {
      const buf = await buildPlannerXlsx(from, to, filtered, notes);
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="buoy-planner-${from}-to-${to}.xlsx"`,
      );
      res.send(buf);
    } catch (err) {
      console.error("[planner export] failed:", err);
      res.status(500).json({ error: "export failed" });
    }
  });

  // ---- Briefing ----
  app.get("/api/briefing", async (_req, res) => {
    const date = todayStr();
    const top3Row = storage.getTopThree(date);
    const allTasks = storage.listTasks();
    const taskById = new Map(allTasks.map((t) => [t.id, t]));
    const top3 = [top3Row?.taskId1, top3Row?.taskId2, top3Row?.taskId3]
      .map((id) => (id ? taskById.get(id) : null))
      .filter(Boolean);

    const cal = await getMergedPlannerEvents();
    const todayEvents = eventsForDate(cal, new Date());

    const habits = storage.listHabits();
    const recentLogs = storage.listHabitLogs(addDays(date, -7));
    const habitNudges = habits.map((h) => {
      const todayLog = recentLogs.find((l) => l.habitId === h.id && l.date === date);
      return { id: h.id, name: h.name, target: h.target, doneToday: !!todayLog?.done };
    });

    const reflections = storage.getReflectionsBetween(addDays(date, -6), date);
    const energyLast7Days = reflections
      .filter((r) => r.kind === "daily" && r.energy)
      .map((r) => ({ date: r.date, energy: r.energy }));

    // pick rotating prompt based on day of year
    const doy = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0).getTime()) / 86400000);
    const reflectionPrompt = REFLECTION_PROMPTS[doy % REFLECTION_PROMPTS.length];

    res.json({
      date,
      top3,
      todayEvents,
      habitNudges,
      reflectionPrompt,
      energyLast7Days,
      adhdTaxCoefficient: storage.rollingAdhdTaxCoefficient(),
    });
  });

  // ---- Weekly review summary ----
  app.get("/api/weekly-review", (_req, res) => {
    const today = todayStr();
    const start = addDays(today, -6);
    const allTasks = storage.listTasks();
    const completed = allTasks.filter(
      (t) =>
        t.status === "done" &&
        t.completedAt &&
        new Date(t.completedAt).toISOString().slice(0, 10) >= start,
    );
    const dropped = allTasks.filter((t) => t.status === "dropped");
    const reflections = storage.getReflectionsBetween(start, today);
    const dailyReflections = reflections.filter((r) => r.kind === "daily");
    const avgEnergy =
      dailyReflections.length > 0
        ? dailyReflections.reduce((a, r) => a + (r.energy ?? 0), 0) / dailyReflections.length
        : 0;
    const totalEstimated = completed.reduce((a, t) => a + (t.estimateMinutes || 0), 0);
    const totalActual = completed.reduce((a, t) => a + (t.actualMinutes || 0), 0);

    // Stage 13 (2026-05-11) — Calm sessions aggregates for the weekly review.
    const calmSessions = storage
      .listCalmSessionsBetween(start, today)
      .filter((s) => s.completedAt != null);
    type CalmVariant = "grounding_only" | "grounding_plus_reflection";
    const calmCountByVariant: Record<CalmVariant, number> = {
      grounding_only: 0,
      grounding_plus_reflection: 0,
    };
    const calmDeltaSumByVariant: Record<CalmVariant, number> = {
      grounding_only: 0,
      grounding_plus_reflection: 0,
    };
    const tagCounts = new Map<string, number>();
    const linkedKey = new Map<string, { entityType: string; entityId: number | null; label: string; count: number }>();
    const parseTags = (s: string | null | undefined): string[] => {
      if (!s) return [];
      try {
        const v = JSON.parse(s);
        return Array.isArray(v) ? v.filter((t) => typeof t === "string") : [];
      } catch {
        return [];
      }
    };
    for (const s of calmSessions) {
      const v: CalmVariant = s.calmVariant === "grounding_plus_reflection"
        ? "grounding_plus_reflection"
        : "grounding_only";
      calmCountByVariant[v] += 1;
      const pre = s.preIntensity ?? 0;
      const post = s.postIntensity ?? pre;
      calmDeltaSumByVariant[v] += post - pre;
      for (const t of [...parseTags(s.preTags), ...parseTags(s.postTags)]) {
        tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      }
      const entityType = s.issueEntityType ?? "freetext";
      const entityId = s.issueEntityId ?? null;
      const label = storage.resolveCalmIssueLabel(
        entityType,
        entityId,
        s.issueFreetext,
      );
      const key = `${entityType}:${entityId ?? label}`;
      const cur = linkedKey.get(key);
      if (cur) cur.count += 1;
      else linkedKey.set(key, { entityType, entityId, label, count: 1 });
    }
    const round1 = (n: number) => Math.round(n * 10) / 10;
    const calmAvgDeltaByVariant = {
      grounding_only:
        calmCountByVariant.grounding_only > 0
          ? round1(calmDeltaSumByVariant.grounding_only / calmCountByVariant.grounding_only)
          : 0,
      grounding_plus_reflection:
        calmCountByVariant.grounding_plus_reflection > 0
          ? round1(
              calmDeltaSumByVariant.grounding_plus_reflection /
                calmCountByVariant.grounding_plus_reflection,
            )
          : 0,
    };
    const calmTopTags = Array.from(tagCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag, count]) => ({ tag, count }));
    const calmLinkedIssues = Array.from(linkedKey.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    // Stage 13a (2026-05-12) — chip-frequency, top-3 mind categories, and
    // per-session deltas. Computed via the pure helper so the test suite
    // can exercise the same code path with synthetic session fixtures.
    const chipAggregates = computeCalmReviewAggregates(calmSessions);

    res.json({
      from: start,
      to: today,
      completedCount: completed.length,
      droppedCount: dropped.length,
      totalEstimatedMinutes: totalEstimated,
      totalActualMinutes: totalActual,
      adhdTaxCoefficient: storage.rollingAdhdTaxCoefficient(),
      avgEnergy: Math.round(avgEnergy * 10) / 10,
      reflections,
      completedTasks: completed,
      calm: {
        totalCount: calmSessions.length,
        countByVariant: calmCountByVariant,
        avgIntensityDeltaByVariant: calmAvgDeltaByVariant,
        topTags: calmTopTags,
        linkedIssues: calmLinkedIssues,
        chipFrequencies: chipAggregates.chipFrequencies,
        topMindCategories: chipAggregates.topMindCategories,
        perSessionDeltas: chipAggregates.perSessionDeltas,
      },
    });
  });

  // ---- Reflection prompt for the day ----
  app.get("/api/reflection-prompt", (_req, res) => {
    const doy = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0).getTime()) / 86400000);
    res.json({ prompt: REFLECTION_PROMPTS[doy % REFLECTION_PROMPTS.length] });
  });

  // ====== MORNING ROUTINE ======
  app.get("/api/morning/today", (_req, res) => {
    const date = melbourneDateStr();
    res.json(storage.ensureMorningForDate(date));
  });

  app.patch("/api/morning/today", (req, res) => {
    const date = melbourneDateStr();
    const allowed: any = {};
    for (const k of [
      "energy",
      "state",
      "sleepQuality",
      "gratitude",
      "avoidedTask",
      "notes",
      "expressMode",
      // Habits tickboxes (added 2026-05-09)
      "breathingDone",
      "medicationDone",
      // Reflection mirror columns (added 2026-05-09)
      "mood",
      "cognitiveLoad",
      "alignment",
      // Two-axis alignment split (added 2026-05-09)
      "alignmentPeople",
      "alignmentActivities",
      // Reflect-aligned label fields (added 2026-05-09)
      "energyLabel",
      "sleepLabel",
      "focus",
    ]) {
      if (k in req.body) allowed[k] = req.body[k];
    }
    const updated = storage.updateMorning(date, allowed);
    res.json(updated);
  });

  app.post("/api/morning/braindump", (req, res) => {
    const raw = String(req.body?.raw ?? "");
    const date = melbourneDateStr();
    const lines = raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const created: Task[] = [];
    for (const line of lines) {
      const t = storage.insertRawTask({
        title: line,
        status: "todo",
        priority: "iftime",
        domain: inferDomain(line),
        estimateMinutes: 30,
        tag: "Braindump",
        fromBraindump: 1,
        createdAt: Date.now(),
      });
      created.push(t);
    }
    storage.updateMorning(date, {
      braindumpRaw: raw,
      braindumpTaskIds: JSON.stringify(created.map((t) => t.id)),
    });
    res.json({ tasks: created });
  });

  app.post("/api/morning/lock", (req, res) => {
    const date = melbourneDateStr();
    const ids: number[] = Array.isArray(req.body?.topThreeIds)
      ? req.body.topThreeIds.filter((n: any) => typeof n === "number").slice(0, 3)
      : [];
    storage.updateMorning(date, { topThreeIds: JSON.stringify(ids) });
    storage.setTopThree(date, {
      taskId1: ids[0] ?? undefined,
      taskId2: ids[1] ?? undefined,
      taskId3: ids[2] ?? undefined,
    });

    const cur = storage.getMorningByDate(date)!;
    const missing: string[] = [];
    // Reflection chips: align with the client-side reflectDone gate
    // in Morning.tsx (~line 327: !!energyLabel && !!arousalState).
    // The energy chip writes to energyLabel (low | moderate | high).
    // The legacy `energy` integer column is no longer written by the UI.
    if (!cur.energyLabel) missing.push("energy");
    // The arousal chip writes to the legacy `state` text column on the
    // morningRoutines table (Morning.tsx setArousalAndSave queues a
    // patch on `state`). The `arousalState` column lives on the
    // reflections table only — do not look for it here.
    if (!cur.state) missing.push("arousalState");
    if (!cur.braindumpRaw) missing.push("braindumpRaw");
    if (ids.length === 0) missing.push("topThreeIds");

    let completed = false;
    if (missing.length === 0) {
      storage.updateMorning(date, { completedAt: Date.now() });
      completed = true;
    }
    res.json({ completed, missing });
  });

  app.get("/api/morning/eligible-tasks", (_req, res) => {
    // Stage 38 — clean slate: parked (Backlog) tasks never show; only
    // near-due, new and yesterday's unfinished Top 3 tasks do.
    const date = melbourneDateStr();
    const yesterday = shiftDate(date, -1);
    const dayStartTs = Date.parse(date + "T00:00:00");
    const yt = storage.getTopThree(yesterday);
    const yIds = new Set<number>(
      [yt?.taskId1, yt?.taskId2, yt?.taskId3].filter((n): n is number => typeof n === "number"),
    );
    res.json(selectMorningEligible(storage.listTasks() as any[], { dayStartTs, nowMs: Date.now(), yesterdayTopIds: yIds }));
  });

  // Stage 38 — one-off "clean slate": park open tasks created before
  // `before` (epoch ms), keeping anything due within keepDueDays either
  // side of now. dryRun returns counts only. Undo via POST /api/tasks/unpark.
  app.post("/api/tasks/park", (req, res) => {
    const before = Number(req.body?.before);
    if (!Number.isFinite(before) || before <= 0) return res.status(400).json({ error: "before (epoch ms) required" });
    const keepDueDays = Number.isFinite(Number(req.body?.keepDueDays)) ? Number(req.body.keepDueDays) : 7;
    const { park, keep } = planPark(storage.listTasks() as any[], { before, nowMs: Date.now(), keepDueDays });
    if (req.body?.dryRun) return res.json({ dryRun: true, wouldPark: park.length, kept: keep.map((t) => t.id) });
    for (const t of park) storage.updateTask(t.id, { status: "parked" } as any);
    res.json({ parked: park.map((t) => t.id), kept: keep.map((t) => t.id) });
  });

  app.post("/api/tasks/unpark", (req, res) => {
    const ids: number[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((n: any) => Number.isInteger(n)) : [];
    let restored = 0;
    for (const id of ids) {
      const t = storage.getTask(id);
      if (t && t.status === "parked") { storage.updateTask(id, { status: "todo" } as any); restored++; }
    }
    res.json({ restored });
  });

  // ====== INBOX SUGGESTIONS ======
  app.post("/api/inbox/suggestions", (req, res) => {
    if (!requireOrchestrator(req, res)) return;
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const created = [];
    for (const it of items) {
      const row = storage.insertInboxSuggestion({
        sourceMessageId: it.sourceMessageId ?? null,
        subject: it.subject ?? null,
        fromAddress: it.fromAddress ?? null,
        receivedAt: it.receivedAt ?? null,
        suggestedAction: JSON.stringify(it.suggestedAction ?? {}),
        status: "pending",
        createdAt: Date.now(),
      });
      created.push(row);
    }
    res.json({ created });
  });

  app.get("/api/inbox/suggestions", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const status = (req.query.status as string) || "pending";
    res.json(storage.listInboxSuggestions(status));
  });

  app.get("/api/inbox/count", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    res.json({ pending: storage.countPendingInbox() });
  });

  app.post("/api/inbox/suggestions/:id/approve", (req, res) => {
    // Same-origin OR orchestrator: in-app UI uses same-origin; orchestrator
    // (cron / agent) presents X-Anchor-Sync-Secret. Either is accepted.
    if (SYNC_SECRET) {
      const provided = (req.header("x-anchor-sync-secret") || "").trim();
      const isOrchestrator = provided === SYNC_SECRET;
      const isSameOrigin = (req.header("sec-fetch-site") || "") === "same-origin";
      if (!isOrchestrator && !isSameOrigin) {
        return res.status(401).json({ error: "auth required" });
      }
    }
    const id = Number(req.params.id);
    const item = storage.getInboxSuggestion(id);
    if (!item) return res.status(404).json({ message: "not found" });
    if (item.status !== "pending") {
      return res.status(400).json({ message: `already ${item.status}` });
    }
    const task = approveAsTask(item);
    storage.decideInboxSuggestion(id, "approved");
    res.json({ ok: true, task });
  });

  app.post("/api/inbox/suggestions/:id/dismiss", (req, res) => {
    if (SYNC_SECRET) {
      const provided = (req.header("x-anchor-sync-secret") || "").trim();
      const isOrchestrator = provided === SYNC_SECRET;
      const isSameOrigin = (req.header("sec-fetch-site") || "") === "same-origin";
      if (!isOrchestrator && !isSameOrigin) {
        return res.status(401).json({ error: "auth required" });
      }
    }
    const id = Number(req.params.id);
    const item = storage.getInboxSuggestion(id);
    if (!item) return res.status(404).json({ message: "not found" });
    storage.decideInboxSuggestion(id, "dismissed");
    res.json({ ok: true });
  });

  // Warm the ICS cache on startup (non-blocking)
  void getMergedPlannerEvents(true);

  // ====== CREDIT USAGE ======

  // POST /api/usage/balance — log a manual credit balance reading
  app.post("/api/usage/balance", (req, res) => {
    const balance = Number(req.body?.balance);
    if (!Number.isFinite(balance) || balance < 0) {
      return res.status(400).json({ message: "balance must be a non-negative number" });
    }
    const note = req.body?.note ? String(req.body.note) : null;
    const row = storage.insertCreditBalance(balance, note);
    const calibrated = calibrate();
    res.json({ id: row.id, recordedAt: row.recordedAt, balance: row.balance, calibrated });
  });

  // GET /api/usage/balances — last 14 balance entries for balance history UI
  app.get("/api/usage/balances", (_req, res) => {
    res.json(storage.getRecentCreditBalances(14));
  });

  // DELETE /api/usage/balance/:id
  app.delete("/api/usage/balance/:id", (req, res) => {
    storage.deleteCreditBalance(Number(req.params.id));
    res.json({ ok: true });
  });

  // GET /api/usage/today
  app.get("/api/usage/today", (_req, res) => {
    const estimated = estimateLast24h();
    const actual = actualLast24h();
    const lb = lastBalance();
    const runs24h = runs24hByType();
    const needsEntry = !lb || lb.ageHours > 24;
    res.json({
      estimatedCreditsLast24h: estimated,
      actualCreditsLast24h: actual,
      lastBalance: lb,
      runs24h,
      needsEntry,
    });
  });

  // GET /api/usage/history?days=7
  app.get("/api/usage/history", (req, res) => {
    const days = Math.min(Math.max(1, parseInt((req.query.days as string) || "7", 10)), 30);
    const estimates = storage.getAllCreditEstimates();
    const estimateMap: Record<string, number> = {};
    for (const e of estimates) estimateMap[e.cronType] = e.perRunCredits;

    const result: Array<{
      date: string;
      estimated: number;
      actual: number | null;
      runs: Record<string, number>;
    }> = [];

    for (let i = days - 1; i >= 0; i--) {
      const dayStart = new Date();
      dayStart.setHours(0, 0, 0, 0);
      dayStart.setDate(dayStart.getDate() - i);
      const dayEnd = new Date(dayStart);
      dayEnd.setHours(23, 59, 59, 999);

      const dateStr = `${dayStart.getFullYear()}-${String(dayStart.getMonth() + 1).padStart(2, "0")}-${String(dayStart.getDate()).padStart(2, "0")}`;

      // Cron runs for this day
      const runs = storage.getCronRunsBetween(dayStart.getTime(), dayEnd.getTime());
      const runCounts: Record<string, number> = {};
      for (const r of runs) runCounts[r.cronType] = (runCounts[r.cronType] ?? 0) + 1;

      let estimated = 0;
      for (const [ct, cnt] of Object.entries(runCounts)) {
        estimated += cnt * (estimateMap[ct] ?? 0);
      }

      // Actual: need ≥2 balance entries spanning the day
      const balances = storage.getCreditBalancesBetween(dayStart.getTime(), dayEnd.getTime());
      let actual: number | null = null;
      if (balances.length >= 2) {
        actual = balances[0].balance - balances[balances.length - 1].balance;
      }

      result.push({ date: dateStr, estimated: Math.round(estimated), actual, runs: runCounts });
    }

    res.json({ days: result });
  });

  // GET /api/usage/estimates — current per-type estimates
  app.get("/api/usage/estimates", (_req, res) => {
    res.json(storage.getAllCreditEstimates());
  });

  // POST /api/usage/cron-run — orchestrator-only endpoint for cron logging
  app.post("/api/usage/cron-run", (req, res) => {
    if (!requireOrchestrator(req, res)) return;
    const { cronId, cronType, startedAt, endedAt, ok, notes } = req.body ?? {};
    if (!cronId || !cronType || !Number.isFinite(Number(startedAt))) {
      return res.status(400).json({ message: "cronId, cronType, and startedAt are required" });
    }
    const row = storage.insertCronRun(
      String(cronId),
      String(cronType),
      Number(startedAt),
      endedAt != null ? Number(endedAt) : null,
      ok === false || ok === 0 ? 0 : 1,
      notes ? String(notes) : null,
    );
    res.json({ ok: true, id: row.id });
  });

  // ====== EMAIL STATUS ======
  app.get("/api/email-status", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const includeDismissed = String(req.query.includeDismissed || "") === "1";
    res.json(storage.listEmailStatus(includeDismissed));
  });

  app.post("/api/email-status/upsert", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const items = Array.isArray(req.body?.items) ? req.body.items : [req.body];
    const saved = items.map((it: any) => {
      const sender = String(it.sender || "");
      const subject = String(it.subject || "");
      const bodyPreview = String(it.bodyPreview || "");
      // Server-side priority evaluation. We deliberately ignore whatever
      // `isFlagged` the cron sends — the cron used to compute this and
      // regressed on 2026-05-08, so the server is now the single source of
      // truth for priority. See shared/email-priority.ts.
      const { isPriority } = evaluateEmailPriority({ sender, subject, bodyPreview });
      return storage.upsertEmailStatus({
        messageId: String(it.messageId),
        threadId: it.threadId ?? null,
        receivedAt: Number(it.receivedAt) || Date.now(),
        sender,
        subject,
        bodyPreview,
        importance: it.importance ?? null,
        isFlagged: isPriority ? 1 : 0,
        draftResponse: it.draftResponse ?? null,
        draftGeneratedAt: it.draftGeneratedAt ?? null,
        status: it.status || "pending",
        webLink: it.webLink ?? null,
        updatedAt: Date.now(),
      });
    });
    res.json({ saved });
  });

  app.patch("/api/email-status/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    const { status, draftResponse } = req.body || {};
    if (status && ["pending", "replied", "dismissed"].includes(status)) {
      storage.setEmailStatusStatus(id, status);
    }
    if (typeof draftResponse === "string") {
      storage.updateEmailDraft(id, draftResponse);
    }
    res.json({ ok: true });
  });

  // ====== PROJECTS ======
  app.get("/api/projects", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const list = storage.listProjects().map((p) => {
      const nextTask = p.nextActionTaskId ? storage.listProjectTasks(p.id).find((t) => t.id === p.nextActionTaskId) : null;
      const phases = storage.listProjectPhases(p.id);
      const components = storage.listProjectComponents(p.id);
      const phase = nextTask?.componentId
        ? components.find((c) => c.id === nextTask.componentId)
        : null;
      const phaseObj = phase?.phaseId ? phases.find((ph) => ph.id === phase.phaseId) : null;
      return {
        ...p,
        nextAction: nextTask
          ? {
              id: nextTask.id,
              title: nextTask.title,
              deadline: nextTask.deadline,
              phaseName: phaseObj?.name || null,
              componentName: phase?.name || null,
            }
          : null,
      };
    });
    res.json(list);
  });

  app.post("/api/projects", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const { name, status, priority, description } = req.body || {};
    if (!name) return res.status(400).json({ error: "name required" });
    const created = storage.createProject({ name, status, priority, description });
    if (created?.id != null) projectEvents.record(created.id, "created", "Project created");
    res.json(created);
  });

  // Aggregate summary of project values — must be registered before /api/projects/:id
  // so Express doesn't match "values-summary" as an :id.
  app.get("/api/projects/values-summary", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const all = storage.listProjects();
    const active = all.filter((p) => p.status === "active");
    const scoredCurrent = active.filter(
      (p) => p.currentIncomePerHour != null && p.currentIncomePerHour > 0,
    );
    // Weighted average: assume equal weight per project (no time-spent data yet).
    // When time-spent telemetry lands, weight by hours-this-week.
    const weightedAvgCurrentRate = scoredCurrent.length
      ? Math.round(
          scoredCurrent.reduce((sum, p) => sum + (p.currentIncomePerHour ?? 0), 0) /
            scoredCurrent.length,
        )
      : null;
    const primaryFutureIncome = active.find((p) => p.isPrimaryFutureIncome === 1) ?? null;
    res.json({
      totalActive: active.length,
      totalParked: all.length - active.length,
      scoredCurrentIncome: scoredCurrent.length,
      weightedAvgCurrentRate,
      primaryFutureIncome: primaryFutureIncome
        ? {
            id: primaryFutureIncome.id,
            name: primaryFutureIncome.name,
            futureIncomeEstimate: primaryFutureIncome.futureIncomeEstimate,
          }
        : null,
    });
  });

  // Top-paying project today — matches today's calendar events against active
  // projects by case-insensitive substring match on project name. Returns the
  // project with the highest currentIncomePerHour (>= 300) tied to any event.
  // Must be registered before /api/projects/:id.
  app.get("/api/projects/top-paying-today", async (_req, res) => {
    if (!requireUserOrOrchestrator(_req, res)) return;
    const events = await getMergedPlannerEvents();
    const today = eventsForDate(events, new Date());
    const active = storage
      .listProjects()
      .filter(
        (p) =>
          p.status === "active" &&
          p.currentIncomePerHour != null &&
          p.currentIncomePerHour >= 300,
      );
    if (active.length === 0 || today.length === 0) {
      return res.json({ project: null, matchedEvent: null });
    }
    // Match each event against project names. Lowercase the haystack once.
    type Match = { project: typeof active[number]; event: typeof today[number] };
    const matches: Match[] = [];
    for (const ev of today) {
      const hay = `${ev.summary ?? ""} ${ev.location ?? ""} ${ev.description ?? ""}`.toLowerCase();
      for (const p of active) {
        const needle = p.name.trim().toLowerCase();
        if (needle.length >= 3 && hay.includes(needle)) {
          matches.push({ project: p, event: ev });
        }
      }
    }
    if (matches.length === 0) {
      return res.json({ project: null, matchedEvent: null });
    }
    matches.sort(
      (a, b) => (b.project.currentIncomePerHour ?? 0) - (a.project.currentIncomePerHour ?? 0),
    );
    const top = matches[0];
    res.json({
      project: {
        id: top.project.id,
        name: top.project.name,
        currentIncomePerHour: top.project.currentIncomePerHour,
      },
      matchedEvent: {
        uid: top.event.uid,
        summary: top.event.summary,
        start: top.event.start,
        end: top.event.end,
      },
    });
  });

  // Stage 20 — PMT routes. Registered BEFORE /api/projects/:id to avoid
  // path collisions with the /api/pmt/* prefix.
  app.get("/api/pmt/dashboard", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    try {
      res.json(storage.getPmtDashboard());
    } catch (err) {
      res.status(500).json({ error: "dashboard_error" });
    }
  });

  app.get("/api/pmt/items", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    try {
      const opts: { fileStatus?: string; label?: string } = {};
      if (typeof req.query.fileStatus === "string") opts.fileStatus = req.query.fileStatus;
      if (typeof req.query.label === "string") opts.label = req.query.label;
      res.json(storage.listPmtItems(opts));
    } catch (err) {
      res.status(500).json({ error: "items_error" });
    }
  });

  // Stage 21 — Focus-of-week projects with candidate next actions.
  // Must be registered BEFORE /api/projects/:id.
  app.get("/api/projects/focus-of-week", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const MAX_TASKS = 8;
    const list = storage.listFocusOfWeek().map((p) => {
      const link = `/projects/${p.id}`;
      const tasks = storage
        .listProjectTasks(p.id)
        .filter((t) => !t.completed)
        .slice(0, MAX_TASKS)
        .map((t) => ({ id: t.id, title: t.title, deadline: t.deadline, link }));
      return { id: p.id, name: p.name, kind: p.kind, pmtLabel: p.pmtLabel, link, tasks };
    });
    res.json({ projects: list });
  });

  // Stage 21 — Daily focus (one nominated action per date, Melbourne local).
  app.get("/api/daily-focus", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const date = String(req.query.date ?? "").trim() || melbourneDateStr();
    res.json(storage.getDailyFocus(date));
  });

  app.post("/api/daily-focus", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const body = req.body || {};
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) return res.status(400).json({ error: "title required" });
    const focusDate = (typeof body.focusDate === "string" && body.focusDate.trim()) || melbourneDateStr();
    res.json(
      storage.setDailyFocus({
        focusDate,
        taskId: body.taskId ?? null,
        projectId: body.projectId ?? null,
        title,
        linkUrl: body.linkUrl ?? null,
      }),
    );
  });

  app.delete("/api/daily-focus", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const date = String(req.query.date ?? "").trim() || melbourneDateStr();
    storage.clearDailyFocus(date);
    res.json({ ok: true });
  });

  app.get("/api/projects/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    const project = storage.getProject(id);
    if (!project) return res.status(404).json({ error: "not found" });
    const phases = storage.listProjectPhases(id);
    const components = storage.listProjectComponents(id);
    const tasks = storage.listProjectTasks(id);
    const unassigned = tasks.filter((t) => t.componentId == null);
    res.json({ project, phases, components, tasks, unassigned });
  });

  app.patch("/api/projects/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    const beforeProject = storage.getProject(id);
    const allowed = [
      "name",
      "status",
      "priority",
      "description",
      "currentPhaseId",
      "nextActionTaskId",
      // Feature 2 — Project values
      "currentIncomePerHour",
      "futureIncomeEstimate",
      "isPrimaryFutureIncome",
      "communityBenefit",
      "professionalKudos",
      // Stage 20 — PMT fields
      "kind",
      "parentId",
      "pmtLabel",
      "pmtStatus",
      "nextAction",
      "fileStatus",
      "latestThreadUrl",
      "pmtNotes",
      // Stage 22 — first-class space fields
      "spaceName",
      "spaceUrl",
    ];
    const updates: any = {};
    for (const k of allowed) if (k in req.body) updates[k] = req.body[k];

    // Stage 22 — space field validation/normalisation.
    if ("spaceUrl" in updates) {
      const raw = updates.spaceUrl;
      if (raw == null || raw === "") {
        updates.spaceUrl = null;
      } else if (typeof raw !== "string") {
        return res.status(400).json({ error: "invalid_space_url" });
      } else {
        try {
          const u = new URL(raw);
          if (u.protocol !== "http:" && u.protocol !== "https:") {
            return res.status(400).json({ error: "invalid_space_url" });
          }
        } catch {
          return res.status(400).json({ error: "invalid_space_url" });
        }
      }
    }
    if ("spaceName" in updates) {
      const raw = updates.spaceName;
      updates.spaceName = typeof raw === "string" ? (raw.trim() || null) : (raw ?? null);
    }

    // Stage 20 — PMT field validation.
    if ("fileStatus" in updates && updates.fileStatus != null) {
      if (!["present", "partial", "needs files"].includes(updates.fileStatus)) {
        return res.status(400).json({ error: "invalid_file_status" });
      }
    }
    if ("pmtStatus" in updates && updates.pmtStatus != null) {
      if (!["Active", "Parked", "Complete"].includes(updates.pmtStatus)) {
        return res.status(400).json({ error: "invalid_pmt_status" });
      }
    }
    if ("kind" in updates && updates.kind != null) {
      if (!["project", "sub-project", "issue"].includes(updates.kind)) {
        return res.status(400).json({ error: "invalid_kind" });
      }
    }
    // Stage 21 — priority is restricted to the existing two-value enum.
    if ("priority" in updates && updates.priority != null) {
      if (!["high", "low"].includes(updates.priority)) {
        return res.status(400).json({ error: "invalid_priority" });
      }
    }

    // Validate ranges where applicable.
    if ("currentIncomePerHour" in updates && updates.currentIncomePerHour != null) {
      const v = Number(updates.currentIncomePerHour);
      if (!Number.isFinite(v) || v < 0 || v > 100000) {
        return res.status(400).json({ error: "currentIncomePerHour must be between 0 and 100000" });
      }
      updates.currentIncomePerHour = Math.round(v);
    }
    if ("futureIncomeEstimate" in updates && updates.futureIncomeEstimate != null) {
      const v = Number(updates.futureIncomeEstimate);
      if (!Number.isFinite(v) || v < 0 || v > 100000000) {
        return res.status(400).json({ error: "futureIncomeEstimate must be between 0 and 100000000" });
      }
      updates.futureIncomeEstimate = Math.round(v);
    }
    for (const field of ["communityBenefit", "professionalKudos"] as const) {
      if (field in updates && updates[field] != null) {
        const v = Number(updates[field]);
        if (!Number.isInteger(v) || v < 1 || v > 5) {
          return res.status(400).json({ error: `${field} must be an integer 1-5` });
        }
        updates[field] = v;
      }
    }

    // Single-flag invariant: if this project is being marked primary, clear the flag on all others.
    if ("isPrimaryFutureIncome" in updates) {
      updates.isPrimaryFutureIncome = updates.isPrimaryFutureIncome ? 1 : 0;
      if (updates.isPrimaryFutureIncome === 1) {
        for (const p of storage.listProjects()) {
          if (p.id !== id && p.isPrimaryFutureIncome === 1) {
            storage.updateProject(p.id, { isPrimaryFutureIncome: 0 });
          }
        }
      }
    }

    // PMT write-through: keep legacy `status` and `pmtStatus` in sync.
    // When pmtStatus is explicitly set, derive the legacy status from it.
    if ("pmtStatus" in updates && updates.pmtStatus != null) {
      updates.status = legacyStatusForPmtStatus(updates.pmtStatus);
    }
    // When legacy status is patched (without an explicit pmtStatus), reverse-derive pmtStatus.
    if ("status" in updates && !("pmtStatus" in updates)) {
      const current = storage.getProject(id);
      if (current) {
        const currentPmtStatus = current.pmtStatus ?? null;
        const derived = pmtStatusForLegacyStatus(updates.status as string, currentPmtStatus);
        if (derived !== null && derived !== currentPmtStatus) {
          updates.pmtStatus = derived;
        }
      }
    }

    // Stage 21 — focus-of-week routes through a dedicated helper (maps to
    // focus_of_week_at), so keep it out of the generic column updates.
    if ("focusOfWeek" in req.body) {
      storage.setFocusOfWeek(id, !!req.body.focusOfWeek);
    }

    const updated = storage.updateProject(id, updates);
    projectEvents.recordDiff(id, beforeProject as any, storage.getProject(id) as any);
    res.json(updated);
  });

  app.delete("/api/projects/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    storage.deleteProject(id);
    res.json({ ok: true });
  });

  // Phases
  app.post("/api/projects/:id/phases", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const projectId = parseInt(req.params.id, 10);
    const { name, orderIndex } = req.body || {};
    if (!name) return res.status(400).json({ error: "name required" });
    const phase = storage.createProjectPhase({
      projectId, name, orderIndex: Number(orderIndex) || 0, completed: 0,
      createdAt: Date.now(),
    });
    projectEvents.record(projectId, "phase", `Phase added: ${String(name).slice(0, 120)}`);
    res.json(phase);
  });
  app.patch("/api/phases/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    const allowed = ["name", "orderIndex", "completed"];
    const updates: any = {};
    for (const k of allowed) if (k in req.body) updates[k] = req.body[k];
    storage.updateProjectPhase(id, updates);
    res.json({ ok: true });
  });
  app.delete("/api/phases/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    storage.deleteProjectPhase(parseInt(req.params.id, 10));
    res.json({ ok: true });
  });

  // Components
  app.post("/api/projects/:id/components", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const projectId = parseInt(req.params.id, 10);
    const { name, phaseId, orderIndex } = req.body || {};
    if (!name) return res.status(400).json({ error: "name required" });
    const component = storage.createProjectComponent({
      projectId, name, phaseId: phaseId ?? null, orderIndex: Number(orderIndex) || 0,
      createdAt: Date.now(),
    });
    projectEvents.record(projectId, "component", `Component added: ${String(name).slice(0, 120)}`);
    res.json(component);
  });
  app.patch("/api/components/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    const allowed = ["name", "phaseId", "orderIndex"];
    const updates: any = {};
    for (const k of allowed) if (k in req.body) updates[k] = req.body[k];
    storage.updateProjectComponent(id, updates);
    res.json({ ok: true });
  });
  app.delete("/api/components/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    storage.deleteProjectComponent(parseInt(req.params.id, 10));
    res.json({ ok: true });
  });

  // Tasks
  app.post("/api/projects/:id/tasks", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const projectId = parseInt(req.params.id, 10);
    const { title, componentId, deadline, notes, msTodoTaskId } = req.body || {};
    if (!title) return res.status(400).json({ error: "title required" });
    res.json(storage.createProjectTask({
      projectId,
      componentId: componentId ?? null,
      title,
      notes: notes ?? "",
      deadline: deadline ?? null,
      msTodoTaskId: msTodoTaskId ?? null,
      completed: 0,
      orderIndex: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as any));
  });
  app.patch("/api/tasks/project/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    const allowed = ["title", "componentId", "deadline", "notes", "completed", "orderIndex"];
    const updates: any = {};
    for (const k of allowed) if (k in req.body) updates[k] = req.body[k];
    const beforeTask = projectEvents.getProjectTask(id);
    // Stage 31 — engaging with a project capture clears its "[check]" marker.
    const checkRow = rawSqlite
      .prepare(`SELECT title, notes, deadline, component_id AS componentId, completed FROM project_tasks WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    const cleared = stripProjectCheck(checkRow, updates);
    if (cleared !== undefined) updates.notes = cleared;
    storage.updateProjectTask(id, updates);
    const afterTask = projectEvents.getProjectTask(id);
    if (beforeTask && afterTask && !beforeTask.completed && afterTask.completed) {
      projectEvents.record(afterTask.projectId, "task_done", `Task done: ${afterTask.title.slice(0, 160)}`, { taskId: id });
    }
    res.json({ ok: true });
  });
  app.delete("/api/tasks/project/:id", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    storage.deleteProjectTask(parseInt(req.params.id, 10));
    res.json({ ok: true });
  });

  // ===== PMT component fields (narrative status, notes, phase description) =====
  // Follows existing PMT conventions: session-gated, field-level validation,
  // unknown-field rejection, concise JSON errors. Optional URL fields must be
  // a valid http(s) URL or blank.
  const isBlankOrValidUrl = (v: unknown): boolean => {
    if (v == null || v === "") return true;
    if (typeof v !== "string") return false;
    try {
      const u = new URL(v);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  };

  // Narrative status on a component (projects row).
  app.patch("/api/projects/:id/narrative-status", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    if (!storage.getProject(id)) return res.status(404).json({ error: "not found" });
    const allowed = [
      "latestNarrativeStatus",
      "latestNarrativeStatusSourceUrl",
      "latestNarrativeStatusSourceLabel",
    ];
    for (const k of Object.keys(req.body || {})) {
      if (!allowed.includes(k)) return res.status(400).json({ error: `unknown_field: ${k}` });
    }
    const { latestNarrativeStatus, latestNarrativeStatusSourceUrl, latestNarrativeStatusSourceLabel } = req.body || {};
    if (typeof latestNarrativeStatus !== "string" || latestNarrativeStatus.trim() === "") {
      return res.status(400).json({ error: "latestNarrativeStatus required" });
    }
    if (latestNarrativeStatus.length > 2000) {
      return res.status(400).json({ error: "latestNarrativeStatus too long (max 2000)" });
    }
    if (!isBlankOrValidUrl(latestNarrativeStatusSourceUrl)) {
      return res.status(400).json({ error: "invalid_source_url" });
    }
    const updated = storage.updateProjectNarrativeStatus(id, {
      latestNarrativeStatus,
      sourceUrl: latestNarrativeStatusSourceUrl || null,
      sourceLabel: latestNarrativeStatusSourceLabel || null,
    });
    res.json(updated);
  });

  // Phase description & objectives.
  app.patch("/api/phases/:phaseId/description", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const phaseId = parseInt(req.params.phaseId, 10);
    const allowed = ["description", "descriptionSourceUrl", "descriptionSourceLabel"];
    for (const k of Object.keys(req.body || {})) {
      if (!allowed.includes(k)) return res.status(400).json({ error: `unknown_field: ${k}` });
    }
    const { description, descriptionSourceUrl, descriptionSourceLabel } = req.body || {};
    if (typeof description !== "string" || description.trim() === "") {
      return res.status(400).json({ error: "description required" });
    }
    if (description.length > 5000) {
      return res.status(400).json({ error: "description too long (max 5000)" });
    }
    if (!isBlankOrValidUrl(descriptionSourceUrl)) {
      return res.status(400).json({ error: "invalid_source_url" });
    }
    const updated = storage.updatePhaseDescription(phaseId, {
      description,
      sourceUrl: descriptionSourceUrl || null,
      sourceLabel: descriptionSourceLabel || null,
    });
    if (!updated) return res.status(404).json({ error: "not found" });
    res.json(updated);
  });

  // Component notes timeline.
  app.get("/api/projects/:id/notes", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    res.json(storage.listComponentNotes("project", id));
  });
  app.post("/api/projects/:id/notes", async (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(req.params.id, 10);
    if (!storage.getProject(id)) return res.status(404).json({ error: "not found" });
    // sourceLabel is server-derived (page title), so the client cannot set it.
    const allowed = ["noteDate", "title", "body", "sourceUrl"];
    for (const k of Object.keys(req.body || {})) {
      if (!allowed.includes(k)) return res.status(400).json({ error: `unknown_field: ${k}` });
    }
    const { noteDate, title, body, sourceUrl } = req.body || {};
    if (typeof body !== "string" || body.trim() === "") {
      return res.status(400).json({ error: "body required" });
    }
    if (typeof noteDate !== "string" || noteDate.trim() === "") {
      return res.status(400).json({ error: "noteDate required" });
    }
    if (title != null && typeof title === "string" && title.length > 200) {
      return res.status(400).json({ error: "title too long (max 200)" });
    }
    // Validate + auto-fetch the thread title. Invalid URL -> 400; a valid URL
    // whose title cannot be fetched still stores the URL with a null label.
    const source = await resolveNoteSource(sourceUrl);
    if (!source.ok) return res.status(400).json({ error: source.error });
    const note = storage.createComponentNote({
      componentType: "project",
      componentId: id,
      noteDate,
      title: title || null,
      body,
      sourceUrl: source.sourceUrl,
      sourceLabel: source.sourceLabel,
    });
    projectEvents.record(id, "note", `Note: ${String(title || body).replace(/\s+/g, " ").slice(0, 140)}`);
    res.json(note);
  });
  app.patch("/api/component-notes/:noteId", async (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const noteId = parseInt(req.params.noteId, 10);
    // sourceLabel is server-derived from sourceUrl, so the client cannot set it.
    const allowed = ["noteDate", "title", "body", "sourceUrl"];
    const updates: any = {};
    for (const k of Object.keys(req.body || {})) {
      if (!allowed.includes(k)) return res.status(400).json({ error: `unknown_field: ${k}` });
      updates[k] = req.body[k];
    }
    if ("body" in updates && (typeof updates.body !== "string" || updates.body.trim() === "")) {
      return res.status(400).json({ error: "body required" });
    }
    if ("title" in updates && updates.title != null && typeof updates.title === "string" && updates.title.length > 200) {
      return res.status(400).json({ error: "title too long (max 200)" });
    }
    if ("sourceUrl" in updates) {
      const source = await resolveNoteSource(updates.sourceUrl);
      if (!source.ok) return res.status(400).json({ error: source.error });
      updates.sourceUrl = source.sourceUrl;
      updates.sourceLabel = source.sourceLabel;
    }
    const updated = storage.updateComponentNote(noteId, updates);
    if (!updated) return res.status(404).json({ error: "not found" });
    res.json(updated);
  });
  app.delete("/api/component-notes/:noteId", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    storage.deleteComponentNote(parseInt(req.params.noteId, 10));
    res.json({ ok: true });
  });

  // Bulk ingest from MS To Do (called by cron)
  app.post("/api/projects/ingest", (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const { lists } = req.body || {};
    if (!Array.isArray(lists)) return res.status(400).json({ error: "lists array required" });
    const summary: any = { projects: 0, tasks: 0 };
    for (const list of lists) {
      // list: { msTodoListId, name, status, tasks: [{ msTodoTaskId, title, notes?, deadline?, completed? }] }
      const proj = storage.upsertProjectByListId({
        msTodoListId: list.msTodoListId,
        name: list.name,
        status: list.status || "active",
        priority: "low",
        description: "",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as any);
      summary.projects++;
      for (const t of (list.tasks || [])) {
        storage.upsertProjectTaskByMsId({
          projectId: proj.id,
          componentId: null,
          msTodoTaskId: t.msTodoTaskId,
          title: t.title || "",
          notes: t.notes || "",
          deadline: t.deadline ?? null,
          completed: t.completed ? 1 : 0,
          orderIndex: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        } as any);
        summary.tasks++;
      }
    }
    res.json(summary);
  });

  // ====== DAILY FACTORS (Mood + lightweight measures) ======
  // Allowed values per measure — kept loose at the API layer; UI enforces choice.
  const FACTOR_KEYS = [
    "mood",
    "energy",
    "cognitiveLoad",
    "sleepQuality",
    "focus",
    "valuesAlignment",
  ] as const;

  app.get("/api/daily-factors/today", (_req, res) => {
    const date = melbourneDateStr();
    const row = storage.getDailyFactors(date) ?? null;
    res.json({ date, factors: row });
  });

  app.get("/api/daily-factors/:ymd", (req, res) => {
    const ymd = String(req.params.ymd);
    const row = storage.getDailyFactors(ymd) ?? null;
    res.json({ date: ymd, factors: row });
  });

  app.patch("/api/daily-factors/:ymd", (req, res) => {
    const ymd = String(req.params.ymd);
    const patch: any = {};
    for (const k of FACTOR_KEYS) {
      if (k in (req.body ?? {})) {
        const v = req.body[k];
        patch[k] = v === "" || v === undefined ? null : v;
      }
    }
    const row = storage.upsertDailyFactors(ymd, patch);
    res.json(row);
  });

  app.get("/api/daily-factors", (req, res) => {
    const from = String(req.query.from ?? "");
    const to = String(req.query.to ?? "");
    if (!from || !to) {
      return res.status(400).json({ error: "from and to query params required (YYYY-MM-DD)" });
    }
    res.json(storage.listDailyFactorsBetween(from, to));
  });

  // ====== ISSUES (contextual life issues log) ======
  const ISSUE_CATEGORIES = new Set(["relationship", "house", "kids", "work", "other"]);
  const ISSUE_STATUSES = new Set(["open", "ongoing", "resolved"]);
  const SUPPORT_TYPES = new Set(["listen", "problem_solve", "practical"]);

  app.get("/api/issues", (req, res) => {
    const opts: { status?: string; from?: string; to?: string } = {};
    if (req.query.status) opts.status = String(req.query.status);
    if (req.query.from) opts.from = String(req.query.from);
    if (req.query.to) opts.to = String(req.query.to);
    res.json(storage.listIssues(opts));
  });

  app.get("/api/issues/this-week", (_req, res) => {
    const today = melbourneDateStr();
    // Compute Monday of current week (Melbourne) using Date math.
    const d = new Date(today + "T00:00:00");
    const dow = d.getDay(); // Sun=0..Sat=6
    const offsetToMonday = dow === 0 ? -6 : 1 - dow;
    const monday = new Date(d);
    monday.setDate(d.getDate() + offsetToMonday);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    const fmt = (x: Date) =>
      `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
    const mondayYmd = fmt(monday);
    const sundayYmd = fmt(sunday);
    // Issues created this week, plus any still-open/ongoing issues from earlier.
    const thisWeek = storage.listIssues({ from: mondayYmd, to: sundayYmd });
    const carriedOver = storage
      .listIssues({})
      .filter(
        (i) =>
          (i.status === "open" || i.status === "ongoing") &&
          i.createdYmd < mondayYmd,
      );
    res.json({
      mondayYmd,
      sundayYmd,
      thisWeek,
      carriedOver,
    });
  });

  app.get("/api/issues/:id", (req, res) => {
    const id = Number(req.params.id);
    const row = storage.getIssue(id);
    if (!row) return res.status(404).json({ error: "not found" });
    res.json(row);
  });

  app.post("/api/issues", (req, res) => {
    const b = req.body ?? {};
    if (!ISSUE_CATEGORIES.has(b.category)) {
      return res.status(400).json({ error: "invalid category" });
    }
    const status = b.status && ISSUE_STATUSES.has(b.status) ? b.status : "open";
    const supportType = b.supportType && SUPPORT_TYPES.has(b.supportType) ? b.supportType : null;
    const row = storage.createIssue({
      createdYmd: String(b.createdYmd ?? melbourneDateStr()),
      category: b.category,
      note: b.note ? String(b.note).slice(0, 200) : null,
      needSupport: b.needSupport ? 1 : 0,
      supportType: b.needSupport ? supportType : null,
      status,
      resolvedYmd: status === "resolved" ? String(b.resolvedYmd ?? melbourneDateStr()) : null,
      sourcePage: String(b.sourcePage ?? "reflect"),
    });
    res.json(row);
  });

  app.patch("/api/issues/:id", (req, res) => {
    const id = Number(req.params.id);
    const existing = storage.getIssue(id);
    if (!existing) return res.status(404).json({ error: "not found" });
    const b = req.body ?? {};
    const patch: any = {};
    if ("category" in b) {
      if (!ISSUE_CATEGORIES.has(b.category)) return res.status(400).json({ error: "invalid category" });
      patch.category = b.category;
    }
    if ("note" in b) patch.note = b.note ? String(b.note).slice(0, 200) : null;
    if ("needSupport" in b) {
      patch.needSupport = b.needSupport ? 1 : 0;
      if (!b.needSupport) patch.supportType = null;
    }
    if ("supportType" in b) {
      patch.supportType = b.supportType && SUPPORT_TYPES.has(b.supportType) ? b.supportType : null;
    }
    if ("status" in b) {
      if (!ISSUE_STATUSES.has(b.status)) return res.status(400).json({ error: "invalid status" });
      patch.status = b.status;
      if (b.status === "resolved") {
        patch.resolvedYmd = String(b.resolvedYmd ?? melbourneDateStr());
      } else {
        patch.resolvedYmd = null;
      }
    }
    const row = storage.updateIssue(id, patch);
    res.json(row);
  });

  app.delete("/api/issues/:id", (req, res) => {
    const id = Number(req.params.id);
    storage.deleteIssue(id);
    res.json({ ok: true });
  });

  // Stage 16 — Scheduling search.
  app.post("/api/scheduling/search", async (req, res) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;

    // Resolve events from requested sources.
    // Sources: "outlook" → merged planner events (Outlook + AUPFHS ICS);
    //          "buoy"   → same merged events (Oliver-owned; in a single-user
    //                     app the whole planner is Oliver's);
    //          "ics:<feedId>" → reserved for synced ICS feeds (Stage 17);
    //                          not yet resolvable, silently skipped.
    const rawSources = body.sources;
    const sources: string[] = Array.isArray(rawSources)
      ? rawSources.filter((s): s is string => typeof s === "string")
      : [];

    const enabledEvents: import("./ics").CalEvent[] = [];
    if (sources.includes("outlook") || sources.includes("buoy")) {
      try {
        const events = await getMergedPlannerEvents();
        for (const ev of events) enabledEvents.push(ev);
      } catch {
        // Non-fatal: if ICS fetch fails treat as empty calendar.
      }
    }
    // ics:<feedId> sources are wired in Stage 17; skip silently here.

    const result = await handleSchedulingSearch({ body, events: enabledEvents });
    res.status(result.status).json(result.body);
  });

  // Feature 5 — Coach API.
  registerCoachRoutes({
    app,
    requireUserOrOrchestrator,
    getMergedPlannerEvents,
    computeAvailableHoursThisWeek,
  });

  // Stage 19 (2026-05-16) — Sibling LLM proxy. Mounts /api/llm/chat and
  // /api/llm/health. Loopback-only; auth via X-Sibling-Id + X-Sibling-Auth.
  // No session middleware — these are system-to-system endpoints.
  registerLLMProxyRoutes(app);

  // ---- Stage 41: read-only Thread log (written by the daily Perplexity Automation) ----
  registerThreadLogRoutes(app, {
    isSyncRequest: (req) => {
      if (!SYNC_SECRET) return false;
      const provided = readSyncSecretHeader(req);
      return Boolean(provided) && provided === SYNC_SECRET;
    },
  });

  // -----------------------------------------------------------------------
  // Stage 17 — Calendar settings API (apex only, behind session auth)
  // -----------------------------------------------------------------------

  // GET /api/settings/calendars — read all calendar settings
  app.get("/api/settings/calendars", (req: Request, res: Response) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    res.json({
      public_calendar_enabled: getSetting(KEY.PUBLIC_CALENDAR_ENABLED) === "1",
      public_calendar_label: getSetting(KEY.PUBLIC_CALENDAR_LABEL),
      public_calendar_bookable_window_json: getSetting(KEY.PUBLIC_CALENDAR_BOOKABLE_WINDOW_JSON),
      private_calendar_enabled: getSetting(KEY.PRIVATE_CALENDAR_ENABLED) === "1",
      private_calendar_user: getSetting(KEY.PRIVATE_CALENDAR_USER),
      // Tokens shown but hashed versions of passwords never exposed
      public_calendar_token: getSetting(KEY.PUBLIC_CALENDAR_TOKEN),
      private_calendar_token: getSetting(KEY.PRIVATE_CALENDAR_TOKEN),
    });
  });

  // PATCH /api/settings/calendars — update calendar settings
  app.patch("/api/settings/calendars", async (req: Request, res: Response) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const body = req.body as Record<string, unknown>;

    if (typeof body.public_calendar_enabled === "boolean") {
      setSetting(KEY.PUBLIC_CALENDAR_ENABLED, body.public_calendar_enabled ? "1" : "0");
    }
    if (typeof body.public_calendar_label === "string") {
      setSetting(KEY.PUBLIC_CALENDAR_LABEL, body.public_calendar_label);
    }
    if (typeof body.public_calendar_bookable_window_json === "string") {
      setSetting(KEY.PUBLIC_CALENDAR_BOOKABLE_WINDOW_JSON, body.public_calendar_bookable_window_json);
    }
    if (typeof body.private_calendar_enabled === "boolean") {
      setSetting(KEY.PRIVATE_CALENDAR_ENABLED, body.private_calendar_enabled ? "1" : "0");
    }
    if (typeof body.private_calendar_user === "string") {
      setSetting(KEY.PRIVATE_CALENDAR_USER, body.private_calendar_user);
    }
    if (typeof body.private_calendar_password === "string" && body.private_calendar_password) {
      const hash = await bcrypt.hash(body.private_calendar_password as string, 10);
      setSetting(KEY.PRIVATE_CALENDAR_PASSWORD_HASH, hash);
    }
    res.json({ ok: true });
  });

  // POST /api/settings/calendars/rotate-token — rotate public/private tokens
  app.post("/api/settings/calendars/rotate-token", (req: Request, res: Response) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const which = String(req.body?.which ?? "");
    let tokenKey: string;
    if (which === "public") tokenKey = KEY.PUBLIC_CALENDAR_TOKEN;
    else if (which === "private") tokenKey = KEY.PRIVATE_CALENDAR_TOKEN;
    else return void res.status(400).json({ error: "which must be public|private" });
    const newToken = rotateToken(tokenKey);
    res.json({ token: newToken });
  });

  // -----------------------------------------------------------------------
  // Stage 17 — public_calendar_blocks CRUD (apex only)
  // -----------------------------------------------------------------------

  app.get("/api/settings/calendars/blocks", (req: Request, res: Response) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    res.json({ blocks: listPublicCalendarBlocks() });
  });

  app.post("/api/settings/calendars/blocks", (req: Request, res: Response) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    try {
      const block = createPublicCalendarBlock(req.body);
      res.status(201).json(block);
    } catch (err: any) {
      res.status(400).json({ error: String(err.message) });
    }
  });

  app.delete("/api/settings/calendars/blocks/:id", (req: Request, res: Response) => {
    if (!requireUserOrOrchestrator(req, res)) return;
    const id = parseInt(String(req.params.id), 10);
    if (!id) return void res.status(400).json({ error: "invalid id" });
    const ok = deletePublicCalendarBlock(id);
    if (!ok) return void res.status(404).json({ error: "not found" });
    res.status(204).send();
  });

  // -----------------------------------------------------------------------
  // Buoy adhoc events (2026-08-01) — user-added events merged into the
  // Oliver-Work / Oliver-Personal / Family ICS bundles by build_calendars.py.
  // Per-category ICS endpoints below are consumed by the calendar sync cron.
  // -----------------------------------------------------------------------
  {
    const {
      listBuoyEvents,
      getBuoyEvent,
      createBuoyEvent,
      patchBuoyEvent,
      deleteBuoyEvent,
      isBuoyEventCategory,
      BUOY_EVENT_CATEGORIES,
      getCalendarDirtySince,
      clearCalendarDirty,
    } = await import("./buoy-events-storage");
    const { emitAdhocCategoryIcs, emitEmptyAdhocIcs } = await import("./buoy-events-ics");

    app.get("/api/events", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      const category = req.query.category ? String(req.query.category) : undefined;
      if (category && !isBuoyEventCategory(category)) {
        return void res.status(400).json({ error: "invalid category" });
      }
      const fromUtc = req.query.from ? String(req.query.from) : undefined;
      const toUtc = req.query.to ? String(req.query.to) : undefined;
      const events = listBuoyEvents({
        category: category as any,
        fromUtc,
        toUtc,
      });
      res.json({ events, categories: BUOY_EVENT_CATEGORIES });
    });

    app.get("/api/events/:id", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      const id = parseInt(String(req.params.id), 10);
      if (!id) return void res.status(400).json({ error: "invalid id" });
      const ev = getBuoyEvent(id);
      if (!ev || ev.deleted_at) return void res.status(404).json({ error: "not found" });
      res.json(ev);
    });

    app.post("/api/events", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      try {
        const ev = createBuoyEvent({ ...req.body, added_by: "admin" });
        res.status(201).json(ev);
      } catch (err: any) {
        res.status(400).json({ error: String(err.message) });
      }
    });

    app.patch("/api/events/:id", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      const id = parseInt(String(req.params.id), 10);
      if (!id) return void res.status(400).json({ error: "invalid id" });
      try {
        const ev = patchBuoyEvent(id, req.body);
        if (!ev) return void res.status(404).json({ error: "not found" });
        res.json(ev);
      } catch (err: any) {
        res.status(400).json({ error: String(err.message) });
      }
    });

    app.delete("/api/events/:id", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      const id = parseInt(String(req.params.id), 10);
      if (!id) return void res.status(400).json({ error: "invalid id" });
      const ok = deleteBuoyEvent(id);
      if (!ok) return void res.status(404).json({ error: "not found" });
      res.status(204).send();
    });

    // Legacy per-category ICS endpoints consumed by build_calendars.py.
    // Stage 39: Buoy events now go to the phone via the private /cal/events/
    // feeds and into the planner server-side, so these return an empty
    // calendar (kept so the weekly rebuild doesn't error, and so the roster
    // bundles stop carrying duplicate copies).
    function serveLegacyAdhocIcs(name: string) {
      return (req: Request, res: Response) => {
        if (!requireUserOrOrchestrator(req, res)) return;
        res.setHeader("Content-Type", "text/calendar; charset=utf-8");
        res.setHeader("Cache-Control", "private, max-age=60");
        res.send(emitEmptyAdhocIcs(name));
      };
    }
    app.get("/api/adhoc-events/oliver-work.ics", serveLegacyAdhocIcs("Buoy Adhoc — Oliver Work"));
    app.get("/api/adhoc-events/oliver-personal.ics", serveLegacyAdhocIcs("Buoy Adhoc — Oliver Personal"));
    app.get("/api/adhoc-events/family.ics", serveLegacyAdhocIcs("Buoy Adhoc — Family"));

    // Stage 39 — private phone feeds: /cal/events/<work|personal|social>.ics?t=<token>.
    // One token covers all three; wrong/missing token -> 404. /cal/ is
    // allowlisted in server/auth.ts (subscription apps can't send cookies).
    const EVENTS_FEED_TOKEN_KEY = "buoy_events_feed_token";
    const SLUG_TO_CATEGORY: Record<string, "oliver_work" | "oliver_personal" | "social"> = {
      work: "oliver_work",
      personal: "oliver_personal",
      social: "social",
    };
    function eventsFeedLinks(token: string) {
      const base = "https://buoy.thinhalo.com/cal/events";
      return {
        work: `${base}/work.ics?t=${token}`,
        personal: `${base}/personal.ics?t=${token}`,
        social: `${base}/social.ics?t=${token}`,
      };
    }
    function checkEventsFeedToken(provided: unknown): boolean {
      const want = getSetting(EVENTS_FEED_TOKEN_KEY) ?? "";
      if (!want || typeof provided !== "string" || !provided) return false;
      const a = Buffer.from(provided);
      const b = Buffer.from(want);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    app.get("/cal/events/:slug.ics", (req: Request, res: Response) => {
      const cat = SLUG_TO_CATEGORY[String(req.params.slug)];
      if (!cat || !checkEventsFeedToken(req.query.t)) return void res.status(404).send("Not Found");
      const now = Date.now();
      const events = listBuoyEvents({
        category: cat,
        fromUtc: new Date(now - 90 * 86400000).toISOString(),
        toUtc: new Date(now + 24 * 30 * 86400000).toISOString(),
      });
      res.setHeader("Content-Type", "text/calendar; charset=utf-8");
      res.setHeader("Content-Disposition", `inline; filename="buoy-${req.params.slug}.ics"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Robots-Tag", "noindex");
      res.send(emitAdhocCategoryIcs(cat, events));
    });
    app.get("/api/calendar/events-feed", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      const token = getSetting(EVENTS_FEED_TOKEN_KEY) ?? "";
      res.json(token ? { tokenSet: true, links: eventsFeedLinks(token) } : { tokenSet: false });
    });
    // Creating a new token invalidates the old links (re-subscribe needed).
    app.post("/api/calendar/events-feed/token", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      const token = crypto.randomBytes(24).toString("base64url");
      setSetting(EVENTS_FEED_TOKEN_KEY, token);
      res.json({ tokenSet: true, links: eventsFeedLinks(token) });
    });

    // Dirty-flag surface for the hourly cheap-tick cron (Phase 3).
    app.get("/api/calendar/dirty", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      const since = getCalendarDirtySince();
      res.json({ dirty: since !== null, since });
    });
    app.post("/api/calendar/dirty/clear", (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      clearCalendarDirty();
      res.json({ ok: true });
    });

    // Free-text event parser — uses baked Perplexity Sonar key. Returns
    // structured event fields the frontend pre-fills in the Add Event dialog
    // (user then confirms/edits before saving).
    const { parseFreeTextEvent } = await import("./buoy-events-parse");
    app.post("/api/events/parse", async (req: Request, res: Response) => {
      if (!requireUserOrOrchestrator(req, res)) return;
      const text = String(req.body?.text ?? "").trim();
      if (!text) {
        return void res.status(400).json({ error: "text required" });
      }
      if (text.length > 2000) {
        return void res.status(400).json({ error: "text too long (max 2000 chars)" });
      }
      const referenceDate = String(req.body?.referenceDate ?? new Date().toISOString());
      try {
        // Stage 39 — local Ollama first (same URL/model as email triage).
        let ollamaUrl = "http://127.0.0.1:11434";
        let ollamaModel = "qwen2.5:7b";
        try {
          const { DEFAULT_CONFIG, mergeConfig } = await import("./ontime/config");
          const row = (rawSqlite as any).prepare(`SELECT json FROM ontime_config WHERE id = 1`).get() as { json: string } | undefined;
          const cfg = row ? mergeConfig(DEFAULT_CONFIG, JSON.parse(row.json)) : DEFAULT_CONFIG;
          ollamaUrl = cfg.ollamaUrl || ollamaUrl;
          ollamaModel = cfg.ollamaModel || ollamaModel;
        } catch { /* table missing on a fresh DB — use defaults */ }
        const parsed = await parseFreeTextEvent(text, referenceDate, { ollamaUrl, ollamaModel });
        res.json(parsed);
      } catch (err: any) {
        const status = err?.status ?? 500;
        res.status(status).json({
          error: String(err?.message ?? err),
          details: err?.details,
        });
      }
    });
  }

  // -----------------------------------------------------------------------
  // Stage 17 — Apex private ICS endpoints (Basic auth + token URL).
  // These keep the author's existing subscriptions working without re-subscribe.
  // -----------------------------------------------------------------------

  async function serveApexPrivateIcs(req: Request, res: Response): Promise<void> {
    const privEnabled = getSetting(KEY.PRIVATE_CALENDAR_ENABLED) === "1";
    if (!privEnabled) return void res.status(404).send("Not Found");

    // Token-in-path variant
    if (req.params?.token) {
      const storedToken = getSetting(KEY.PRIVATE_CALENDAR_TOKEN) ?? "";
      if (!storedToken || req.params.token !== storedToken) {
        return void res.status(404).send("Not Found");
      }
    } else {
      // Basic auth
      const authHeader = req.header("authorization") ?? "";
      if (!authHeader.toLowerCase().startsWith("basic ")) {
        res.setHeader("WWW-Authenticate", 'Basic realm="Buoy private calendar"');
        return void res.status(401).send("Unauthorised");
      }
      let decoded: string;
      try { decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8"); }
      catch { return void res.status(401).send("Unauthorised"); }
      const colon = decoded.indexOf(":");
      if (colon < 0) return void res.status(401).send("Unauthorised");
      const user = decoded.slice(0, colon);
      const pass = decoded.slice(colon + 1);
      const storedUser = getSetting(KEY.PRIVATE_CALENDAR_USER) ?? "";
      const storedHash = getSetting(KEY.PRIVATE_CALENDAR_PASSWORD_HASH) ?? "";
      if (!storedUser || !storedHash || user !== storedUser) {
        res.setHeader("WWW-Authenticate", 'Basic realm="Buoy private calendar"');
        return void res.status(401).send("Unauthorised");
      }
      const ok = await bcrypt.compare(pass, storedHash);
      if (!ok) {
        res.setHeader("WWW-Authenticate", 'Basic realm="Buoy private calendar"');
        return void res.status(401).send("Unauthorised");
      }
    }

    const s = storage.getSettings();
    const allFeeds: Parameters<typeof getCachedEventsForFeeds>[0] = [];
    if (s.calendar_ics_url) allFeeds.push({ url: s.calendar_ics_url });
    if (s.aupfhs_ics_url) allFeeds.push({ url: s.aupfhs_ics_url });
    if (s.shared_ics_url) allFeeds.push(sharedFeedSpec(s.shared_ics_url));

    const now = Date.now();
    const fromUtc = new Date(now - 90 * 86400000).toISOString();
    const toUtc = new Date(now + 12 * 7 * 86400000).toISOString();

    let calEvents: import("./ics").CalEvent[] = [];
    try { calEvents = busyOnly(withLiveAdhoc(await getCachedEventsForFeeds(allFeeds))); } catch {}

    const { emitPrivateIcs } = await import("./public-calendar");
    const ics = emitPrivateIcs(calEvents);
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", 'inline; filename="private.ics"');
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(ics);
  }

  app.get("/cal/private.ics", serveApexPrivateIcs);
  app.get("/cal/private/:token.ics", serveApexPrivateIcs);

  return httpServer;
}
