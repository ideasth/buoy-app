// filepath: client/src/pages/ThreadLog.tsx
// Stage 41 — read-only log of Oliver's Perplexity threads, newest first.
// Written daily by a Perplexity Automation via PUT /api/thread-log.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";

type Thread = {
  id: string;
  title: string;
  last_active: string;
  url: string;
  project: string | null;
  project_url: string | null;
  summary: string;
  latest_prompt: string;
  next_action: string;
};
type ThreadLogResponse = { generated_at: string | null; coverage_start: string | null; threads: Thread[] };

const TZ = "Australia/Melbourne";
const dayKey = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const dayLabel = (iso: string) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
const timeLabel = (iso: string) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
const stampLabel = (iso: string) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));

export const isOpen = (t: Pick<Thread, "next_action">) => !/^none\b/i.test(t.next_action.trim());

export default function ThreadLog() {
  const [view, setView] = useState<"open" | "all">("open");
  const [project, setProject] = useState("");
  const [q, setQ] = useState("");

  const res = useQuery<ThreadLogResponse>({
    queryKey: ["/api/thread-log"],
    queryFn: async () => (await apiRequest("GET", "/api/thread-log")).json(),
  });
  const threads = res.data?.threads ?? [];
  const openCount = threads.filter(isOpen).length;

  const projects = useMemo(
    () => Array.from(new Set(threads.map((t) => t.project).filter((p): p is string => Boolean(p)))).sort(),
    [threads],
  );

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return threads.filter((t) => {
      if (view === "open" && !isOpen(t)) return false;
      if (project === "__none" && t.project) return false;
      if (project && project !== "__none" && t.project !== project) return false;
      if (needle) {
        const hay = `${t.title} ${t.summary} ${t.latest_prompt} ${t.next_action} ${t.project ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [threads, view, project, q]);

  const groups = useMemo(() => {
    const out: Array<{ key: string; label: string; items: Thread[] }> = [];
    for (const t of shown) {
      const k = dayKey(t.last_active);
      let g = out[out.length - 1];
      if (!g || g.key !== k) { g = { key: k, label: dayLabel(t.last_active), items: [] }; out.push(g); }
      g.items.push(t);
    }
    return out;
  }, [shown]);

  return (
    <div className="px-5 md:px-8 py-8 md:py-10 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Thread log</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Your Perplexity threads, newest first, with the next action for each. Read-only - refreshed daily at 05:00.
        </p>
        {res.data?.generated_at && (
          <p className="text-xs text-muted-foreground mt-1" data-testid="thread-log-stamp">
            Last refreshed {stampLabel(res.data.generated_at)} · {threads.length} threads · {openCount} with a next action
          </p>
        )}
      </header>

      <div className="flex flex-wrap items-center gap-2" data-testid="thread-log-filters">
        <div className="inline-flex rounded-md border">
          <Button size="sm" variant={view === "open" ? "default" : "ghost"} onClick={() => setView("open")} data-testid="thread-log-view-open">
            Next actions ({openCount})
          </Button>
          <Button size="sm" variant={view === "all" ? "default" : "ghost"} onClick={() => setView("all")} data-testid="thread-log-view-all">
            All ({threads.length})
          </Button>
        </div>
        <select
          className="h-9 rounded-md border bg-background px-2 text-sm max-w-[16rem]"
          value={project}
          onChange={(e) => setProject(e.target.value)}
          aria-label="Project"
          data-testid="thread-log-project"
        >
          <option value="">All projects</option>
          <option value="__none">No project</option>
          {projects.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <input
          type="search"
          className="h-9 rounded-md border bg-background px-3 text-sm w-full sm:w-64"
          placeholder="Search threads"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search threads"
          data-testid="thread-log-search"
        />
      </div>

      {res.isLoading && <div className="text-sm text-muted-foreground">Loading…</div>}
      {res.isError && <div className="text-sm text-destructive">Could not load the thread log.</div>}
      {!res.isLoading && !res.isError && threads.length === 0 && (
        <div className="text-sm text-muted-foreground" data-testid="thread-log-empty">
          No thread log yet. It appears after the first daily refresh.
        </div>
      )}
      {!res.isLoading && threads.length > 0 && shown.length === 0 && (
        <div className="text-sm text-muted-foreground">No threads match these filters.</div>
      )}

      <div className="space-y-6">
        {groups.map((g) => (
          <section key={g.key}>
            <h2 className="text-sm font-semibold text-muted-foreground mb-2">{g.label}</h2>
            <ul className="divide-y rounded-md border">
              {g.items.map((t) => (
                <li key={t.id} className="px-4 py-3 space-y-1" data-testid={`thread-${t.id}`}>
                  <div className="flex items-baseline gap-3">
                    <span className="text-xs tabular-nums text-muted-foreground w-12 shrink-0">{timeLabel(t.last_active)}</span>
                    <div className="min-w-0 flex-1">
                      <a href={t.url} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline break-words">
                        {t.title}
                      </a>
                      {t.project && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          {t.project_url ? (
                            <a href={t.project_url} target="_blank" rel="noopener noreferrer" className="hover:underline">{t.project}</a>
                          ) : t.project}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="pl-[3.75rem] space-y-1 text-sm">
                    {t.summary && <div className="break-words">{t.summary}</div>}
                    {t.latest_prompt && (
                      <div className="text-muted-foreground break-words">
                        <span className="font-medium">Latest prompt:</span> {t.latest_prompt}
                      </div>
                    )}
                    <div className={isOpen(t) ? "break-words" : "text-muted-foreground break-words"}>
                      <span className="font-medium">Next action:</span> {t.next_action}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
