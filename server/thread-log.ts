// filepath: server/thread-log.ts
// Stage 41 — read-only Thread log page.
//
// A daily Perplexity Automation builds a log of Oliver's Perplexity threads
// (date last active, project, summary, latest prompt, next action, link) and
// PUTs the full snapshot here with the sync secret. Buoy stores the latest
// snapshot in app_settings (one KV row) and the SPA renders it at /thread-log.
// Buoy never edits the log; the page is read-only.

import type { Express, Request, Response } from "express";
import { getSetting, setSetting } from "./app-settings";

export const THREAD_LOG_KEY = "thread_log_json";
export const MAX_THREADS = 3000;

export type ThreadLogEntry = {
  id: string;
  title: string;
  last_active: string; // ISO-8601 with offset
  url: string; // https://www.perplexity.ai/...
  project: string | null;
  project_url: string | null;
  summary: string;
  latest_prompt: string;
  next_action: string;
};

export type ThreadLog = {
  generated_at: string;
  coverage_start: string | null;
  threads: ThreadLogEntry[];
};

const PPLX_PREFIX = "https://www.perplexity.ai/";

function str(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const s = v.replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

function pplxUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s.startsWith("/")) return PPLX_PREFIX + s.slice(1);
  return s.startsWith(PPLX_PREFIX) ? s : null;
}

function isIsoDate(v: unknown): v is string {
  return typeof v === "string" && !Number.isNaN(Date.parse(v));
}

export function parseThreadLog(body: unknown):
  | { ok: true; log: ThreadLog }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "body must be an object" };
  const b = body as Record<string, unknown>;
  if (!isIsoDate(b.generated_at)) return { ok: false, error: "generated_at must be an ISO date" };
  if (!Array.isArray(b.threads)) return { ok: false, error: "threads must be an array" };
  if (b.threads.length > MAX_THREADS) return { ok: false, error: `at most ${MAX_THREADS} threads` };
  const threads: ThreadLogEntry[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of b.threads.entries()) {
    if (!raw || typeof raw !== "object") return { ok: false, error: `threads[${i}] must be an object` };
    const t = raw as Record<string, unknown>;
    const id = str(t.id, 80);
    const url = pplxUrl(t.url);
    if (!id) return { ok: false, error: `threads[${i}].id required` };
    if (!url) return { ok: false, error: `threads[${i}].url must be a perplexity.ai link` };
    if (!isIsoDate(t.last_active)) return { ok: false, error: `threads[${i}].last_active must be an ISO date` };
    if (seen.has(id)) continue;
    seen.add(id);
    const project = str(t.project, 120) || null;
    threads.push({
      id,
      title: str(t.title, 200) || "(untitled)",
      last_active: t.last_active,
      url,
      project,
      project_url: project ? pplxUrl(t.project_url) : null,
      summary: str(t.summary, 400),
      latest_prompt: str(t.latest_prompt, 300),
      next_action: str(t.next_action, 300) || "None",
    });
  }
  threads.sort((a, b2) => Date.parse(b2.last_active) - Date.parse(a.last_active));
  return {
    ok: true,
    log: {
      generated_at: b.generated_at,
      coverage_start: isIsoDate(b.coverage_start) ? b.coverage_start : null,
      threads,
    },
  };
}

export function isOpenAction(nextAction: string): boolean {
  return !/^none\b/i.test(nextAction.trim());
}

export function readThreadLog(): ThreadLog | null {
  const raw = getSetting(THREAD_LOG_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ThreadLog;
  } catch {
    return null;
  }
}

export type ThreadLogDeps = {
  // True only when the request carries a valid sync secret (machine writer).
  isSyncRequest: (req: Request) => boolean;
};

export function registerThreadLogRoutes(app: Express, deps: ThreadLogDeps): void {
  // Read: session or sync secret (enforced by the global requireAuth).
  app.get("/api/thread-log", (_req: Request, res: Response) => {
    const log = readThreadLog();
    res.json(log ?? { generated_at: null, coverage_start: null, threads: [] });
  });

  // Write: sync secret only. The UI is read-only. Body parsed in index.ts (4 MB limit).
  app.put("/api/thread-log", (req: Request, res: Response) => {
    if (!deps.isSyncRequest(req)) return res.status(403).json({ error: "sync secret required" });
    const parsed = parseThreadLog(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    setSetting(THREAD_LOG_KEY, JSON.stringify(parsed.log));
    const open = parsed.log.threads.filter((t) => isOpenAction(t.next_action)).length;
    res.json({ ok: true, threads: parsed.log.threads.length, open, generated_at: parsed.log.generated_at });
  });
}
