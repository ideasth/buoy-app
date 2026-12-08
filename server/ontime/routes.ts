// filepath: /home/user/workspace/anchor/server/ontime/routes.ts
// Stage 25 (On Time) — HTTP routes + engine bootstrap. Registered from
// server/routes.ts once getMergedPlannerEvents exists. All routes need a
// signed-in user or the orchestrator secret, except the ack endpoint,
// which is authorised by its single-use random token (ntfy action buttons
// on the phone/watch cannot carry a session cookie).

import { renderStatusRss } from "./statusfeed";
import fs from "node:fs";
import path from "node:path";
import type { Express, Request, Response } from "express";
import type { Database as Db } from "better-sqlite3";
import { OnTimeStore, TRIAGE_CATEGORIES } from "./store";
import { OnTimeEngine, type EngineDeps } from "./engine";
import { planCues, runningLateSmsUrl, type PlanEvent } from "./plan";
import { ntfyConfigured, parseOpsAlert, secretsDir, sendNtfy } from "./notify";
import { buildUnsubPlan } from "./unsubscribe";
import { readGraphCreds, setMessageFlag, getMessageForUnsubscribe, getMessageCategories, patchMessage, moveMessage, findMessageByInternetId } from "./graph";
import { linkUploadedEmails } from "./upload-links";
import { planMailSync, planPruneCleanup, runMailSync, isEmptyPlan, PerRowQueue, type MailOps } from "./mailsync";
import { applyFlag, type FlagSyncDeps } from "./flagsync";
import { parseUpload, parseZip } from "./upload";
import express from "express";
import type { TriageCategory } from "./store";
import { ELGIN_SUMMARY_PREFIX, isElginBlock } from "../elgin-feed";
import { addDaysKey, melbDateKey, melbToUtcMs } from "./time";

export interface OnTimeRouteDeps {
  db: Db;
  guard: (req: Request, res: Response) => boolean;
  getEvents: () => Promise<any[]>;
  listTravelLocations: () => any[];
  getTravelOverride: (uid: string) => any;
  homeAddress: () => string | null;
  resolveTravel: (o: { event: any; locations: any[]; override: any; homeAddress: string | null }) => any;
  getTop3Titles: (dateKey: string) => string[];
  createTask: (t: { title: string; dueAt: number; notes: string }) => number | null;
  startEngine?: boolean;
  getCaptureDigest?: EngineDeps["getCaptureDigest"];
}

export interface ScheduleItem { uid: string; kind: "session" | "appointment"; title: string; startMs: number; endMs: number; location: string | null }

/** Elgin House sessions (roster or synthesised) and Xestro appointments in [from, to). */
export function elginSchedule(events: any[], from: number, to: number): ScheduleItem[] {
  const out: ScheduleItem[] = [];
  for (const ev of events ?? []) {
    if (!ev || ev.allDay) continue;
    const summary = String(ev.summary ?? "").trim();
    const uid = String(ev.uid ?? "");
    const isAppt = summary.startsWith(ELGIN_SUMMARY_PREFIX);
    const isSession = !isAppt && (uid.startsWith("elgin-session-") || isElginBlock(ev));
    if (!isAppt && !isSession) continue;
    const startMs = Date.parse(ev.start);
    const endMs = Date.parse(ev.end ?? ev.start);
    if (!Number.isFinite(startMs) || startMs < from || startMs >= to) continue;
    const title = isAppt ? summary.slice(ELGIN_SUMMARY_PREFIX.length).trim().replace(/^EH:\s*/, "") : summary;
    out.push({ uid, kind: isAppt ? "appointment" : "session", title, startMs, endMs: Number.isFinite(endMs) ? endMs : startMs, location: ev.location ?? null });
  }
  // Sessions before their appointments at the same start time.
  return out.sort((a, b) => a.startMs - b.startMs || (a.kind === b.kind ? 0 : a.kind === "session" ? -1 : 1));
}

export function toPlanEvents(deps: OnTimeRouteDeps, events: any[]): PlanEvent[] {
  const locations = deps.listTravelLocations();
  const home = deps.homeAddress();
  const out: PlanEvent[] = [];
  for (const ev of events) {
    // Stage 28 — Daisy's and unprefixed shared events are information only.
    if (ev?.infoOnly) continue;
    const startMs = Date.parse(ev.start);
    const endMs = Date.parse(ev.end ?? ev.start);
    if (!Number.isFinite(startMs)) continue;
    let allow: number | null = null;
    let locName: string | null = null;
    try {
      const m = deps.resolveTravel({ event: ev, locations, override: deps.getTravelOverride(ev.uid) ?? null, homeAddress: home });
      allow = typeof m?.allowMinutes === "number" && m.allowMinutes > 0 ? m.allowMinutes : null;
      locName = m?.matchedLocation?.name ?? null;
    } catch { /* no travel */ }
    out.push({
      uid: String(ev.uid), summary: String(ev.summary ?? ""), location: ev.location ?? undefined,
      startMs, endMs: Number.isFinite(endMs) ? endMs : startMs, allDay: Boolean(ev.allDay),
      travelAllowMinutes: allow, travelLocationName: locName,
    });
  }
  return out;
}

function secretPresent(name: string): boolean {
  try { return fs.statSync(path.join(secretsDir(), name)).size > 0; } catch { return false; }
}

let engineSingleton: OnTimeEngine | null = null;
export function getOnTimeEngine(): OnTimeEngine | null { return engineSingleton; }

export function registerOnTimeRoutes(app: Express, deps: OnTimeRouteDeps): { store: OnTimeStore; engine: OnTimeEngine } {
  const store = new OnTimeStore(deps.db);
  const getPlanEvents = async () => toPlanEvents(deps, await deps.getEvents());
  const engine = new OnTimeEngine({
    store, getPlanEvents, getTop3Titles: deps.getTop3Titles,
    createDeadlineTask: deps.createTask, send: sendNtfy,
    getCaptureDigest: deps.getCaptureDigest,
    beforeTriagePrune: async (olderThanMs) => {
      if (!readGraphCreds()) return;
      for (const r of store.pruneCandidatesWithOutlookMarks(olderThanMs)) {
        await mailQueue.run(r.id, async () => {
          const row = store.getTriage(r.id);
          if (!row) return;
          const plan = planPruneCleanup(row);
          if (!isEmptyPlan(plan)) await runMailSync(mailOps, (rid, rec) => store.setMailSyncResult(rid, rec), row, plan);
        });
      }
    },
  });
  engineSingleton = engine;

  const flagDeps: FlagSyncDeps = {
    setFlag: async (externalId, status) => {
      const c = readGraphCreds();
      if (!c) throw new Error("Graph credentials not installed");
      await setMessageFlag(c, externalId, status);
    },
    record: (id, state, error) => store.setFlagResult(id, state, error),
  };

  // Stage 30 — labels + filing. Ops resolve credentials per call.
  const creds = () => { const c = readGraphCreds(); if (!c) throw new Error("Graph credentials not installed"); return c; };
  const mailOps: MailOps = {
    getCategories: (id) => getMessageCategories(creds(), id),
    patchMessage: (id, body) => patchMessage(creds(), id, body),
    move: (id, dest) => moveMessage(creds(), id, dest),
  };
  const mailQueue = new PerRowQueue();
  const syncRow = (id: number, opts: { flags: boolean; filing: boolean }) =>
    mailQueue.run(id, async () => {
      const row = store.getTriage(id); // re-read inside the queue: latest id + state
      if (!row) return { ok: false, error: "not found", plan: null };
      const plan = planMailSync(row, opts);
      if (isEmptyPlan(plan)) return { ok: true, plan };
      const r = await runMailSync(mailOps, (rid, rec) => store.setMailSyncResult(rid, rec), row, plan);
      return { ...r, plan };
    });

  app.get("/api/ontime/config", (req, res) => {
    if (!deps.guard(req, res)) return;
    res.json({
      config: store.getConfig(),
      ntfyTokenPresent: secretPresent("ntfy_token"),
      graphCredsPresent: readGraphCreds() != null,
    });
  });

  app.put("/api/ontime/config", (req, res) => {
    if (!deps.guard(req, res)) return;
    const cfg = store.updateConfig((req.body ?? {}) as Record<string, unknown>);
    void engine.refreshPlan();
    res.json({ config: cfg });
  });

  // Stage 32 — public status feed for the Power Automate uptime flow. No
  // auth (exact path allowlisted in auth.ts) and no personal data.
  const bootAt = Date.now();
  app.get("/api/status.rss", (_req, res) => {
    let dbOk = true;
    try { store.queuedCount(); } catch { dbOk = false; }
    let cfg: ReturnType<typeof store.getConfig> | null = null;
    try { cfg = store.getConfig(); } catch { dbOk = false; }
    const xml = renderStatusRss({
      now: Date.now(), dbOk, engineRunning: engine.status.running, lastPlanAt: engine.status.lastPlanAt,
      emailEnabled: cfg?.emailEnabled ?? false, emailPollMinutes: cfg?.emailPollMinutes ?? 10,
      lastMailPollAt: engine.status.lastMailPollAt, lastMailError: engine.status.lastMailError, bootAt,
    }, cfg?.publicBaseUrl || "https://buoy.thinhalo.com");
    res.set("Cache-Control", "no-store");
    res.type("application/rss+xml").send(xml);
  });

  app.get("/api/ontime/status", (req, res) => {
    if (!deps.guard(req, res)) return;
    const cfg = store.getConfig();
    const now = Date.now();
    const upcoming = store.listAlerts(now - 3_600_000, now + 20 * 3_600_000)
      .filter((a) => a.status === "pending").slice(0, 5)
      .map((a) => ({ id: a.id, kind: a.kind, fireAt: a.fire_at, title: a.title }));
    res.json({
      enabled: cfg.enabled, emailEnabled: cfg.emailEnabled,
      ntfyConfigured: ntfyConfigured(cfg), ntfyTokenPresent: secretPresent("ntfy_token"),
      graphCredsPresent: readGraphCreds() != null,
      engine: engine.status, triageQueued: store.queuedCount(), triageCounts: store.triageCounts(),
      upcoming,
    });
  });

  // Dry run: what WOULD fire today + tomorrow. Never sends anything.
  app.get("/api/ontime/preview", async (req, res) => {
    if (!deps.guard(req, res)) return;
    const days = Math.min(7, Math.max(1, Number(req.query.days ?? 2) || 2));
    const cfg = store.getConfig();
    const today = melbDateKey(Date.now());
    const from = melbToUtcMs(today, "00:00");
    const to = melbToUtcMs(addDaysKey(today, days), "00:00");
    try {
      const evs = await getPlanEvents();
      const cues = planCues(evs, cfg, from, to);
      // Stage 34c — list Elgin House sessions + appointments under each day.
      // Display only: never cued (appointments stay info-only).
      let schedule: ReturnType<typeof elginSchedule> = [];
      try { schedule = elginSchedule(await deps.getEvents(), from, to); } catch { schedule = []; }
      res.json({ from, to, cues, schedule });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.get("/api/ontime/alerts", (req, res) => {
    if (!deps.guard(req, res)) return;
    const now = Date.now();
    const from = Number(req.query.from ?? now - 24 * 3_600_000);
    const to = Number(req.query.to ?? now + 24 * 3_600_000);
    res.json({
      alerts: store.listAlerts(from, to).map(({ ack_token, ...rest }) => rest),
    });
  });

  // Test message. Works even while the master switch is off.
  app.post("/api/ontime/test", async (req, res) => {
    if (!deps.guard(req, res)) return;
    const cfg = store.getConfig();
    if (!ntfyConfigured(cfg)) return res.status(400).json({ error: "ntfy server/topic not set" });
    const r = await sendNtfy(cfg, {
      title: "Buoy On Time test",
      message: "If this reached your phone and watch, On Time can reach you.",
      priority: 4, tags: ["white_check_mark"], click: `${cfg.publicBaseUrl}/#/on-time`,
      actions: [{ action: "view", label: "Running late", url: runningLateSmsUrl(cfg, 10) }],
    });
    res.status(r.ok ? 200 : 502).json(r);
  });

  // Action buttons from ntfy (phone / watch). Token-authorised.
  const ack = (req: Request, res: Response) => {
    const token = String(req.params.token ?? "");
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return res.status(400).type("text/plain").send("Bad token");
    const r = engine.handleAck(token, String(req.query.a ?? "ok"));
    res.status(r.status).type("text/plain").send(r.text);
  };
  app.post("/api/ontime/ack/:token", ack);
  app.get("/api/ontime/ack/:token", ack);

  // Ops alert from VPS jobs (backup failures, stale backups). Sync-secret or
  // user cookie. Sends via the same ntfy topic as On Time; works even while
  // the On Time master switch is off.
  app.post("/api/ontime/ops-alert", express.json({ limit: "4kb" }), async (req, res) => {
    if (!deps.guard(req, res)) return;
    const parsed = parseOpsAlert(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const cfg = store.getConfig();
    if (!ntfyConfigured(cfg)) return res.status(400).json({ error: "ntfy server/topic not set" });
    const r = await sendNtfy(cfg, { ...parsed.msg, click: `${cfg.publicBaseUrl}/#/admin` });
    res.status(r.ok ? 200 : 502).json(r);
  });

  app.post("/api/ontime/run-now", async (req, res) => {
    if (!deps.guard(req, res)) return;
    await engine.tick(true);
    res.json({ ok: true, status: engine.status });
  });

  // ---- email triage ----
  app.get("/api/ontime/triage", (req, res) => {
    if (!deps.guard(req, res)) return;
    const includeClosed = req.query.all === "1";
    const cat = typeof req.query.category === "string" ? req.query.category : "";
    const category = (TRIAGE_CATEGORIES as readonly string[]).includes(cat) ? cat : undefined;
    res.json({ items: store.listTriage({ includeClosed, category }), counts: store.triageCounts(), queued: store.queuedCount() });
  });

  app.patch("/api/ontime/triage/:id", (req, res) => {
    if (!deps.guard(req, res)) return;
    const id = Number(req.params.id);
    const b = (req.body ?? {}) as { status?: string; category?: string; applyToSender?: boolean; unsubscribed?: boolean };
    const before = store.getTriage(id);
    // Stage 36 — "I've unsubscribed": close it; later mail from this sender goes to Spam/Junk.
    if (b.unsubscribed) {
      const done = store.updateTriage(id, { status: "done" });
      if (!done) return res.status(404).json({ error: "not found" });
      let senderRule: unknown = null;
      try { if (done.sender) senderRule = store.setSenderRule(done.sender, "spam", "manual"); } catch { /* never block */ }
      const cfg = store.getConfig();
      const opts = { flags: cfg.flagSyncEnabled, filing: cfg.mailFilingEnabled };
      const plan = planMailSync(done, opts);
      if (!isEmptyPlan(plan)) void syncRow(done.id, opts).catch(() => undefined);
      const { body_for_llm, ...rest } = done;
      return res.json({ ...rest, mailPlan: plan, senderRule });
    }
    const row = store.updateTriage(id, { status: b.status, category: b.category });
    if (!row) return res.status(404).json({ error: "not found" });
    // Stage 35 — learn from re-sorts; optional explicit rule for this sender.
    let senderRule: unknown = undefined;
    try {
      const to = row.category as TriageCategory | null;
      if (b.category && before && to && before.category !== to) senderRule = store.recordCorrection(before, to) ?? null;
      if (b.applyToSender && to && row.sender) senderRule = store.setSenderRule(row.sender, to, "manual");
    } catch { /* learning must never block sorting */ }
    // Stage 29/30 — Outlook flags, labels and filing, each behind its switch.
    const cfg = store.getConfig();
    const opts = { flags: cfg.flagSyncEnabled, filing: cfg.mailFilingEnabled };
    const plan = planMailSync(row, opts);
    if (!isEmptyPlan(plan)) void syncRow(row.id, opts).catch(() => undefined);
    const { body_for_llm, ...rest } = row;
    res.json({ ...rest, mailPlan: plan, senderRule });
  });

  // Stage 36 — how to stop this email: unsubscribe links + plain steps.
  // Read-only Outlook lookup (headers + body); nothing is stored or sent.
  app.get("/api/ontime/triage/:id/unsubscribe", async (req, res) => {
    if (!deps.guard(req, res)) return;
    const row = store.getTriage(Number(req.params.id));
    if (!row) return res.status(404).json({ error: "not found" });
    let headers: Array<{ name: string; value: string }> = [];
    let body = row.snippet ?? "";
    let lookedUp = false;
    let lookupError: string | null = null;
    const creds = row.source === "graph" ? readGraphCreds() : null;
    if (creds) {
      try {
        const m = await getMessageForUnsubscribe(creds, row.external_id);
        headers = m.headers; body = m.body; lookedUp = true;
      } catch (e) {
        lookupError = (e as Error).message.slice(0, 120);
      }
    }
    res.json({ ...buildUnsubPlan({ headers, body, sender: row.sender, category: row.category }), lookedUp, lookupError });
  });

  // Stage 35 — sender rules (manual + learned) for Email Status.
  app.get("/api/ontime/triage-rules", (req, res) => {
    if (!deps.guard(req, res)) return;
    res.json({ rules: store.listSenderRules(), corrections: store.correctionCount() });
  });
  app.delete("/api/ontime/triage-rules", (req, res) => {
    if (!deps.guard(req, res)) return;
    const sender = String(req.query.sender ?? "");
    if (!sender) return res.status(400).json({ error: "sender required" });
    res.json({ removed: store.deleteSenderRule(sender) });
  });

  // Stage 29 — manual one-email test. Works even with the switch off so the
  // write can be checked on a single message before switching it on.
  // Stage 30 — one-email test of labels + filing (and flags), switches ignored.
  app.post("/api/ontime/triage/:id/mail-sync", async (req, res) => {
    if (!deps.guard(req, res)) return;
    const id = Number(req.params.id);
    if (!store.getTriage(id)) return res.status(404).json({ error: "not found" });
    if (!readGraphCreds()) return res.status(409).json({ error: "Graph credentials not installed" });
    const r = await syncRow(id, { flags: true, filing: true });
    const after = store.getTriage(id);
    res.status(r.ok ? 200 : 502).json({
      ...r, flag_state: after?.flag_state ?? null, buoy_label: after?.buoy_label ?? null,
      filed_folder: after?.filed_folder ?? null, flag_error: after?.flag_error ?? null,
    });
  });

  app.post("/api/ontime/triage/:id/flag", async (req, res) => {
    if (!deps.guard(req, res)) return;
    const row = store.getTriage(Number(req.params.id));
    if (!row) return res.status(404).json({ error: "not found" });
    const a = (req.body ?? {}).action;
    if (a !== "flag" && a !== "clear") return res.status(400).json({ error: "action must be flag or clear" });
    if (!readGraphCreds()) return res.status(409).json({ error: "Graph credentials not installed" });
    const r = await applyFlag(flagDeps, row, a);
    const after = store.getTriage(row.id);
    res.status(r.ok ? 200 : 502).json({ ...r, flag_state: after?.flag_state ?? null, flag_error: after?.flag_error ?? null });
  });

  // Stage 34 — link uploaded emails to Outlook (read-only lookup) and drop
  // uploaded duplicates of emails Buoy already read from Outlook.
  const runUploadLinks = async () => {
    const c = readGraphCreds();
    if (!c) return null;
    return linkUploadedEmails({
      rows: () => store.uploadRowsMissingLink(),
      hasGraphRow: (gid) => store.hasTriage("graph", gid),
      setWebLink: (id, w) => store.setTriageWebLink(id, w),
      deleteRow: (id) => store.deleteUploadTriage(id),
      lookup: (mid) => findMessageByInternetId(c, mid),
    });
  };
  app.post("/api/ontime/triage/link-uploads", async (req, res) => {
    if (!deps.guard(req, res)) return;
    try {
      const r = await runUploadLinks();
      if (!r) return res.status(409).json({ error: "graph not configured" });
      res.json(r);
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  // Manual upload (.eml / .msg as base64, or pasted text) — e.g. Safer Care Victoria.
  app.post("/api/ontime/email-upload", async (req, res) => {
    if (!deps.guard(req, res)) return;
    try {
      const b = (req.body ?? {}) as { filename?: string; contentBase64?: string; text?: string };
      const p = await parseUpload(b);
      const r = store.insertTriage({
        source: "upload", externalId: p.externalId, receivedAt: p.receivedAt, sender: p.sender,
        senderName: p.senderName, subject: p.subject, snippet: p.body.slice(0, 400), webLink: null, bodyForLlm: p.body,
      });
      void engine.drainTriage();
      void runUploadLinks().catch(() => undefined);
      res.json({ id: r.id, duplicate: !r.inserted, subject: p.subject, sender: p.sender });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // Stage 25.1 — bulk upload: one zip of .eml/.msg files, sent as raw bytes.
  // Sorting continues in the background until the queue is empty.
  app.post(
    "/api/ontime/email-upload-zip",
    express.raw({ type: () => true, limit: "300mb" }),
    async (req, res) => {
      if (!deps.guard(req, res)) return;
      try {
        const buf = req.body as Buffer;
        if (!Buffer.isBuffer(buf) || buf.length === 0) return res.status(400).json({ error: "empty upload" });
        const z = await parseZip(buf);
        let inserted = 0, duplicates = 0;
        for (const p of z.parsed) {
          const r = store.insertTriage({
            source: "upload", externalId: p.externalId, receivedAt: p.receivedAt, sender: p.sender,
            senderName: p.senderName, subject: p.subject, snippet: p.body.slice(0, 400), webLink: null, bodyForLlm: p.body,
          });
          if (r.inserted) inserted++; else duplicates++;
        }
        void engine.drainTriage();
        void runUploadLinks().catch(() => undefined);
        res.json({
          emails: z.emailEntries, added: inserted, duplicates, skippedOld: z.skippedOld,
          skippedLarge: z.skippedLarge, failed: z.failed, queued: store.queuedCount(),
        });
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    },
  );

  app.post("/api/ontime/email-sync-now", async (req, res) => {
    if (!deps.guard(req, res)) return;
    await engine.pollMail();
    void engine.drainTriage();
    res.json({ fetched: engine.status.lastMailFetched, error: engine.status.lastMailError, queued: store.queuedCount() });
  });

  // Re-read the last N days (default: config emailBackfillDays, 30).
  app.post("/api/ontime/email-backfill", async (req, res) => {
    if (!deps.guard(req, res)) return;
    const raw = (req.body ?? {}) as { days?: unknown };
    const days = raw.days === undefined ? undefined : Number(raw.days);
    if (days !== undefined && (!Number.isFinite(days) || days < 1 || days > 60)) {
      return res.status(400).json({ error: "days must be 1-60" });
    }
    await engine.rebackfill(days);
    void engine.drainTriage();
    res.json({ fetched: engine.status.lastMailFetched, error: engine.status.lastMailError, queued: store.queuedCount() });
  });

  if (deps.startEngine !== false) engine.start();
  return { store, engine };
}
