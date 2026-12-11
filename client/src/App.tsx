import { Switch, Route, Router, useLocation } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/hooks/use-theme";
import { Layout } from "@/components/Layout";
import NotFound from "@/pages/not-found";
// Eagerly imported pages (small, hit on first paint or near-first paint).
import Today from "@/pages/Today";
import Capture from "@/pages/Capture";
import Priorities from "@/pages/Priorities";
import HabitsPage from "@/pages/Habits";
import Evening from "@/pages/Evening";
import Review from "@/pages/Review";
import Morning from "@/pages/Morning";
import CheckIn from "@/pages/CheckIn";
import EmailStatus from "@/pages/EmailStatus";
import Projects from "@/pages/Projects";
import ProjectDetail from "@/pages/ProjectDetail";
import PmtDashboard from "@/pages/PmtDashboard";
import Issues from "@/pages/Issues";
import Login from "@/pages/Login";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/queryClient";

// Lazily imported pages — the heavy ones. Each becomes its own JS chunk so
// initial paint doesn't have to download Coach + CalendarPlanner + the
// Settings/Usage panels embedded in Admin. Loaded on first navigation.
const Coach = lazy(() => import("@/pages/Coach"));
const Calm = lazy(() => import("@/pages/Calm"));
const CalendarPlanner = lazy(() => import("@/pages/CalendarPlanner"));
const Templates = lazy(() => import("@/pages/Templates"));
const Admin = lazy(() => import("@/pages/Admin"));
const SettingsPage = lazy(() => import("@/pages/Settings"));
const Usage = lazy(() => import("@/pages/Usage"));
// Stage 16: Find a time page (natural-language scheduling search).
const FindTime = lazy(() => import("@/pages/FindTime"));
// Stage 17: Calendar settings pages.
const CalendarSettings = lazy(() => import("@/pages/CalendarSettings"));
const CalendarBlocks = lazy(() => import("@/pages/CalendarBlocks"));
// Stage 24 — Relationships hub + Relationship Transition surface.
const RelationshipsHub = lazy(() => import("@/pages/RelationshipsHub"));
const RelationshipTransition = lazy(() => import("@/pages/RelationshipTransition"));
const OnTime = lazy(() => import("@/pages/OnTime"));
const Updates = lazy(() => import("@/pages/Updates"));
const ThreadLog = lazy(() => import("@/pages/ThreadLog"));

// Tiny fallback shown for the few hundred ms each lazy chunk takes to fetch.
// Intentionally minimal — a centred spinner string is less jarring than a
// full skeleton on a route the user just clicked.
function LazyFallback() {
  return (
    <div className="p-8 text-sm text-muted-foreground italic">Loading…</div>
  );
}

// Wraps the hash-location hook to strip any `?query` segment from the path
// before wouter matches routes. This lets us deep-link to /admin?tab=settings
// (used by the SettingsRedirect / UsageRedirect components below) while still
// matching the plain `/admin` route. The setter is unchanged, so navigations
// can still pass a query and Admin.tsx will read it from window.location.hash.
function useHashLocationStripQuery(): [string, (to: string, opts?: any) => void] {
  const [hashPath, navigate] = useHashLocation();
  const qIdx = hashPath.indexOf("?");
  const pathOnly = qIdx >= 0 ? hashPath.slice(0, qIdx) : hashPath;
  return [pathOnly, navigate as (to: string, opts?: any) => void];
}

// Lightweight redirect components for the legacy /settings and /usage paths.
// They land on /admin with the right tab pre-selected via ?tab=.
function SettingsRedirect() {
  const [, navigate] = useLocation();
  useEffect(() => {
    navigate("/admin?tab=settings", { replace: true });
  }, [navigate]);
  return null;
}
function UsageRedirect() {
  const [, navigate] = useLocation();
  useEffect(() => {
    navigate("/admin?tab=usage", { replace: true });
  }, [navigate]);
  return null;
}

// Stage 9a (2026-05-10): the page formerly known as /reflect now lives
// at /evening. Old bookmarks and inbound links continue to work via
// this client-side redirect.
function ReflectRedirect() {
  const [, navigate] = useLocation();
  useEffect(() => {
    navigate("/evening", { replace: true });
  }, [navigate]);
  return null;
}

// Stage 17c (2026-05-14): the page formerly known as /priorities now
// lives at /tasks (relabelled "Tasks/Priorities"). Old bookmarks +
// inbound links continue to work via this client-side redirect.
function PrioritiesRedirect() {
  const [, navigate] = useLocation();
  useEffect(() => {
    navigate("/tasks", { replace: true });
  }, [navigate]);
  return null;
}

function AppRouter() {
  return (
    <Suspense fallback={<LazyFallback />}>
    <Switch>
      <Route path="/" component={Today} />
      <Route path="/morning" component={Morning} />
      <Route path="/capture" component={Capture} />
      <Route path="/email-status" component={EmailStatus} />
      <Route path="/projects/:id" component={ProjectDetail} />
      <Route path="/projects" component={Projects} />
      <Route path="/pmt" component={PmtDashboard} />
      <Route path="/tasks" component={Priorities} />
      {/* Stage 17c legacy redirect: /priorities → /tasks. */}
      <Route path="/priorities" component={PrioritiesRedirect} />
      <Route path="/habits" component={HabitsPage} />
      <Route path="/evening" component={Evening} />
      {/* Legacy redirect: /reflect → /evening (Stage 9a). */}
      <Route path="/reflect" component={ReflectRedirect} />
      <Route path="/checkin" component={CheckIn} />
      <Route path="/coach" component={Coach} />
      <Route path="/calm" component={Calm} />
      <Route path="/review" component={Review} />
      <Route path="/issues" component={Issues} />
      {/* Stage 24 — Relationships hub + Relationship Transition surface. */}
      <Route path="/relationships/transition" component={RelationshipTransition} />
      <Route path="/relationships" component={RelationshipsHub} />
      <Route path="/calendar-planner" component={CalendarPlanner} />
      <Route path="/on-time" component={OnTime} />
      <Route path="/updates" component={Updates} />
      <Route path="/thread-log" component={ThreadLog} />
      {/* Legacy redirects — keep deep links + bookmarks working */}
      <Route path="/calendar" component={CalendarPlanner} />
      <Route path="/planner" component={CalendarPlanner} />
      <Route path="/templates" component={Templates} />
      {/* Stage 16: natural-language scheduling search. */}
      <Route path="/find-time">{() => <FindTime />}</Route>
      {/* Stage 17: Calendar settings. */}
      <Route path="/settings/calendars/blocks">{() => <CalendarBlocks />}</Route>
      <Route path="/settings/calendars">{() => <CalendarSettings />}</Route>
      {/* Settings and Usage are now tabs inside /admin. Preserve old links. */}
      <Route path="/settings" component={SettingsRedirect} />
      <Route path="/usage" component={UsageRedirect} />
      <Route path="/admin" component={Admin} />
      <Route component={NotFound} />
    </Switch>
    </Suspense>
  );
}

// Stage 18 — if the user has chosen a non-root default landing page in
// Settings, redirect once when they land on `/`. Deep links to other routes
// (e.g. /calm shared from another window) are not overridden. Uses
// `replace: true` so the back button doesn't bounce them to `/`.
function DefaultLandingRedirect() {
  const [location, navigate] = useLocation();
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) return;
    if (location !== "/") return;
    (async () => {
      try {
        const res = await apiRequest("GET", "/api/settings");
        const json = (await res.json()) as { defaultLandingRoute?: string };
        const target = json?.defaultLandingRoute;
        // Re-check the location at fire time. The user may have navigated
        // away in the few ms the settings fetch took (lazy routes hydrating,
        // morning guard, etc.) and we don't want to clobber that.
        if (fired.current) return;
        if (!target || target === "/") return;
        fired.current = true;
        navigate(target, { replace: true });
      } catch {
        // ignore — falling back to Today on /
      }
    })();
  }, [location, navigate]);

  return null;
}

// Auto-redirect to /morning before 09:00 Australia/Melbourne if morning isn't done.
function MorningGuard() {
  const [location, navigate] = useLocation();
  const checked = useRef(false);

  useEffect(() => {
    if (checked.current) return;
    if (location === "/morning" || location === "/admin" || location === "/settings") return;

    // Use Intl to read Melbourne hour cheaply.
    const melbHour = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Australia/Melbourne",
        hour: "2-digit",
        hour12: false,
      })
        .formatToParts(new Date())
        .find((p) => p.type === "hour")?.value ?? "0",
    );
    if (melbHour >= 9) return;

    checked.current = true;
    (async () => {
      try {
        const res = await apiRequest("GET", "/api/morning/today");
        const json = (await res.json()) as { completedAt?: number | null };
        if (!json.completedAt) {
          navigate("/morning");
        }
      } catch {
        // ignore
      }
    })();
  }, [location, navigate]);

  return null;
}

type AuthStatus = { hasPassphrase: boolean; authenticated: boolean };

function AuthGate() {
  const [status, setStatus] = useState<AuthStatus | "loading">("loading");

  useEffect(() => {
    refresh();
  }, []);

  async function refresh() {
    try {
      const res = await apiRequest("GET", "/api/auth/status");
      const json = (await res.json()) as AuthStatus;
      setStatus(json);
    } catch {
      setStatus({ hasPassphrase: false, authenticated: false });
    }
  }

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-muted-foreground text-sm">Loading…</div>
      </div>
    );
  }

  if (!status.authenticated) {
    return (
      <Login
        onAuthenticated={() => {
          // Optimistically mark authenticated. The token has already been
          // stored in localStorage by Login.tsx; subsequent requests will
          // carry the Authorization header. Skipping a re-fetch here avoids
          // a race where the immediate /api/auth/status fires before the
          // new token reaches buildHeaders().
          setStatus({ hasPassphrase: true, authenticated: true });
        }}
      />
    );
  }

  return (
    <Router hook={useHashLocationStripQuery}>
      <DefaultLandingRedirect />
      <MorningGuard />
      <Layout>
        <AppRouter />
      </Layout>
    </Router>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <Toaster />
          <AuthGate />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
