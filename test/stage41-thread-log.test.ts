// filepath: test/stage41-thread-log.test.ts
// Stage 41 — read-only Thread log page.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseThreadLog, isOpenAction, MAX_THREADS } from "../server/thread-log";
import { ALLOWED_LANDING_ROUTES } from "../server/app-settings";

const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

const row = (over: Record<string, unknown> = {}) => ({
  id: "abc",
  title: "Thread",
  last_active: "2026-12-10T09:00:00+11:00",
  url: "https://www.perplexity.ai/computer/tasks/abc",
  project: "Life Management",
  project_url: "https://www.perplexity.ai/projects/life-management-x",
  summary: "  A   summary ",
  latest_prompt: "Do it",
  next_action: "Call Tuesday",
  ...over,
});

describe("parseThreadLog", () => {
  it("accepts a valid body, collapses whitespace and sorts newest first", () => {
    const r = parseThreadLog({
      generated_at: "2026-12-12T05:00:00+11:00",
      coverage_start: "2026-11-01",
      threads: [row({ id: "old", last_active: "2026-11-02T10:00:00+11:00" }), row({ id: "new" })],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.log.threads.map((t) => t.id)).toEqual(["new", "old"]);
    expect(r.log.threads[0].summary).toBe("A summary");
  });

  it("rejects non-Perplexity thread URLs and drops non-Perplexity project URLs", () => {
    expect(parseThreadLog({ generated_at: "2026-12-12", threads: [row({ url: "https://evil.example/x" })] }).ok).toBe(false);
    const r = parseThreadLog({ generated_at: "2026-12-12", threads: [row({ project_url: "javascript:alert(1)" })] });
    expect(r.ok && r.log.threads[0].project_url).toBe(null);
  });

  it("expands relative URLs, de-duplicates ids and defaults next action", () => {
    const r = parseThreadLog({
      generated_at: "2026-12-12",
      threads: [row({ url: "/search/q1", next_action: "" }), row({ title: "dupe" })],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.log.threads).toHaveLength(1);
    expect(r.log.threads[0].url).toBe("https://www.perplexity.ai/search/q1");
    expect(r.log.threads[0].next_action).toBe("None");
  });

  it("rejects bad shapes", () => {
    expect(parseThreadLog(null).ok).toBe(false);
    expect(parseThreadLog({ generated_at: "nope", threads: [] }).ok).toBe(false);
    expect(parseThreadLog({ generated_at: "2026-12-12", threads: "x" }).ok).toBe(false);
    expect(parseThreadLog({ generated_at: "2026-12-12", threads: [row({ last_active: "x" })] }).ok).toBe(false);
    expect(parseThreadLog({ generated_at: "2026-12-12", threads: new Array(MAX_THREADS + 1).fill(row()) }).ok).toBe(false);
  });
});

describe("isOpenAction", () => {
  it("treats None (and None - reason) as closed", () => {
    expect(isOpenAction("None")).toBe(false);
    expect(isOpenAction("none — complete")).toBe(false);
    expect(isOpenAction("Send the reply")).toBe(true);
  });
});

describe("Thread log wiring", () => {
  it("is in NAV, routed in App, an allowed landing route, and registered server-side", () => {
    expect(read("client/src/components/Layout.tsx")).toContain('{ href: "/thread-log", label: "Thread log" }');
    expect(read("client/src/App.tsx")).toMatch(/<Route path="\/thread-log" component=\{ThreadLog\} \/>/);
    expect((ALLOWED_LANDING_ROUTES as readonly string[]).includes("/thread-log")).toBe(true);
    expect(read("server/routes.ts")).toContain("registerThreadLogRoutes(app");
    expect(read("server/index.ts")).toContain('req.path === "/api/thread-log"');
  });

  it("the page has no write calls", () => {
    expect(read("client/src/pages/ThreadLog.tsx")).not.toMatch(/apiRequest\("(PUT|POST|PATCH|DELETE)"/);
  });
});
