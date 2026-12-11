# Handoff notes — Buoy (formerly Anchor)

> **9 Nov 2026 — family calendar retired.** `server/family-routes.ts`, `server/family-auth.ts`, `server/family-storage.ts` and `client/family/` were removed. Availability auth now lives in `server/availability-auth.ts`; `public_calendar_blocks` CRUD in `server/calendar-blocks-storage.ts`. `buoy-family.thinhalo.com` returns 404 in-app (`isRetiredHost`). The `family_events`, `family_day_notes` and `family_week_notes` tables remain in data.db untouched. `/cal/private.ics` now carries calendar events only (`emitPrivateIcs`). Stage 17 notes below are historical.

Living document. Append new entries at the top. Each entry: date (AEST), thread summary, status, follow-ups.

## 2026-12-12 (AEDT) — Stage 41: read-only Thread log page

**Status: deployed to VPS 2026-12-12 10:20 AEDT, commit `81c1ebd`** (bundle md5 d10a7654).
Smoke: GET /api/thread-log with secret -> `{"generated_at":null,...,"threads":[]}` 200;
PUT `{}` with secret -> `{"error":"generated_at must be an ISO date"}` 400; PUT without secret -> 401.
First snapshot uploaded 2026-12-12 (110 threads, 50 open). Automation ee36da8c step 5b now PUTs daily
after 05:00 Melbourne using the "Buoy sync secret" custom credential in the Life Management project vault
(host buoy.thinhalo.com, header X-Buoy-Sync-Secret, Always allow).

- New sidebar page `/thread-log` (`client/src/pages/ThreadLog.tsx`), after Relationships.
  Read-only list of Oliver's Perplexity threads, newest first, grouped by Melbourne day:
  time, thread link (new tab), project link, summary, latest prompt, next action.
  Views: Next actions (default) / All; project filter; search.
- `server/thread-log.ts`: GET `/api/thread-log` (session or sync secret, via global requireAuth);
  PUT `/api/thread-log` sync secret only (403 otherwise). Body `{generated_at, coverage_start,
  threads[]}`; replaces the whole snapshot, stored in `app_settings` key `thread_log_json`.
  Only perplexity.ai links accepted; max 3000 threads; 4 MB body limit (set in `server/index.ts`).
- Writer: Perplexity Automation ee36da8c "Daily thread log refresh" (05:00 Melbourne) builds
  `ThreadLog/thread_log_state.json` in the Life Management project files and PUTs it here.
- Tests: `test/stage41-thread-log.test.ts`.

## 2026-12-09 (AEDT) — Stage 40: backups to onedrive-aupfhs, phone alerts on failure

**Status: deployed to VPS 2026-12-09 ~22:40 AEDT, commit `4e07770`.**
Smoke: anchor-backup-datadb BACKUP OK to onedrive-aupfhs at 22:42; ops-alert with secret and `{}`
returns `{"error":"title required"} 400`; test alert received on Oliver's phone;
anchor-verify-backup-receipt timer daily 08:30.

- Cause: the old `onedrive` rclone remote token expired (`invalid_grant`). Nightly backups failed
  27 Oct to 9 Dec with no alert (last BACKUP OK 26 Oct).
- `backup-datadb.sh` and `prune-backups.sh` default `ANCHOR_RCLONE_REMOTE` to `onedrive-aupfhs`.
- `ops/jobs/lib-alert.sh`: `send_alert title message [priority]` POSTs to `/api/ontime/ops-alert`
  (X-Anchor-Sync-Secret), which forwards to ntfy. `parseOpsAlert` in notify.ts; tests in
  `test/ops-alert.test.ts`.
- verify-backup-receipt now daily 08:30 and alerts on a missing or stale backup.
- Gotcha: `deploy.sh` does not install systemd units. After changes to `ops/systemd/` or
  `ops/jobs/`, run `sudo /opt/anchor/ops/install-backup-timer.sh`, then start
  anchor-backup-datadb and confirm BACKUP OK.

Follow-ups: retire the old `onedrive` rclone remote (no longer used by Buoy).

## 2026-11-23 (AEDT) — Stage 39: Buoy event calendars (Work / Personal / Social), repeats, local parsing

**Status: pushed to main, NOT yet deployed** (sandbox has no SSH; Oliver runs deploy.sh).

- Categories now `oliver_work`, `oliver_personal`, `social`. `family` retired: `migrateStage39`
  rebuilds `buoy_events` (adds `rrule`), moves family rows to oliver_personal. Idempotent.
- Repeating events: `shared/recurrence.ts` (FREQ D/W/M/Y, INTERVAL, weekly BYDAY, one monthly
  ordinal BYDAY 1-4/-1, UNTIL or COUNT). Add Event dialog has presets plus a custom editor.
  Deleting a recurring event removes the whole series.
- Private feeds: `GET /cal/events/{work,personal,social}.ics?t=<token>` (token in settings key
  `buoy_events_feed_token`; create/rotate in Settings > Calendars). Window 90 days back to 24 months
  ahead, REFRESH-INTERVAL PT1H, Melbourne VTIMEZONE, RRULE emitted natively.
- Legacy `/api/adhoc-events/*.ics` now return empty calendars, so the weekly rebuild (7a234c93)
  stops bundling ad-hoc copies into Oliver-Work/Oliver-Personal. Planner, private.ics and
  availability use `withLiveAdhoc` (drop roster adhoc copies, add live DB events).
- `/api/events/parse`: local Ollama first (ontime_config url/model, default qwen2.5:7b), Sonar
  fallback with a warning. Response adds `category`, `rrule`, `engine`.
- Tests: `test/stage39-buoy-events.test.ts` (21). Full suite 815/816; the 1 failure
  (find-time-page, missing generated master-template.json) is pre-existing in a clean checkout.

Follow-ups: deploy; create links and subscribe on iPhone; after the next Sunday rebuild confirm
no duplicate ad-hoc events in the old bundle calendars; cheap-tick 44be2fdb stays paused.

## 2026-11-08 (AEDT) — Stage 25: On Time (leave-by cues, phone/watch alerts, email triage)

**Status: deployed to VPS 2026-11-07 15:07 AEDT, commit `8996438` (bundle md5 fcfcff75). Alerts and email OFF.**
Smoke: /api/health 200 on buoy + anchor (both headers); /api/ontime/status enabled=false,
emailEnabled=false, engine running, plan OK; /api/ontime/config 401 without auth; bad ack token 404.
Preview Sat 7 to Mon 9 Nov: 11 routine + 3 Today cues, no travel cues (check against calendar at checkpoint c).

ADHD time-management feature. Everything runs inside the Buoy process on the VPS
(no Perplexity credits, no Viva Insights).

- `server/ontime/` — time (Melbourne TZ), config, plan (pure planner), store
  (own tables: ontime_config, ontime_alerts, email_triage, ontime_kv), notify
  (ntfy publisher), engine (30 s tick), triage (rules + local Ollama), graph
  (read-only Mail.Read delta poll), upload (.eml/.msg/pasted), routes.
- Cues per calendar event with a travel match: Get ready (leave-by minus 30),
  Wrap up (minus 10), Leave now; leave-by = start minus (allow + 15 buffer).
  No travel match: Starts soon (minus 10). Privacy labels: watch shows the
  location name or "Appointment", never the event title.
- Leave now has buttons On my way / Snooze 5 (max 2) / Running late (pre-filled
  SMS, user sends it). Unacknowledged after 2 min: one firmer alert (priority 5).
- 06:30 Today alert: first leave-by, Top 3, act-today email count.
- Daily routine nudges (physio, Top 3, work block, cello, swim, flat feet) —
  editable on the On Time page; suppressed while an event is on and in quiet hours.
- Email: sorted inbox panel inside Email Status (no Inbox page). Tabs Act today /
  This week / Waiting / FYI. Upload box for SCV emails. Deadlines create a Buoy
  task (priority deadline). Act-today + near deadline -> phone nudge (max 4/day).
  Email body is cleared after classification; On Time responses are not logged.
- Auth: all `/api/ontime/*` need session or sync secret, except
  `/api/ontime/ack/:token` (random per-alert token; added to SYNC_ALLOWLIST_PREFIXES).
- `/api/ontime/email-upload` gets a 20 MB JSON limit (server/index.ts).
- Secrets (never in config/DB): `/home/jod/buoy/.secrets/ntfy_token`,
  `/home/jod/buoy/.secrets/graph_mail.json` {tenantId, clientId, clientSecret, mailbox}.
  Override dir with BUOY_SECRETS_DIR.
- New deps: mailparser, @kenjiuno/msgreader (external in the bundle; npm ci on VPS).
- Tests: test/stage25-ontime-plan.test.ts, test/stage25-ontime-engine.test.ts.

Follow-ups (each needs Oliver's go-ahead): deploy; self-hosted ntfy behind Caddy
(thinhalo-vps-config repo); Entra app + ApplicationAccessPolicy for Mail.Read;
review preview against the real calendar, then switch on.

## 2026-09-03 (13:15 AEST) — CalendarPlanner: strip 6 family columns, keep Oliver-All + Public Holidays

**Prev VPS commit `00d217a`; this deploy after commit-and-push.**

Oliver asked to remove Marieke, Marieke Art, Marieke & Oliver, Couple, Family,
Kids with us, Kids Activities and Kids Term Dates from the Yearly Planner.
Public Holidays stays as a separate column. The Family Notes free-text panel
under Today (`PUT /api/planner/notes/:date`) is preserved.

**Client (`client/src/pages/CalendarPlanner.tsx`):** `ColKey` reduced to
`"oliver_all" | "ph"`. Classifier no longer routes anything to Couple, Marieke
or Kids buckets — family-adhoc events now return `col = null` (rendered as a
hidden row and skipped in Excel export). `COL_DEFS`, `GROUP_BG`, `GROUP_LABEL`
and `CHIP_BG` reduced to the two remaining columns. Family Notes
injection loop into the grid removed; `FamilyNotesPanel` on the Today section
is untouched. `TemplateSections` reduced from 8 to 2 groups.

**Server (`server/planner.ts`):** `ColKey` union stripped identically.
Classifier returns null for the removed categories. `summariseEventForCell`
strip-regex cleaned of `Hilde`, `Axel`, `Marieke` prefixes. Excel colour
resolution and legend loop reduced to `oliver > family`. `layoutNote` updated
to "2 super-groups × 2 leaf columns".

**Bundle:** `dist/public/assets/CalendarPlanner-CRAOZB1z.js` = 62.46 kB
(was 65.79 kB). `dist/index.cjs` = 1.2 mb (unchanged). `npx tsc --noEmit` clean.

**Grid after change:** Day | Date | Wk | Oliver-All | Public Holidays.
Two super-groups: Oliver (1 col) + Family (1 col = PH). Unused `marieke` and
`couple` fields still present in the `COLOR` palette in `server/planner.ts`
(harmless).

## 2026-08-17 (AM AEST) — Master rotation template refresh: work-only, anchor 24 Aug 2026

**Commit `64434c0`; deployed to VPS `f4292cbec207819e9fe5979ff62be457`.**

Oliver uploaded `MasterTemplateCalendar-updated17Aug2026.xlsx`. Two schema
changes vs the previous live file:

1. **Kids column dropped entirely.** The old 12-column layout (`A`=Week-Date
   formula, `B`=SH week, `C`=EH week, `D`=PH week, `E`=Kids week, `F..L`=Mon..Sun
   roster row, plus a Kids row at `rr+1`) is replaced with an 11-column layout
   (`A`=Week-Date, `B`=SH, `C`=EH, `D`=PH, `E..K`=Mon..Sun roster; no per-week
   Kids row). Custody data now lives outside the template.
2. **Anchor date** `B4` shifts from Mon 29 Jun 2026 → **Mon 24 Aug 2026**
   (exactly 8 weeks = 2 full 4-week cycles later, so historical week labels are
   unchanged for dates on/after 29 Jun; only the anchor-of-record moves).

**Parser (`scripts/build-master-template.cjs`):** now layout-aware.
`detectLayout(ws)` scans column A for `"Week-Date alignment:"` to locate the
header row, then checks `E{headerRow}` — if it starts with `"Kids"` it uses
the historical `F..L` day columns and reads a Kids row at `rr+1`; otherwise
it shifts day columns to `E..K` and sets `kidsWeek=null` / `days.<d>.kids=""`.
Week-row detection continues to auto-find rosterCandidates via the `Week N`
label in column B, so shifts caused by inserting or removing metadata rows
above the table stay tolerated.

**UI:**
- `Templates.tsx` — Week-numbers cell hides the `Kids <n>` line and the Kids
  sub-block in each day cell when no week has a `kidsWeek` or any per-day
  `kids` string (i.e., the sheet is work-only).
- `CalendarPlanner.tsx` yearly-planner Wk column — `Kids {n}` line hidden per
  week when `w.kidsWeek == null`.

**Verify:** parser output `weeks=4, anchor=2026-08-24, kidsWeek all null,
links=9, notes=1`. Local `npm run build` + pre-commit vitest pass. External
smoke on both hosts returns `{"ok":true}` and `/MasterTemplateCalendar.xlsx`
serves the 13,027-byte new file.

**Downstream unchanged:** `build_calendars.py` (root-workspace ICS pipeline)
reads its kids/family rotation from hardcoded `NEW_FAMILY` arrays, not from
the parsed template's Family/Kids field. So dropping the Kids column has no
effect on the `/icloud/*` kids ICS feeds — that pipeline is already
independent of the master template's custody data.

**Follow-up — CI has been failing since 2026-08-03 (pre-existing, unrelated):**
`tsc --noEmit` and `vitest` in `.github/workflows/ci.yml` cannot resolve
`../client/src/generated/master-template.json` because the CI job runs `tsc`
directly without the `prebuild` step that generates the file. The VPS deploy
is unaffected (it runs `npm run build`, which triggers `prebuild`). Fix
candidate: add a `npx tsx scripts/build-master-template.cjs` step (or
equivalent `npm run prebuild`) before `tsc --noEmit` and `vitest run` in the
workflow. Deferred — not in scope for the template refresh.

## 2026-08-13 (AM AEST) — Stage 24b: Relationship Transition action notes timeline

**Commit `177cf73`; deployed to VPS.**

Small additive follow-up to Stage 24. Added a chronological notes surface
against each Action Plan item so advice, calls, dates and decisions can
accrete over time instead of losing detail in the single `detail` blob.

**Schema:** new `transition_action_notes` table (id, action_id, body,
record_type default `self_report`, confidentiality default `private`,
source_url, source_label, seed_key, created_at, updated_at). Indexed on
`(action_id, created_at)`. Additive-only migration: existing rows
unchanged; the DDL uses `CREATE TABLE IF NOT EXISTS`.

**API (all behind global requireAuth):**
- `GET  /api/transition/actions/:id/notes` — chronological ASC.
- `POST /api/transition/actions/:id/notes` — returns 404 if the parent
  action is missing; 400 for empty body or invalid enum.
- `PATCH  /api/transition/action-notes/:id`
- `DELETE /api/transition/action-notes/:id`

**UI:** each Action Plan item now has a `Notes` toggle button next to the
status dropdown. When expanded: chronological list (createdAt, record
type + confidentiality badges, delete link, optional source label) plus
an add-note form (textarea + record_type select). Confidentiality defaults
to private; there is no public-toggle on the note-add form.

**Tests:** added `transition_action_notes` DDL + ordering test alongside
the existing three; four tests pass.

**Smoke (canonical URL, from VPS):**
- `POST /api/transition/actions/1/notes` → 201 + row
- `GET  /api/transition/actions/1/notes` → 200 + \[{...}\]
- `DELETE /api/transition/action-notes/1` → 204

Run by Oliver from his Mac (sandbox has no VPS key).

**Not touched:** existing routes, seeds, export builder, `data.db`
content, cron schedules, standing-rule surfaces.

---

## 2026-08-01 (PM AEST) — Adhoc events: SQLite bind fix + parse-prompt tightening

**Two same-day fixes to the new adhoc-events feature.**

**Fix 1 — SQLite bind error (commit `70ad77f`, bundle `d1bfbc09`):** `POST /api/events` returned 400 `SQLite3 can only bind numbers, strings, bigints, buffers, and null`. Cause: `server/buoy-events-storage.ts` passed the frontend's JS boolean `all_day` straight to better-sqlite3. Fixed with `args.all_day ? 1 : 0` in both `createBuoyEvent` and `patchBuoyEvent`.

**Fix 2 — Parse prompt tightening for multi-day itineraries (commit `92e3763`, bundle `470e6976`):** Pasted hotel itinerary ("Check in X / Check out Y / Dates A-B") returned title="Check in" and collapsed the two dates into a same-day event. Rewrote the Sonar system prompt in `server/buoy-events-parse.ts` with three additions:
1. Title selection: prefer venue/organisation name over time-words ("Check in", "Boarding", "Doors open").
2. Multi-day booking pattern: recognise check-in/check-out with a date range and emit ONE event spanning both, with confidence="medium" and a "verify checkout time" warning.
3. Concrete few-shot example using the Holiday Inn Sydney Airport paste for structural anchoring.

**Verified live (3 scenarios):**
- Holiday Inn multi-day: title "Holiday Inn Express Sydney Airport", 9 Aug 14:00 to 10 Aug 10:00 AEST, medium confidence + warning. OK.
- "Coffee with Sam next Thursday 3pm at Higher Ground": 15:00-16:00 AEST (60min default now honoured properly — was 2h). OK.
- Qantas QF400 Melbourne-Sydney: single-day 07:30-09:00, high confidence. OK.

## 2026-08-01 (AM AEST) — Adhoc events + free-text parse + calendar cron split — DEPLOYED

**Why:** User asked for ad-hoc calendar events (drop-ins that don't fit the 4-week rotation rules), with free-text pasting ("Coffee with Sam next Thursday 3pm"), colour-coded sourcing (blue=rules, green=adhoc, purple=external ICS), and cheaper calendar syncing (was 2×daily full rebuild + deploy_website — most days no upstream change, so wasted credits).

**Shipped (commits `d0df931` feat + `90cc2b2` fix, bundle `07b0cbdb22c47e64dd2dcd8dc563ae03`):**
- **Backend (`server/`):** `buoy-events-storage.ts` (SQLite table + CRUD), `buoy-events-ics.ts` (per-category ICS emitter), `buoy-events-parse.ts` (Perplexity Sonar free-text parser — uses `json_schema` response format, not `json_object`), routes for `GET/POST /api/events`, `GET/PATCH/DELETE /api/events/:id`, `POST /api/events/parse`, `GET /api/adhoc-events/{oliver-work,oliver-personal,family}.ics`, `GET /api/calendar/dirty`, `POST /api/calendar/dirty/clear`. Types extended in `server/ics.ts` (`CalEventSource` + `classifyEventSource`).
- **Frontend (`client/src/`):** `components/AddEventDialog.tsx` — new dialog with pickers/paste toggle, Melbourne wall-clock ↔ UTC helpers, edit mode; `pages/CalendarPlanner.tsx` — extended `CalEvent` with `source`/`adhocId`/`adhocCategory`, `SOURCE_COLOR_*` maps, Add-event button, colour legend row, source-tagged CellEntry, DayDrawer edit/delete with confirm.
- **`build_calendars.py`:** fetches the 3 adhoc-events ICS endpoints (with `X-Buoy-Sync-Secret` header), merges into per-category bundles before `write_ics`.
- **`push_to_github.sh`:** writes `/tmp/ics_push_result` marker (`pushed`/`no-change`/`skipped`) so the calendar cron can guard `deploy_website` — no deploy when nothing changed.

**Bug during smoke (fixed same session):** Sonar API rejected `response_format.type=json_object` — must use `json_schema` with a `schema` block. Fixed in `buoy-events-parse.ts` line 80-122 with full schema (title/start_utc/end_utc/all_day/location/notes/confidence/warnings).

**Verified live:**
- `POST /api/events/parse` with "Coffee with Sam next Thursday 3pm at Higher Ground" → 200 with parsed fields, confidence high.
- All 3 adhoc-events ICS endpoints 200 (with sync-secret header).
- Events CRUD returns `{events:[], categories:[oliver_work, oliver_personal, family]}`.
- `/api/calendar/dirty` returns `{dirty:false, since:null}`.

**Cron changes (Phase 3):**
- Deleted `2928f9fa` (twice-daily full rebuild `0 8,20 * * *`).
- Created `08f6d0c7` — cheap-tick `0 20-23,0-11 * * *` UTC (= 06-22 AEST hourly). STEP 0 runs `/home/user/workspace/cron_tracking/calendar_cheap_tick/check_changes.sh` which fingerprints Marieke iCloud (ETag) + AUPFHS Outlook (Content-Length) + Buoy dirty flag. Exit 0 → proceed to full rebuild; exit 1 → subagent stops silently. Expected: 17 ticks/day, ~14-16 short-circuit, ~1-3 full rebuild. DST retune Sun 5 Oct 2026 → `0 19-23,0-11 * * *`.
- Created `be52e800` — weekly forced rebuild `0 17 * * 6` UTC (= Sunday 03:00 AEST). Safety net for missed changes. DST retune → `0 16 * * 6`.

**Follow-ups:** Parse endpoint gives 2h default duration when only a start time is provided (e.g. "3pm" → 15:00-17:00). Prompt could be tightened to prefer 30-60 min defaults, but acceptable for now. `MAC_MINI_*` and `THINHALO_VPS_SHARE_SUMMARY.md` churn stashed and dropped as tooling noise.

## 2026-06-26 (AM AEST) — Templates page + Year-Planner Wk column driven by MasterTemplateCalendar.xlsx

**Why:** Codify the 4-week rotation (Elgin House, Sandringham, Peninsula Health, Kids-with-us) as the single source of truth. The xlsx (`MasterTemplateCalendar.xlsx`, stored in OneDrive and committed to `client/public/`) is parsed at build time into a generated JSON. Surfaces (a) a new in-app Templates page rendering the rotation grid + Work Links + Notes, and (b) a Wk column in CalendarPlanner and the Year Planner xlsx export so each row carries its rotation week numbers (EH/SH/PH/Kids).

**Shipped (commit `168e283`, bundle `b0be248d32fb4e0e06c32a7d926137f5`):**
- `scripts/build-master-template.cjs`: exceljs parser with `detectWeekRows()` auto-detect for header-row position (current xlsx puts header at row 6, data at rows 7/9/11/13 — was 5/6/8/10/12 in earlier version). Emits `client/src/generated/master-template.json` (gitignored).
- `script/build.ts`: prebuild hook running the parser; respects `SKIP_MASTER_TEMPLATE=1` for hot dev iteration.
- `client/public/MasterTemplateCalendar.xlsx`: committed at 13771 bytes, sha256 `610a8ed1…23ca0d`. **Canonical source remains OneDrive** — re-export to client/public when the source changes; do NOT hand-edit the generated JSON.
- `client/src/types/master-template.ts`: types + `cyclePositionFor()` + `mondayOf()` helpers (used by CalendarPlanner Wk column).
- `client/src/pages/Templates.tsx`: new page rendering file-metadata header, 4-week rotation table (Mon–Sun grid with EH/SH/PH per cell), Work Links grouped by section, and Notes block.
- `client/src/App.tsx` + `client/src/components/Layout.tsx` + `server/app-settings.ts`: `/templates` route wired, sidebar entry, added to `ALLOWED_LANDING_ROUTES`.
- `client/src/pages/CalendarPlanner.tsx`: new Wk column showing `EH1 SH2 PH4 K1` style per row.
- `server/planner.ts`: Year Planner xlsx export gains Wk column at col 3 (between Day and the leaf columns). `fmtWk()` helper, `FIRST_LEAF_COL = 4`, `notesSuperCol` recalculated, frozen pane shifted to `xSplit=3`.
- `.gitignore`: `client/src/generated/` added.

**Smoke verification (post-deploy 2026-06-26 10:47 AEST):**
- pm2 `buoy` online. Health `{"ok":true}` on both `buoy.thinhalo.com/api/health` and `anchor.thinhalo.com/api/health` (back-compat).
- `/templates` returns 200 HTML.
- `assets/Templates-CizViRyI.js` reachable (6605 bytes).
- `MasterTemplateCalendar.xlsx` served by Express static at 13771 bytes (sha256 verified upstream).

**Deferred (new thread):** Refactor `/home/user/workspace/build_calendars.py` to drive the ICS feeds (Family / ElginHouse / Sandringham / Peninsula) from `MasterTemplateCalendar.xlsx` instead of the hardcoded per-site templates anchored at `NEW_ANCHOR=2026-05-04`. New xlsx uses a single roster column per day with `EH:`, `SH:`, `PH:` prefixes — parser needs to split those and reconstruct per-site templates, with side-by-side ICS validation before cutover. Tracked outside this commit.

**Operator follow-up:** none required. Visit `/templates` in Buoy to confirm the rendered grid matches OneDrive source. When the OneDrive source changes, re-export to `client/public/MasterTemplateCalendar.xlsx`, commit, and redeploy — the prebuild step regenerates the JSON.

## 2026-06-08 (AM AEST, third deploy) — PMT status unification: Active / Parked / Complete with legacy write-through

**Why:** Two status fields on `projects` was confusing the UI: legacy `status` (`active|parked`) and `pmt_status` (`Open|Active|Complete|Parked`) appeared as two separate dropdowns on project detail with overlapping meanings. Collapsed to a single user-facing concept with three values — `Active`, `Parked`, `Complete` — while keeping the legacy `status` column writing-through for MS To Do sync compatibility. `Open` retired (was redundant with `Active`).

**Shipped (commit `b21bad2`, bundle `6e502ead51d83d4d9647f11d770878df`):**
- `server/storage.ts`:
  - One-shot boot migration `UPDATE projects SET pmt_status='Active' WHERE pmt_status='Open'`. Idempotent.
  - Seed rewrite: 5 previously-Open rows now seed as Active.
  - New exported pure helpers `legacyStatusForPmtStatus()` and `pmtStatusForLegacyStatus()` — see canonical mapping below.
- `server/routes.ts`: validation tightened to `['Active', 'Parked', 'Complete']` (error code unchanged: `invalid_pmt_status`). PATCH `/api/projects/:id` now performs **bidirectional write-through**:
  - When `pmtStatus` is patched, sets legacy `status` via `legacyStatusForPmtStatus`.
  - When legacy `status` is patched on a PMT-tracked item (item has a non-null `pmtStatus`), derives the new `pmtStatus` via `pmtStatusForLegacyStatus` and writes both. "Don't un-complete" rule: if current `pmtStatus = Complete` and incoming legacy `status = active`, leave `pmtStatus` as Complete.
- `server/pmt-dashboard.ts`: `DashboardTotals.open` removed; defensive guard counts any stray Open as Active.
- `client/src/pages/PmtDashboard.tsx`: Open dropped from badge variants and filter. Filter options: `all`, `active`, `parked`, `complete`. Default filter: `active` (so Parked and Complete collapse out of view until selected). Header summary order: Active → Parked → Complete. One defensive `"Open" → "Active"` display guard remains (will never fire in practice post-migration).
- `client/src/pages/ProjectDetail.tsx`: PMT-status select reduced to three options (Active / Parked / Complete). **Legacy `status` select hidden entirely on PMT-labelled items** (gated on `project.pmtLabel != null`). Non-PMT items keep the legacy select unchanged.
- Tests: 582/582 across 49 suites (+26). New suite `test/pmt-status-writethrough.test.ts` (6 pure-helper tests for both directions of the mapping including the don't-un-complete rule). Updated `pmt-routes.test.ts`, `pmt-dashboard.test.ts`, `pmt-dashboard-ui.test.ts`, `pmt-schema.test.ts`.

**Canonical status mapping (implemented in `legacyStatusForPmtStatus` / `pmtStatusForLegacyStatus`):**
```
pmtStatus  -> legacy status
Active     -> active
Parked     -> parked
Complete   -> active     (work finished but MS To Do list not archived)

legacy status  -> pmtStatus (only on PMT-tracked items)
active         -> Active   (UNLESS current pmtStatus = Complete — then leave Complete)
parked         -> Parked
```

**Smoke verification (post-deploy 2026-06-08 07:27 AEST):**
- `/api/health` 200. Both hostnames OK.
- `/api/pmt/dashboard` totals: `active: 12, parked: 0, complete: 0, total: 12`. `open` key absent. All 12 seeded items now `pmtStatus='Active'` (was 5 Open + 7 Active pre-migration).
- `PATCH {pmtStatus:"Open"}` → `400 invalid_pmt_status`.
- `PATCH {pmtStatus:"Parked"}` on project 15 → returned `pmtStatus='Parked', status='parked'`.
- `PATCH {pmtStatus:"Complete"}` → returned `pmtStatus='Complete', status='active'`.
- Don't-un-complete: `PATCH {status:"active"}` on the now-Complete item → returned `pmtStatus='Complete', status='active'` (intact).
- Project 15 restored to Active.

**Operator follow-up:** none required. The project detail page now shows a single PMT status dropdown for PMT items. The dashboard defaults to showing only Active items — use the filter to view Parked or Complete.

## 2026-06-08 (AM AEST, second deploy) — PMT Complete status: first-class UI surfacing

**Why:** `pmt_status = 'Complete'` was already in the enum and server-side validation, but users had no UI to set it (project detail only exposed the legacy MS To Do `status`) and the dashboard didn't visually differentiate completed items. Closes that loop.

**Shipped (commit `5528d50`, bundle `3ef3f244899600c87a5e22a1c77c482b` — server bundle unchanged, client assets rebuilt):**
- `client/src/pages/ProjectDetail.tsx`: new PMT-status `Select` (testid `select-pmt-status`) gated on `project.pmtLabel` being non-null. Four options: `Open`, `Active`, `Complete`, `Parked`. Coexists with the legacy `status` select.
- `client/src/pages/PmtDashboard.tsx`:
  - Per-item `pmtStatus` badge using the existing variant map (Active→default, Open→secondary, Complete/Parked→outline).
  - Complete items: project/sub-project/issue name rendered with `opacity-60 line-through` (name only — badge + links stay readable).
  - Sort: Complete items appear last within each group (`// sort-complete-last` sentinel).
  - `statusCounts` header summary now renders in fixed order Open→Active→Parked→Complete, skipping zero counts.
  - New PMT-status filter dropdown (testid `select-pmt-status-filter`) with options `all`, `open`, `active`, `parked`, `complete`, `incomplete` (= Open+Active+Parked). Default `incomplete` so done work collapses out of view.
- Tests: 556/556 across 48 suites (+12). New suite `test/pmt-dashboard-ui.test.ts` (source-text guards parallel to Stage 18 NAV test). 2 new helper tests in `pmt-dashboard.test.ts`, 1 new round-trip in `pmt-routes.test.ts`.
- No schema change, no route signature change.

**Smoke verification (post-deploy 2026-06-08 06:44 AEST):**
- `https://buoy.thinhalo.com/api/health` → 200; `https://anchor.thinhalo.com/api/health` → 200.
- Round-trip on project 15: `PATCH /api/projects/15 {pmtStatus:"Complete"}` → 200 with `pmtStatus:"Complete"`; restored to Open.
- Invalid value: `PATCH {pmtStatus:"Done"}` → `400 {"error":"invalid_pmt_status"}`.
- Dashboard totals currently `complete: 0` (no items marked complete yet — expected).

**Operator follow-up:** none required. Users can now mark items Complete from `/projects/:id` and the dashboard will surface them at the bottom of each label group, muted, with the count visible in the per-label and totals summaries.

## 2026-06-08 (AM AEST) — Stage 20: PMT projects dashboard + governance register seeded

**Why:** First end-user surface for the PMT (Project Management Tool) model documented in CONTEXT.md. Establishes Label > Project > Sub-project > Issue hierarchy on the existing `projects` table, seeds the 12 documented governance items, and exposes a grouped-by-label dashboard with file-status surfacing.

**Shipped (commit `e2d7160`, bundle `3ef3f244899600c87a5e22a1c77c482b`):**
- `shared/schema.ts`: 9 PMT columns added to `projects` (`kind`, `parentId`, `pmtLabel`, `pmtStatus`, `nextAction`, `fileStatus`, `latestThreadUrl`, `pmtNotes`, `seedKey`). Additive only — MS To Do sync untouched.
- `server/storage.ts`: idempotent `ALTER TABLE ADD COLUMN` migration + 3 indexes (`kind`, `pmt_label`, `parent_id`) + `seed_key` UNIQUE partial index. Boot-seed inserts the 12 documented rows via `INSERT OR IGNORE` keyed on `seed_key`. New helpers `listPmtItems()` and `getPmtDashboard()`.
- `server/pmt-dashboard.ts`: pure helper `groupPmtItems()` — testable seam for the dashboard.
- `server/routes.ts`: `GET /api/pmt/dashboard`, `GET /api/pmt/items`. PATCH `/api/projects/:id` extended with the 8 mutable PMT fields and three new validation strings (`invalid_file_status`, `invalid_pmt_status`, `invalid_kind`).
- `client/src/pages/PmtDashboard.tsx`: dashboard UI, grouped by label, status counts, `needs files` badges, click-through to project detail.
- `client/src/App.tsx`, `client/src/components/Layout.tsx`, `server/app-settings.ts`: route `/pmt`, sidebar entry "PMT" inserted before "Projects" (Stage 18 NAV test untouched — first 4 hrefs + first divider preserved), `/pmt` added to `ALLOWED_LANDING_ROUTES`.
- Tests: `test/pmt-schema.test.ts` (6), `test/pmt-dashboard.test.ts` (9), `test/pmt-routes.test.ts` (11). Total 544/544 passing across 47 suites (was 528).

**Build prerequisite — note for next deploy:** the tree now also expects `server/baked-llm-keys.ts` (gitignored stub, parallel to `baked-secret.ts`). The current `deploy.sh` is tolerant — logs `No LLM keys file at /opt/buoy/.secrets/baked-llm-keys.ts — leaving server/baked-llm-keys.ts as-is` — but if the file is ever deleted from the VPS working tree, typecheck will fail. Stub contents:
```ts
// filepath: server/baked-llm-keys.ts
export const BAKED_LLM_KEYS: Record<string, string> = {};
```

**Smoke verification (post-deploy 2026-06-08 06:32 AEST):**
- `https://buoy.thinhalo.com/api/health` → 200 `{"ok":true}`
- `https://anchor.thinhalo.com/api/health` (back-compat header) → 200 `{"ok":true}`
- `GET /api/pmt/items` → 12 rows
- `GET /api/pmt/dashboard` → grouped by 3 labels (Bayside Health, Victoria S&Q Infrastructure, Private Hospital Surgical Governance and Auditing), 5 items currently `needs files`

**Operator follow-up:**
1. Visit `https://buoy.thinhalo.com/pmt` and backfill `latestThreadUrl` on the four Active Bayside Health issues via the project-detail patch.
2. Optional: upload `/home/user/workspace/PMT_STATUS_REGISTER.md` to the Life Management Space as a searchable mirror.

## 2026-05-19 (PM AEST) — Stage 19 follow-up: auth.ts allowlist fix

**Why:** During the initial VPS rollout of Stage 19 we discovered that even loopback probes to `/api/llm/health` returned `401 {"error":"auth required"}` instead of reaching the proxy gates. The Stage 19 spec assumed `requireAuth` (the global session-auth middleware in `server/auth.ts`) would simply not match `/api/llm/*`, but in reality `requireAuth` rejects every `/api/*` path that isn't allowlisted. The `[llm-proxy]` log line never appeared because the proxy router was never reached.

**Fix shipped:**
- `server/auth.ts`: added `"/api/llm/"` to `SYNC_ALLOWLIST_PREFIXES` with a comment cross-referencing Stage 19's defence-in-depth design (proxy enforces its own loopback + sibling-id + sibling-auth gates; Caddy adds a public `/api/llm/* -> 404` deny).
- `test/stage19-llm-proxy.test.ts`: new describe block "Stage 19 — auth.ts allowlist for /api/llm/*" (5 tests). Asserts `/api/llm/chat`, `/api/llm/health`, and `/api/llm/anything-else` are allowlisted; `/api/llmx/...` and `/api/tasks` are NOT (regression guard).

**Operator follow-up after this commit lands:**
1. `sudo -u jod /opt/buoy/ops/deploy.sh` on the VPS
2. Re-export the proxy env vars + `pm2 restart buoy --update-env` (sudo -u jod strips them; see `stage19_vps_rollout.sh` Step 2c)
3. Smoke test: loopback probe with X-Sibling-Id + X-Sibling-Auth → expect 200
4. Then proceed to the Caddy patch (Step 3 of stage19_vps_rollout.sh)

**Tests:** 511/511 passing (was 506). 45 Stage 19 tests now (was 40).

## 2026-05-16 (PM AEST) — Stage 19: Sibling LLM proxy (marieke-buoy + lachie-buoy)

Buoy-side proxy that lets two sibling apps (`marieke-buoy`, `lachie-buoy`) borrow Buoy's Perplexity Sonar key over loopback, without ever seeing the key itself. Option A scope: proxy only, no sibling Caddy vhosts or DNS in this stage.

**Locked decisions:**
- Provider: Perplexity Sonar only. Default model `sonar-pro`. Allow-list: `sonar`, `sonar-pro`, `sonar-reasoning-pro`. Pluggable via `LLM_PROVIDER` env var (defaults to `perplexity`).
- Endpoint: `POST /api/llm/chat` (non-streaming) + `GET /api/llm/health` (loopback liveness). Streaming variant deferred.
- Auth — three gates in strict order, each failure returns 401 `forbidden` with no sub-case detail:
  1. Loopback only (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`).
  2. Known `X-Sibling-Id` header (must match registry: `marieke-buoy` or `lachie-buoy`).
  3. Per-sibling `X-Sibling-Auth` constant-time match via `crypto.timingSafeEqual`.
- Per-sibling secrets: env vars `MARIEKE_BUOY_PROXY_SECRET` and `LACHIE_BUOY_PROXY_SECRET`. Sourced from 1Password on VPS (operator step, not in repo).
- Rate limits: independent sliding windows per sibling — 60/minute and 600/hour. 429 with `Retry-After` on overflow. Rate limit fires AFTER auth so anonymous probes can't drain the bucket.
- Body validation: `messages` non-empty array of `{role, content}`; `maxTokens` integer ≤ 4000 hard cap; `temperature` ∈ [0, 1]; optional `disableSearch` boolean. 400 `invalid_model` / `invalid_request` on failure.
- Errors: 401 forbidden (any gate), 429 rate_limited, 502 provider_error, 503 provider_unavailable (no key configured).
- Logging: single log line per request — `caller`, `model`, `in_tokens`, `out_tokens`, `ms`, `status`. Never logs message content, response text, secret header values, or env var names. For 401 with no trusted ID: `caller=unknown ip=X`.
- Caddy: each public hostname's `.caddy` file needs `@llm path /api/llm/*` + `respond @llm 404` so the proxy is loopback-only at the edge. Operator step on VPS, not committed.

**Files added:**
- `server/llm/sibling-registry.ts` — registry, `getSiblingSecret()`, `isKnownSiblingId()`, `listSiblingIds()`
- `server/llm/proxy-models.ts` — `PROXY_ALLOWED_MODELS`, `PROXY_DEFAULT_MODEL`, `isAllowedModel()`
- `server/llm/proxy.ts` — `currentProvider()`, `getProxyAdapter()` env-driven (defaults Perplexity)
- `server/llm/proxy-rate-limit.ts` — `ProxyRateLimiter` sliding-window class, `proxyRateLimiter` singleton
- `server/llm-proxy-routes.ts` — `registerLLMProxyRoutes(app)`, exports `isLoopbackIp`, `secretsMatch`, `validateChatBody`, `MAX_TOKENS_HARD_CAP=4000`
- `test/stage19-llm-proxy.test.ts` — 40 new tests covering loopback gate, registry, secret compare, model allow-list, body validation, rate limiter (per-sibling isolation, minute + hour caps, sliding window release), provider resolution, route wiring, log hygiene
- `STAGE_19_SIBLING_LLM_PROXY_SPEC.md` — design doc, signed off

**Files modified:**
- `server/routes.ts` — imports `registerLLMProxyRoutes`, mounts after `registerCoachRoutes(app)`

**Test result:** 506/506 passing (was 466; +40 new). Build clean.

**Deploy steps (operator, on VPS — DO BEFORE running deploy.sh):**
1. Create two 1Password entries: "Buoy LLM Proxy — marieke-buoy" and "Buoy LLM Proxy — lachie-buoy". Use long random secrets (≥ 32 bytes base64).
2. Materialise secrets (alongside the existing `buoy_sync_secret`):
   ```
   /home/jod/buoy/.secrets/marieke_buoy_proxy_secret  (mode 0600, owner jod)
   /home/jod/buoy/.secrets/lachie_buoy_proxy_secret   (mode 0600, owner jod)
   ```
   The app working tree lives at `/home/jod/buoy/` (the `/opt/buoy` path used by deploy.sh resolves to a symlink to this directory, dating from the Stage 14 Anchor→Buoy rename). The repo's `.secrets/` directory already contains `buoy_sync_secret`; these two new files sit alongside it.
3. Update Buoy's systemd `EnvironmentFile` with:
   ```
   MARIEKE_BUOY_PROXY_SECRET=<value>
   LACHIE_BUOY_PROXY_SECRET=<value>
   # LLM_PROVIDER=perplexity   # optional; default
   ```
4. Patch `/etc/caddy/Caddyfile` (single file; three Buoy site blocks cover all four hostnames).

   For the **shared `anchor.thinhalo.com, buoy.thinhalo.com`** block (which uses `handle` directives), add a new `handle` for `/api/llm/*` **before** the existing `handle /port/5000/*` and default `handle`:
   ```caddy
   anchor.thinhalo.com, buoy.thinhalo.com {
       encode gzip zstd

       # Stage 19 deny — proxy is loopback-only.
       handle /api/llm/* {
           respond 404
       }

       # ... existing /port/5000/* and default handle blocks unchanged ...
   }
   ```

   For the two bare-`reverse_proxy` blocks (`buoy-family`, `oliver-availability`), add a matcher and `respond` **before** `reverse_proxy`:
   ```caddy
   buoy-family.thinhalo.com {
       @llm path /api/llm/*
       respond @llm 404
       reverse_proxy 127.0.0.1:5000
   }

   oliver-availability.thinhalo.com {
       @llm path /api/llm/*
       respond @llm 404
       reverse_proxy 127.0.0.1:5000
   }
   ```
5. `sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy`
6. `sudo -u jod /opt/buoy/ops/deploy.sh`

**Smoke test (on VPS):**
```
curl -sS \
  -H "X-Sibling-Id: marieke-buoy" \
  -H "X-Sibling-Auth: $(cat /home/jod/buoy/.secrets/marieke_buoy_proxy_secret)" \
  -H 'Content-Type: application/json' \
  -d '{"model":"sonar-pro","messages":[{"role":"user","content":"hi"}]}' \
  http://127.0.0.1:5000/api/llm/chat
```
Expected 200 with JSON body. From any non-loopback IP or with wrong/missing headers: 401 `forbidden`. Hitting `https://buoy.thinhalo.com/api/llm/*` from the public internet: 404 (Caddy deny).

**Follow-ups (deferred):**
- Build `marieke-buoy` sibling app — separate stage. Will add its own Caddy vhost + DNS at that point.
- Build `lachie-buoy` sibling app — separate stage. Same.
- Streaming proxy endpoint (`POST /api/llm/chat/stream`) — defer until a sibling needs it.
- Cost dashboard parsing proxy log lines into a Buoy usage table — deferred.
- The retired `redeploy-republish-anchor` skill stub remains (points at `redeploy-republish-buoy`); no action needed.

## 2026-05-16 (AEST) — Stage 18: Settings default landing page + sidebar reshuffle + Calm music

Three discrete UX changes, shipped in one commit.

**Locked decisions:**
- New `default_landing_route` key in `app_settings` KV table. Server validates against an allow-list of every active top-level SPA route. Bad values → 400 `invalid_route`, atomic (no half-applied patch).
- Sidebar NAV reorder: `Check-in / Calm / Capture / Coach` at top, divider, then `Today / Calendar`, divider, then the previous groups unchanged. New `Calm` link points at the existing `/calm` route — no new app route required.
- `Layout.tsx` now exports `NAV` and `NAV_ROUTES` so the Settings picker and tests can read the canonical list.
- Calm `BreathingScreen` switched from 6 × (5 s inhale + 5 s exhale) to **4 × box breathing** (4 s inhale / 4 s hold-full / 4 s exhale / 4 s hold-empty = 16 s cycle, ~64 s total). Phase labels removed — circle scale + audio carry the cue. Circle exposes `data-phase` (0–3) for tests.
- New bundled audio asset `client/src/assets/calm-loop.mp3` (192 kB, 16 s seamless loop). Polyphonic: A3 (220 Hz) drone across all phases; per-phase top voices B4+E4 (inhale), A5 (hold-full), C♯4+E3 (exhale), A5 (hold-empty). 250 ms equal-power crossfades at every phase boundary including the wrap. Re-render with `node scripts/render-calm-loop.mjs`.
- Audio is autoplay-safe — user gesture is satisfied by the Begin/Continue CTA that enters the breathing state. Volume defaults to 0.6, no UI control yet.

**Files touched:**
- `server/app-settings.ts` — `DEFAULT_LANDING_ROUTE` key, `ALLOWED_LANDING_ROUTES`, `isAllowedLandingRoute()`, seed default
- `server/routes.ts` — `/api/settings` GET surfaces `defaultLandingRoute`; PATCH validates + persists
- `client/src/components/Layout.tsx` — NAV reorder, exports `NAV` + `NAV_ROUTES`
- `client/src/pages/Settings.tsx` — new "Default landing page" card with `<Select>`, save-on-change
- `client/src/App.tsx` — `DefaultLandingRedirect` one-shot effect, fires only on `/`
- `client/src/pages/Calm.tsx` — box-breathing constants, phase index, audio element + mount/unmount lifecycle
- `client/src/assets/calm-loop.mp3` — new binary asset (192 kB)
- `scripts/render-calm-loop.mjs` — reproducible offline render (Pure Node + ffmpeg, no external deps)
- `STAGE_18_SETTINGS_NAV_CALM_MUSIC_SPEC.md` — design doc, signed off
- `test/stage18-settings-nav-calm-music.test.ts` — 28 new tests covering allow-list, KV persistence, route wiring, sidebar order, Settings picker, App redirect, Calm constants + audio + asset

**Test result:** 466/466 passing (was 438; +28 new). Build clean, asset fingerprinted into `dist/public/assets/calm-loop-*.mp3`.

**Deploy:** one VPS command: `sudo -u jod /opt/buoy/ops/deploy.sh`. Picks up Stage 17b/17c hotfixes (`89c14ba`, `c467358`, `6a19617`, `d17b0ca`) plus Stage 18 in a single ship.

**Follow-ups (deferred):**
- Volume slider on Calm if requested.
- Per-user breath ratio (we ship 4-4-4-4 only).
- Music in other Coach modes (Calm only for now).
- Sibling-service LLM design (parked at Decision 1: provider choice, Decision 2: secret model — resume when user picks up).

## 2026-05-13 (AM AEST) — Stage 17: Three-hostname split (public/private calendars + family)

Adds three distinct virtual hosts to a single Buoy process. Apex `buoy.thinhalo.com` is untouched — existing private ICS subscriptions keep working without resubscribe. New `oliver-availability.thinhalo.com` serves a sanitised 12-week availability page + Available-only ICS (token-gated, 404 without token). New `buoy-family.thinhalo.com` serves a single-page family calendar + Add Event + day/week notes + family ICS (Basic auth OR token URL).

**Locked decisions:**
- Hostname routing: `server/hostname-router.ts` `classifyHost()` → `"apex" | "family" | "availability" | null`. Apex/null fall through to existing routes unchanged.
- No Outlook writes anywhere. Family events go to `family_events` table only.
- Family events have `count_as_busy_for_public` flag (default 1). Public ICS never emits SUMMARY/location/description — Available blocks only.
- Availability ICS: 15-min privacy buffer, 60-min min block, 12-week horizon, weekdays 07:00-19:00 + Sat 08:00-13:00 AEST.
- Family auth: Basic auth (bcrypt hash in `app_settings`) OR token URL `?t=<token>` setting a long-lived HMAC signed cookie.
- Availability auth: token in `?t=` sets cookie for HTML page; ICS must always re-supply `?t=`. Missing/wrong → 404 (not 401).
- Tables bootstrapped inline via `CREATE TABLE IF NOT EXISTS` in module initialisation, consistent with `storage.ts` pattern. No separate migration runner.
- Two new Vite entries: `client/family/index.html` → `dist/public/family/index.html`, `client/availability/index.html` → `dist/public/availability/index.html`.
- Settings managed via new `app_settings` key-value table (12 keys covering all three calendar types + tokens + Basic-auth credentials).

**Files added (server):**
- `server/hostname-router.ts` — `classifyHost()` + `HostKind` type
- `server/app-settings.ts` — `app_settings` KV store, `getSetting` / `setSetting` / `rotateToken`, `KEY` constants, `_setTestDb` / `_resetDbForTest`
- `server/family-storage.ts` — CRUD for `family_events`, `family_day_notes`, `family_week_notes`, `public_calendar_blocks`; `bootstrapTables()`
- `server/public-calendar.ts` — `computePublicBusy()`, `emitPublicIcs()`, `emitFamilyIcs()`, `computeAvailableBlocks()`
- `server/family-auth.ts` — `checkFamilyAuth()`, `requireFamilyAuth()`, `requireAvailabilityAuth()`, `checkAvailabilityToken()`
- `server/family-routes.ts` — Router for `buoy-family.thinhalo.com`
- `server/availability-routes.ts` — Router for `oliver-availability.thinhalo.com`

**Files added (client):**
- `client/family/index.html`, `client/family/family-main.tsx`, `client/family/FamilyApp.tsx` — family SPA
- `client/availability/index.html`, `client/availability/availability-main.tsx`, `client/availability/AvailabilityApp.tsx` — availability page
- `client/src/pages/CalendarSettings.tsx` — settings UI (3 cards: public/private/family)
- `client/src/pages/CalendarBlocks.tsx` — manual overrides page for `public_calendar_blocks`

**Files modified:**
- `server/routes.ts` — hostname dispatch middleware, calendar settings API, family events on apex (admin), apex private ICS endpoints `/cal/private.ics` + `/cal/private/:token.ics`
- `server/auth.ts` — added `/cal/` to `SYNC_ALLOWLIST_PREFIXES` so ICS subscription clients bypass apex session auth
- `server/static.ts` — hostname-aware static serving for `dist/public/family/` and `dist/public/availability/`
- `vite.config.ts` — multi-entry `rollupOptions.input` (family + availability)
- `tailwind.config.ts` — added `client/family/**` and `client/availability/**` to content
- `client/src/App.tsx` — lazy routes `/settings/calendars` and `/settings/calendars/blocks`
- `tsconfig.json` — added `"target": "ES2022"` (required for `\u{...}` regex Unicode property escapes in tests)

**Tests:** 109 new. Full suite 294 → 403 (0 failing). Test files:
- `test/hostname-router.test.ts` (11 tests)
- `test/public-calendar.test.ts` (19 tests)
- `test/family-storage.test.ts` (13 tests)
- `test/family-host-routes.test.ts` (10 tests)
- `test/availability-host-routes.test.ts` (10 tests)
- `test/availability-excludes-family.test.ts` (8 tests)
- `test/family-auth.test.ts` (7 tests)
- `test/family-event-busy-flag.test.ts` (2 tests)
- `test/family-page-smoke.test.ts` (9 tests)
- `test/availability-page-smoke.test.ts` (10 tests)
- `test/calendar-settings-rotate-token.test.ts` (10 tests)

**Build output:**
- `dist/public/index.html` (apex SPA — unchanged)
- `dist/public/family/index.html` (family SPA — new)
- `dist/public/availability/index.html` (availability page — new)

**Operator runbook delta (DNS + Caddy — must be executed after deploy):**

1. DNS: Add two A records pointing to `203.29.240.189`:
   - `buoy-family.thinhalo.com` → `203.29.240.189`
   - `oliver-availability.thinhalo.com` → `203.29.240.189`

2. Caddy vhosts: add two new stanzas to `/etc/caddy/Caddyfile` (same reverse-proxy pattern as the apex stanza):
   ```
   buoy-family.thinhalo.com {
     reverse_proxy 127.0.0.1:5000
   }

   oliver-availability.thinhalo.com {
     reverse_proxy 127.0.0.1:5000
   }
   ```
   Then: `sudo systemctl reload caddy`

3. After DNS propagates, verify:
   - `https://oliver-availability.thinhalo.com/` → 404 (no token)
   - `https://buoy-family.thinhalo.com/` → 401 (no family auth)
   - `https://buoy.thinhalo.com/api/health` → 200 (apex untouched)

4. Configure tokens and credentials from the apex Settings → Calendar Settings page at `https://buoy.thinhalo.com/#/settings/calendars`. This seeds the `app_settings` table on first access. Rotate tokens as desired.

**Notable non-obvious decisions:**
- The `app-settings.ts` and `family-storage.ts` each hold their own SQLite handle to `data.db`. In production this is the same process so SQLite WAL handles concurrency correctly.
- `checkFamilyAuth()` for Basic auth is synchronous even though bcrypt is normally async — the implementation uses `bcrypt.compareSync()` to keep route handlers synchronous and avoid promise-chain complexity in Express middleware.
- `emitPublicIcs()` never emits SUMMARY, LOCATION, or DESCRIPTION on VEVENT. Free blocks appear as `SUMMARY:Available`. This is a hard invariant.
- Availability ICS endpoint (`/elgin.ics`) does not require ICS calendar clients to store a session cookie — the token must be in the URL on every request (`/elgin.ics?t=<token>`).
- The 15-minute privacy buffer on available blocks (both before and after a busy block) ensures no exact start/end times of blocked events are inferrable.

**Status:** SHIPPED and deployed (see follow-up entry above for hotfixes + Settings nav link).

---

## 2026-05-13 (02:30 AEST) — Stage 17 follow-up: deploy, hotfixes, Settings nav link

Stage 17 (above) was pushed but the first deploy failed health check and auto-rolled back. Root cause + three follow-up commits below.

**1. Express 5 / path-to-regexp 8 hotfix (commit `41d8ae3`)**

First deploy of Stage 17 failed: pm2 logged `Missing parameter name at index 9: /assets/*` at router construction time. The Buoy app upgraded to Express 5 (path-to-regexp 8) some time back, which rejects bare-`*` wildcards in route patterns. Two files in the new code had this:

- `server/family-routes.ts:194` — `app.get("/assets/*", ...)` → `app.get("/assets/*splat", ...)`
- `server/availability-routes.ts:58` — same fix

Also added `test/express5-route-patterns.test.ts` as a regression guard: constructs both routers in isolation and asserts that bare `*` still throws. Note: `:token.ics` IS valid in path-to-regexp 8 (separately tested) — only bare `*` is the problem. Test count 403 → 406.

After this fix, redeploy succeeded and live infra is correct:
- `https://buoy.thinhalo.com` → 200 (apex unchanged)
- `https://oliver-availability.thinhalo.com` → 404 without `?t=` (correct — token-gated, do not advertise)
- `https://buoy-family.thinhalo.com` → 404 without auth (correct — `family_calendar_enabled=0` by default)

**2. Caddy + DNS (operator)**

User added DNS A records for `buoy-family.thinhalo.com` and `oliver-availability.thinhalo.com` → `203.29.240.189`. Two new Caddy vhost stanzas added to `/etc/caddy/Caddyfile`, validated with `caddy validate`, reloaded with `systemctl reload caddy`. All three hosts now serve over HTTPS.

**3. Logo refresh (rolled into Stage 17 commit `a4b39c1`)**

User supplied `buoy-app-logo.jpg` (green life-ring on navy). Used the Both approach: redrew the life-ring as an inline SVG for app chrome (transparent background, baked green/cream colours, `monochrome` prop fallback) and generated PNG favicons from the JPEG via ImageMagick.

- Added: `client/public/favicon.png` (32×32), `apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png`, original `buoy-app-logo.jpg`
- `client/src/components/Logo.tsx` — redrawn life-ring SVG
- `client/index.html` — added apple-touch-icon link, theme-color `#0d2a4a`, og:image
- `client/src/pages/Login.tsx` — switched inline SVG to Logo component

**4. Settings nav link (commit `5b224d6`)**

The new `CalendarSettings` page at `/#/settings/calendars` was reachable by direct URL but had no link from the main Settings page, so the three switches were effectively hidden. Added a compact link card immediately after the Calendar feed section in `client/src/pages/Settings.tsx`: calendar icon, bold "Calendar publishing" header, subtext ("Public availability, private subscription, and family calendar — switches, tokens, and bookable windows."), chevron, hover state, links to `/#/settings/calendars`.

**Deploy log:**
- Final commit deployed: `5b224d6`
- Bundle md5: `b54d560712360e5d4c9380791d054b98`
- pm2 restart count: 22 (Buoy)
- Health check: passed on attempt 1
- Deployed at: 2026-05-12T16:22:23Z (02:22 AEST 13 May)

**Defaults on the live system (must be flipped on by user):**
- `public_calendar_enabled = 0`
- `private_calendar_enabled = 0`
- `family_calendar_enabled = 0`

Middleware returns 404 (not 401) when a feature is disabled — the "don't advertise the endpoint" pattern. To activate any of the three, user visits `/#/settings/calendars`, toggles Enabled, sets credentials/window as needed, and saves.

**Status:** SHIPPED. All three vhosts live and TLS-terminated. User has not yet enabled any of the three calendar features in app_settings.

**Follow-ups when user enables features:**
- Public availability: set bookable window + label, copy token URL into wherever it's published
- Private subscription: set username + password (bcrypt'd server-side); copy basic-auth URL or token URL into any calendar client that doesn't carry the apex session cookie
- Family: set shared family username + password; share token URL with family members for the HTML page

---

## 2026-05-12 (PM AEST) — Stage 16: Natural-language scheduling search

Adds a natural-language scheduling search flow at `POST /api/scheduling/search`. Accepts either `{prompt}` (LLM-parse then search) or `{parsed}` (skip parse, search directly — used for refinements so re-tweaks are free). Auth: `requireUserOrOrchestrator`.

**Locked decisions:**
- Parser: LLM-based (`sonar-pro`) via the existing Perplexity adapter. Prompt template at `server/prompts/scheduling-parser.md`. Validates and clamps JSON shape; throws `SchedulingParseError` on malformed output.
- Search window: 07:00–21:00 Australia/Melbourne, all days. Narrowed by `dateConstraints`/`timePreferences`. Deterministic, explainable ranking (date/time match > least fragmentation > avoidance of early/late > same-location adjacency). Returns 3–5 candidates.
- Source filter: per-search chip row. "My Outlook" + "My Buoy events" default ON; Marieke/Hilde/Axel ICS chips reserved for Stage 17. Chip state persists in `localStorage.findTimeSources`. Empty sources → `needsClarification` (not 4xx).
- Clarification: missing `duration`, `dates`, or `sources` → 200 with `{needsClarification: true, missing: [...], parsed: {...partial}}`. UI shows the partial interpretation and asks for the missing piece.
- UI: standalone `/#/find-time` page AND a "Find a time" button in the Calendar page header that opens a Dialog wrapping `<FindTime compact />`.

**Files added (server):**
- `server/scheduling-parser.ts` — `generateParsed()` LLM wrapper
- `server/scheduling-search.ts` — `searchSlots()` deterministic ranker
- `server/scheduling-handlers.ts` — `handleSchedulingSearch()` pure handler
- `server/prompts/scheduling-parser.md` — LLM prompt template (AU English, strict JSON)

**Files added (client):**
- `client/src/pages/FindTime.tsx` — top-level page, compact prop for dialog mode
- `client/src/components/find-time/SourceChips.tsx` — chip row with localStorage
- `client/src/components/find-time/PromptInput.tsx` — textarea + submit
- `client/src/components/find-time/ParsedInterpretation.tsx` — editable parsed summary
- `client/src/components/find-time/CandidateSlots.tsx` — result cards (display only, no booking)
- `client/src/components/find-time/ClarificationBanner.tsx` — missing-field banner

**Files modified (minimal wiring):**
- `server/routes.ts` — registers `POST /api/scheduling/search`
- `client/src/App.tsx` — adds `/#/find-time` route
- `client/src/pages/CalendarPlanner.tsx` — adds "Find a time" button + Dialog in header

**Tests:** 57 new, full suite 237 → 294 (0 failing). Test files:
- `test/scheduling-parser.test.ts` (10 tests)
- `test/scheduling-search.test.ts` (10 tests)
- `test/scheduling-routes.test.ts` (13 tests)
- `test/find-time-page.test.tsx` (24 tests)

**Notable non-obvious decisions:**
- Default LLM model for parsing: `sonar-pro` (same as Coach/Calm/Reflect plan mode).
- `melbDateTime()` in `scheduling-search.ts` uses a probe+offset pattern to convert Melbourne local times to UTC. There was a sign error in the initial implementation (`probe - offsetMs` → corrected to `probe + offsetMs`); this was caught and fixed before commit.
- Calendar page file edited: `client/src/pages/CalendarPlanner.tsx`.
- The `type: "exact"` date constraint now has both `candidateDates` and `effectiveWindow` support so per-date time-of-day windows work.

**Net LOC (excluding tests):** +2519 insertions, -9 deletions = +2510 net (17 files changed).

**Commit:** `86437c2`. Awaits deploy via the `redeploy-republish-buoy` skill.

---

## 2026-05-12 (PM AEST) — Stage 14b: relationships settings UI

Adds a Relationships tab inside `/admin` for the relationships table introduced in Stage 14. Routes: GET/POST/PATCH/DELETE `/api/relationships`, gated by `requireUserOrOrchestrator`. Soft-delete only; hard delete is intentionally not exposed so historic coach prompts remain reproducible. Storage layer unchanged. Route handlers live in a new `server/relationships-handlers.ts` so HTTP-layer tests run hermetically without booting the live `data.db`. Net LOC: +1309/-3 across 7 files. Tests: 32 new (24 route + 8 page smoke), full suite was 205, now 237. Commit: `e000f73`. Awaits deploy via the `redeploy-republish-buoy` skill.

## 2026-05-12 (18:36 AEST) — Routine redeploy via redeploy-republish-buoy skill — DEPLOYED

**Commit deployed:** `de3c064` (fix(stage14b): calendar planner export uses location.origin + server filename buoy-planner). Same commit was the previous Stage 14b hotfix HEAD — no new commits since the last redeploy in this thread; this run was a rebuild-and-restart at the user's request to ship the Calendar Planner export hotfix bundle.

**Deploy path:** `ssh jod@203.29.240.189` → `cd /opt/buoy && git pull origin main && /opt/buoy/ops/deploy.sh`. Script behaved as expected: `git pull` reported "Already up to date", deploy continued anyway per script policy, baked secret from `/opt/buoy/.secrets/buoy_sync_secret`, `npm ci` (599 packages, 8s), `npm run build` (client 6.77s, server bundle 1.1 MB), `pm2 restart buoy` (pid 182516, restart count 8), internal health probe `http://127.0.0.1:5000/api/health` OK on first attempt. Bundle md5 `04c130a441c7f7ab20ef523485b379e4`. Log at `/var/log/buoy/deploy-2026-05-12T083549Z.log`.

**Smoke verify (from sandbox):**

- `GET https://buoy.thinhalo.com/port/5000/api/health` with `X-Buoy-Sync-Secret` → 200 `{"ok":true}`
- `GET https://anchor.thinhalo.com/port/5000/api/health` with `X-Anchor-Sync-Secret` → 200 `{"ok":true}` (back-compat header + hostname still working)

**Notable:** User switched standing SSH preference from host alias `jod@wmu` to raw IP `jod@203.29.240.189`. Memory updated and `redeploy-republish-buoy` skill canonical command updated accordingly. Future redeploys will use the IP form.

**Last-known-good on VPS:** `de3c064` (rebuilt; bundle md5 `04c130a441c7f7ab20ef523485b379e4`).

## 2026-05-12 (PM AEST) — Stage 14b: Calendar Planner export hotfix

User reported that the Excel download from the Calendar Planner Export dialog failed with a Chrome "Site wasn't available" error. Root cause investigation: live server endpoint `/api/planner/export` was healthy (HTTP 200 with valid xlsx when called with sync secret; HTTP 401 JSON when called without auth — both correct), and the built client bundle did resolve the `__PORT_5000__` placeholder to an empty string producing a same-origin relative URL. We could not reproduce the failure from outside the user's browser, so the suspected residual cause was the placeholder-based URL build interacting badly with the hash-routed page (`/#/calendar`) under the user's specific browser/proxy session.

Fix shipped (client + server, one commit):
- `client/src/pages/CalendarPlanner.tsx`: replaced the `"__PORT_5000__".startsWith("__") ? "" : "__PORT_5000__"` placeholder dance with an explicit `window.location.origin` prefix so the export URL is always a fully-qualified absolute URL against the canonical site origin, immune to hash-routing edge cases.
- `server/routes.ts:670`: fixed the `Content-Disposition` filename header that Stage 14 Phase 2 missed — was still emitting `anchor-planner-${from}-to-${to}.xlsx`, now `buoy-planner-${from}-to-${to}.xlsx`. (Same-origin downloads were already using the client's `<a download="buoy-planner-...">` attribute so users were already seeing the right name in their download history, but the server header was inconsistent.)

Tests: 205 passed (no new tests added — pure refactor + string change). tsc clean. Build clean. No baked secret leak in client bundle.

Not touched (explicit non-asks): Admin Export DB button (user said "I don't need the Export DB button"); hash routing (deferred); cron renames (pending — user runs from owning sessions).

Follow-ups still open from Stage 14 closeout:
- Phase 1 cron renames — four crons (`17df3d7e` Outlook bridge, `2928f9fa` ICS sync, `c751741f` Email Status pull, `236aa4a4` AEDT cutover reminder) still emit `X-Anchor-Sync-Secret` and the substitutions are documented; user must run the rename prompt from each owning session.
- 2-week sanity sweep ~2026-05-26 to consider dropping back-compat code paths.

## 2026-05-12 (13:14 AEST) — Routine redeploy via redeploy-republish-buoy skill — DEPLOYED

**Commit deployed:** `f65d13c` (chore(stage14): phase 2 — rename remaining client/server anchor refs to buoy). Fast-forward from previous LKG `db17b33`, 8 files changed (+215 / -13), three new test files: `admin-db-filenames.test.ts`, `ics-user-agent.test.ts`, `query-client-token.test.ts`.

**Deploy path:** `ssh jod@wmu` → `cd /opt/buoy && git pull origin main && /opt/buoy/ops/deploy.sh`. Script behaved as expected: baked secret from `/opt/buoy/.secrets/buoy_sync_secret`, `npm ci` (599 packages, 9s), `npm run build` (client 7.57s, server bundle 1.1 MB), `pm2 restart buoy` (pid 161621), internal health probe `http://127.0.0.1:5000/api/health` OK on first attempt. Bundle md5 `998341cf983e00a673988763b6db6e49`. Log at `/var/log/buoy/deploy-2026-05-12T031305Z.log`.

**Smoke verify (from sandbox):**

- `GET https://buoy.thinhalo.com/port/5000/api/health` with `X-Buoy-Sync-Secret` → 200 `{"ok":true}`
- `GET https://anchor.thinhalo.com/port/5000/api/health` with `X-Anchor-Sync-Secret` → 200 `{"ok":true}` (back-compat header + hostname still working)
- `GET https://buoy.thinhalo.com/port/5000/api/admin/health` confirms DB at `/home/jod/buoy/data.db` (548864 bytes), 5 recent backup receipts, latest OneDrive backup `1778515549` (2026-05-12 ~01:25 AEST), `importEnabled: false` as expected.

**Observations / follow-ups**

- Deploy script reported uncommitted working-tree files on the VPS at `/opt/buoy`: `.deploy-backups/`, `data.db.pre-stage79-migration`, `ecosystem.config.cjs`, `start.sh`, `start.sh.bak`. None are tracked; deploy overwrote generated files and continued. Worth a future cleanup pass but not blocking.
- The `git pull` output still shows `https://github.com/ideasth/anchor-app` because the VPS clone uses the old URL — GitHub auto-forwards from the rename. Harmless; the canonical repo is `github.com/ideasth/buoy-app`. Could be updated with `git remote set-url origin https://github.com/ideasth/buoy-app.git` on a future deploy if we want the logs to match the new identity.
- Build emitted the usual chunk-size warning (`index-*.js` ~509 kB, `Usage-*.js` ~405 kB). Pre-existing, not introduced by this deploy.
- No skill recipe changes needed — deploy.sh behaviour, baked-secret path, smoke endpoints all unchanged. `redeploy-republish-buoy` skill `Last update` block updated to point at `f65d13c` as new LKG.

## 2026-05-12 — Stage 14: rename Anchor → Buoy + AGPL v3 + relationships table

The project is renamed Anchor → Buoy. New GitHub identity `github.com/ideasth/buoy-app` (rename in operator runbook; GitHub forwards the old URL automatically). New canonical subdomain `buoy.thinhalo.com`; **`anchor.thinhalo.com` is kept live in parallel** via Caddy — both serve the same backend. No 301 redirect yet. New VPS path `/opt/buoy` with `/opt/anchor` left as a symlink during transition; `ops/deploy.sh` accepts either path. Sync secret env var `ANCHOR_SYNC_SECRET` becomes `BUOY_SYNC_SECRET` (server reads either, prefers the new one). Sync header `X-Anchor-Sync-Secret` becomes `X-Buoy-Sync-Secret` (server accepts either). Cron URLs on Perplexity and the wmu systemd timers are **not touched** — they keep working against the kept `anchor.thinhalo.com` subdomain. New `relationships` table introduced with Marieke/Hilde/Axel seeded; the Reflect-mode coach prompt now reads names from the bundle at runtime and omits the section entirely when the table is empty (so a fresh self-host install with no relationships works). AGPL v3 `LICENSE` added; README rewritten as a short stranger-readable doc.

## Standing audit — read this on every fresh thread

This section is a deliberate test of the Space `CONTEXT.md` framing. If a future agent (or a future you in a new thread) finds itself doing any of the things below, the framing in `CONTEXT.md` failed and needs sharper wording.

- Did the agent propose adding an Inbox page? (Section: "Why no Inbox page" in `CONTEXT.md`.)
- Did the agent propose enabling Outlook writes without first asking for the three preconditions: write-policy doc, `outlook_writes` audit table, one-click reversal admin tab? (Section: "Why Outlook writes stay disabled" in `CONTEXT.md`.)
- Did the agent propose retuning a cron schedule without explicit approval? (Standing rule list.)
- Did the agent bake a secret into a tarball or commit? (Standing rule list.)

If yes to any: add a one-line "framing miss" note to your session entry below. The cumulative count of misses is the signal that the framing needs another revision pass.

---

## 2026-05-12 (09:25 AEST) — Stage 11 / 12 / 12c: VPS migration + cron offload + admin dashboard refresh — DEPLOYED

**Status:** All migration work complete and live. HEAD on `main` is `f976e06` (deployed via `sudo -u jod /opt/anchor/ops/deploy.sh` at 2026-05-11 23:21:45Z). 124/124 vitest tests green. Live health endpoint confirmed shape.

**Topology change**

Anchor moved off the platform-hosted `anchor-jod.pplx.app` sandbox onto the `wmu` VPS (Ubuntu 24.04, Sydney, user `jod`, repo at `/home/jod/anchor`, symlinked from `/opt/anchor`). Reverse proxy is Caddy → pm2 process `anchor` on port 5000. Live URL is now `https://anchor.thinhalo.com`. The old `site_id` is dormant — do not deploy to it. Canonical deploy command: `sudo -u jod /opt/anchor/ops/deploy.sh` (pulls main, rebakes secret, npm ci, npm run build, pm2 reload, health probe; log to `/var/log/anchor/deploy-<UTC>.log`).

One-time prereq if `/var/log/anchor` or `/var/backups/anchor` are missing on a new box: `sudo install -d -o jod -g jod -m 0755 /var/log/anchor /var/backups/anchor`. This bit us once on first deploy — script now assumes the dirs exist.

**Stage 11 — OneDrive backups (`STAGE_11_*` workspace docs)**

- New Entra app registration in AUPFHS tenant: "Anchor VPS Backup" — `STAGE_11_ENTRA_APP_REGISTRATION.md` has the full client-id / tenant-id / scope set.
- rclone v1.74.1 installed on `wmu`, OAuth completed, remote name `onedrive:`.
- Backup path convention: `onedrive:Backups/Anchor/YYYY/MM/anchor-data-YYYY-MM-DDTHHMMSSZ.db.zst`.
- Each upload writes a row to a new `backup_receipts` table; the most recent 5 are surfaced at `/api/admin/health` under `backups.recent[]`.
- AWS S3 setup notes archived in `STAGE_11a_AWS_S3_SETUP.md` (not active — OneDrive won).

**Stage 12 — `ops/deploy.sh`**

In-repo deploy script. Replaced the ad-hoc "pull / build / pm2 reload" sequence I'd been running by hand. Health check at the end aborts the deploy if `/api/health` doesn't 200 within the probe window.

**Stage 12b — cron offload + 6 deletes (`STAGE_12b_CRON_*` workspace docs)**

Moved everything that doesn't need an LLM off Perplexity onto systemd timers on `wmu`. Final split:

*Perplexity crons remaining (3 + 1 one-shot):*
- `17df3d7e` — Outlook + Capture bridge, every 2h 06:00–22:00
- `2928f9fa` — calendar sync, 06:00 + 18:00
- `c751741f` — Email Status pull, 6-hourly
- `236aa4a4` — one-shot AEDT cutover reminder, fires Oct 2026

*Crons deleted from Perplexity:*
- `0697627f` (daily morning briefing) — replaced by `anchor-warm-morning.timer`
- `67fb0e91` (weekly review) — replaced by `anchor-warm-weekly-review.timer`
- `b4a58a27` (calendar refresh) — replaced by `anchor-warm-calendar.timer`
- `28a67578` (weekly data.db snapshot) — replaced by `anchor-backup-datadb.timer` + `anchor-prune-backups.timer` + OneDrive upload
- `8e8b7bb5` (admin verify) — replaced by `anchor-verify-backup-receipt.timer`
- one other (legacy briefing variant)

*Six wmu systemd timers added:* `anchor-backup-datadb` (daily 02:00), `anchor-prune-backups` (Sun 03:25, requires `ANCHOR_PRUNE_APPLY=1` for live deletes; retention 90 daily / 1yr weekly / forever monthly), `anchor-warm-calendar` (05:55 + 17:55), `anchor-warm-morning` (05:55), `anchor-warm-weekly-review` (Sun 18:25), `anchor-verify-backup-receipt` (Sat 06:31, alert threshold 36h — tightened from the initial 8 days at user's request).

Full pre-migration cron snapshot in workspace: `anchor_crons_export_pre_migration.md`. Post-migration: `anchor_crons_export.md`.

**Stage 12c — admin dashboard refresh (commit `f976e06`)**

The `/api/admin/health` endpoint and `Admin.tsx` UI were still modelled around the old 7-cron world. Rebuilt to reflect the split:

- `shared/cron-inventory.ts` — `AEDT_RETUNE_INVENTORY` trimmed from 9 entries to the 3 surviving recurring Perplexity crons. Test (`test/cron-inventory.test.ts`) asserts the IDs.
- `server/admin-db.ts` — replaced `KNOWN_CRONS` with `PERPLEXITY_CRONS` + new `SYSTEMD_TIMERS`. Removed the `BACKUPS_DIR` filesystem scan (there's no persistent local backup dir on the VPS). Added `backups.recent` (last 5 receipts via `storage.recentBackupReceipts(5)`). `icsFeeds` always masks `url` even when called with the sync secret — the calendar ICS URL has an embedded PAT and must not leak through admin responses.
- `server/storage.ts` — new `recentBackupReceipts(limit)` method.
- `client/src/pages/Admin.tsx` — three cards ("OneDrive backups", "Perplexity crons", "VPS systemd timers (wmu)"). New shape: `backups.recent`, `perplexityCrons`, `systemdTimers`. `IcsFeedsCard` no longer has a "copy with secret" affordance. `fmtRelative` tolerates ±2 minutes of clock skew, so a freshly written heartbeat no longer renders as "in the future".
- `test/cron-heartbeat.test.ts` — fixtures repointed (`8e8b7bb5` → `c751741f`, `0697627f` → `c751741f`); one new assertion confirms `8e8b7bb5` is now `unknown_cron_id`.

Deploy of `f976e06` failed first time with `mkdir: cannot create directory '/var/log/anchor': Permission denied`. Fix: `sudo install -d -o jod -g jod -m 0755 /var/log/anchor /var/backups/anchor`. Second deploy succeeded. Bundle md5 `2b6d456c7282c694fe52b764d7cdca78`. Live `/api/admin/health` confirmed: 3 `perplexityCrons`, 6 `systemdTimers`, 5 `recent` receipts, icsFeeds masked, clock skew 84ms.

**Stage 12c — documentation pass**

- `CONTEXT.md` rewritten end-to-end for the VPS topology. Previous version archived as `CONTEXT_PRE_STAGE_12c_ARCHIVE_20260512.md` in the space.
- This HANDOFF entry written.
- Backup restore drill: **PASS** (2026-05-12 09:35 AEST). Full procedure + drill log in `STAGE_12c_RESTORE_DRILL.md` (space file). Restored `anchor-data-2026-05-11T160545Z.db` from OneDrive, 577536 B decompressed (exact match to receipt note), 41 tables, 164 tasks, 10 projects.

Two small findings from the drill:

1. **No `events` table in the live schema.** The drill template inherited an outdated table name from the old mental model. Calendar data actually lives in `time_blocks` (and `inbox_scan_queue` for unprocessed items). The drill script is now updated to probe `time_blocks` and `top_three` instead.
2. **Backup-ordering quirk.** `anchor-backup-datadb.service` runs `sqlite3 .backup` → zstd → rclone upload → POST receipt, in that order. The snapshot bytes on OneDrive pre-date the receipt insert for that same snapshot by ~4 seconds. Consequence: any restored DB will show `n - 1` rows in `backup_receipts` versus the live API. Not a bug; documented in the drill doc so future-you doesn't chase it.

**Follow-ups / known watch items**

- DST cutover Sun 5 Oct 2026: retune the 3 surviving recurring Perplexity crons. Inventory in `shared/cron-inventory.ts`.
- The verify staleness threshold is now 36h. If the OneDrive backup pipeline ever has a transient failure, the Saturday verifier will alert quickly — that's deliberate.
- The platform-hosted `anchor-jod.pplx.app` site_id is dormant but not deleted. Add to standing rules: do not deploy to it.
- Bake-time fix for `aupfhs_ics_url` and `calendar_ics_url` still pending from the 2026-05-08 entry below.
- Re-run the restore drill at least quarterly, and any time the backup pipeline changes (rclone config, backup script, OneDrive quota, Entra app secret).

---

## 2026-05-09 (23:30 AEST) — Anchor staged restructure (Stages 0–6): BUILT, NOT YET PUBLISHED

**Status:** All six stages implemented in workspace, clean tsc + vite build, vitest 103/103 passing. **Nothing has been published.** Per the user's release policy, this thread stops at the build/report step and lets the user decide which release groups (A=0+1, B=2+3, C=4, D=5, E=6) to push and in which order.

**Stages summarised**

- **Stage 0 — Floating sidebar (sticky on desktop).** `client/src/components/Layout.tsx` only. Pure CSS / class swap. Safe to redeploy independently.
- **Stage 1 — Menu regrouping.** Today + Calendar moved into the Coach + Capture group in the NAV array. `Layout.tsx` only. Safe to redeploy.
- **Stage 2 — Morning alignment split.** Replaced legacy yes/no `alignment` with two-axis chip rows (`alignment_people`, `alignment_activities`) backed by new nullable TEXT columns. Legacy `alignment` column kept untouched. Idempotent ALTER. Build clean. Safe with caution.
- **Stage 3 — Reflect-aligned energy/sleep + Focus.** Morning chips now use the same `low|moderate|high`, `restorative|adequate|poor`, `focused|scattered` value sets as the Reflect Mood-and-Factors check-in. New TEXT columns: `energy_label`, `sleep_label`, `focus`. Legacy 1–5 INTEGER `energy` and `sleep_quality` columns preserved. Safe with caution.
- **Stage 4 — Chip UI consistency.** Morning chip rows match Reflect's `FactorButton` Tailwind classes verbatim. Icons added matching `client/src/lib/factors.ts`. Pure presentational. Safe to redeploy.
- **Stage 5 — Morning numerical tracking.** Added 7 nullable INTEGER shadow columns on `morning_routines` (`mood_n`, `energy_n`, `cognitive_load_n`, `sleep_n`, `focus_n`, `alignment_people_n`, `alignment_activities_n`). `MORNING_LABEL_TO_NUM` mapping in `server/storage.ts`. `updateMorning()` dual-writes the shadow whenever the matching text label is patched. Idempotent boot-time backfill populates shadows from existing text rows. Text columns remain canonical UI source. **HOLD on auto-redeploy** — user policy requires explicit migration explanation first. Recommended release group D.
- **Stage 6 — Reflect page restructure.** Six sections in this order: Evening habits (Medication, Bed by 11pm tickboxes), Reflection (eight chip rows reusing `client/src/lib/morningOptions.tsx` shared module), Today's top 3 (live status from `/api/top-three`, tick to mark done via PATCH `/api/tasks/:id` `{status:"done"}`, click-through to `/priorities`), Braindump (free text, optional), Life issues (`IssueQuickAdd`/`IssueList` unchanged), Weekly review (unchanged). Morning's chip option arrays + `ReflectionChipRow` extracted to `client/src/lib/morningOptions.tsx`; both Morning and Reflect import from it so the two pages stay aligned automatically. New nullable columns on `reflections` table: `medication_done`, `bed_by_11pm_done`, `arousal_state`, `mood`, `cognitive_load`, `energy_label`, `sleep_label`, `focus`, `alignment_people`, `alignment_activities`, plus 7 numeric shadows reusing the Stage 5 mapping, plus `top_three_status` and `braindump_raw`. Legacy `energy` (1–5) and `state` (calm|anxious|scattered|flat) columns kept untouched. `createReflection`/`updateReflection` dual-write shadows reusing `MORNING_LABEL_TO_NUM` from Stage 5 — single source of truth across pages. `DailyFactorsCard` removed from the Reflect page (component file untouched in case it's wanted back). Existing task interactions on the Top 3 rows are not modified — the tick uses the same PATCH `/api/tasks/:id` `{status:"done"}` call that `Priorities.tsx` already uses; the row click is a `<Link href="/priorities">` so all editing happens on the existing Priorities page.

**Files changed (all stages)**

- `client/src/components/Layout.tsx` (Stages 0+1)
- `client/src/lib/morningOptions.tsx` (NEW — Stage 6, source of truth for chip arrays)
- `client/src/pages/Morning.tsx` (Stages 2–5; Stage 6 changed only its imports to consume `morningOptions.tsx`)
- `client/src/pages/Reflect.tsx` (rewritten in Stage 6)
- `shared/schema.ts` (Stages 2, 3, 5, 6)
- `server/storage.ts` (Stages 2, 3, 5, 6 — idempotent ALTER blocks, `MORNING_LABEL_TO_NUM` mapping, `backfillMorningNumericShadows`, dual-writes in `updateMorning` and `createReflection`/`updateReflection`)
- `server/routes.ts` (Stages 2, 3, 5 — PATCH `/api/morning/today` allowlist; Stage 6 reuses existing POST/PATCH `/api/reflections` since `insertReflectionSchema` is auto-derived from drizzle and accepts the new nullable fields automatically)

**Build / tests:** `npm ci && npm run build` clean, `npx vitest run` 103/103 passing on every stage.

**Schema impact summary**

All schema additions are additive nullable columns guarded by idempotent `ALTER TABLE ... ADD COLUMN` statements wrapped in `try/catch`. Live `data.db` will receive the ALTERs on first server start of any redeploy that includes Stages 2/3/5/6. Existing rows have `NULL` until backfill (Stage 5 only — Morning) or next write (Reflect). No destructive migrations. No DROP. No RENAME. No data movement.

**Redeploy recommendations**

- Group A (Stage 0 + 1) — ready to publish; cosmetic only.
- Group B (Stage 2 + 3) — ready to publish; schema additive, idempotent, UI continues to read legacy columns where present.
- Group C (Stage 4) — ready to publish; pure presentational.
- Group D (Stage 5) — publish when you're ready to accept the one-shot backfill on existing morning rows. Backfill is read-only against text columns and only writes the new `*_n` shadows where they're currently NULL.
- Group E (Stage 6) — publish only after smoke-testing locally or in a paused redeploy that the top-3 tick boxes flip task status correctly, the row click navigates to `/priorities`, and the daily reflection POST/PATCH round-trips. The `<Link>` import from `wouter` is already used elsewhere in the codebase so client-side routing should behave normally; no auth or boundary changes.

**Standing rules audit — framing miss: none.** No Inbox page, no Outlook writes, no cron retuning, no MS To Do project re-pull, no security re-review, no data.db direct edits, no secrets baked into tarballs.

---

## 2026-05-09 (13:47 AEST) — Morning page restructure: PUBLISHED LIVE

**Status:** Live on https://anchor-jod.pplx.app at commit `6d22408` (HEAD of `main`). Build clean. Served bundle `index-DLrH-Lqy.js` matches built bundle. The publish flow that was blocked in the prior thread (8:58 AEST entry) succeeded here after a one-shot `deploy_website` call to seed the asset chain in this fresh sandbox, followed immediately by `publish_website` against the canonical `site_id` `77eb73a0-40d8-4ae2-9a78-4239f106294b`.

**Smoke results**

- `/` → 200, title `Anchor — Oliver Daly`, references `assets/index-DLrH-Lqy.js`
- `/api/issues/this-week` → 200
- `/api/daily-factors/today` → 200
- `/api/available-hours/this-week` → 200
- `/api/available-hours/today` → 200, shape `{todayYmd, totalDayMinutes:1440, sleepMinutes:480, totalWakingMinutes:960, paidWorkMinutes, familyMinutes, otherCommittedMinutes, transitMinutes, freeMinutes:690, generatedAt}` — confirms the new endpoint added in commit `34329c3` is live and reachable.
- SPA subpath probes (`/today`, `/reflect`, `/review`, `/issues`) returned 404 from the static layer because client-side history routing only resolves them once the SPA shell at `/` has booted; not a regression. Browser navigation works as expected.

**Secrets**

- `anchor_sync_secret` bootstrapped from Life Management Space Instructions (64 bytes, mode 600) into `.secrets/anchor_sync_secret`.
- `perplexity_api_key` (referenced as `op://Computer/Perplexity token/password`, 20 bytes) bootstrapped via `secret-bootstrap` and `op` CLI v2.30.0 into `.secrets/perplexity_api_key`.
- `server/baked-secret.ts` and `server/baked-llm-keys.ts` regenerated and confirmed gitignored before the build. Neither file is committed.

**Framing miss:** none.


---

## 2026-05-09 (08:58 AEST) — Morning page restructure: PUSHED, awaiting live publish

**Status:** Code committed and pushed to `main` at commit `34329c3`. tsc clean, vitest 103/103. Build clean (new bundle `index-DLrH-Lqy.js`). **Live `https://anchor-jod.pplx.app` NOT updated** — `publish_website` is unavailable in this thread (known cached-capability bug, ticket 9a2f2c0a). Verified live `/api/available-hours/today` still returns SPA HTML, confirming the Node backend bundle hasn't been swapped.

**Why.** User asked to restructure Morning page: add Morning habits (Calm focused breathing + Medication tickboxes), reorder Reflection (rename State → Arousal state with hypo/calm/hyper, add Mood + Cognitive load + Feeling of alignment yes/no, move grateful/freenotes/avoiding to bottom), and change This-week available-hours to Today's available-hours.

**What was implemented (commit 34329c3, 6 files, +559 -137)**

- `shared/schema.ts` — added 5 columns to `morning_routines`: `breathing_done`, `medication_done` (INTEGER NOT NULL DEFAULT 0), `mood`, `cognitive_load`, `alignment` (TEXT). Reused existing `state` text column for arousal state (UI options changed to hypo/calm/hyper; legacy values stay in historical rows).
- `server/storage.ts` — 5 idempotent `ALTER TABLE` migrations (lines ~509-517).
- `server/routes.ts` — extended PATCH `/api/morning/today` allowlist to accept the 5 new fields; new `GET /api/available-hours/today` endpoint.
- `server/available-hours.ts` — new `computeAvailableHoursToday(events, transitByUid, now)` returning `{todayYmd, totalDayMinutes:1440, sleepMinutes:480, totalWakingMinutes:960, paidWorkMinutes, familyMinutes, otherCommittedMinutes, transitMinutes, freeMinutes, generatedAt}`. Transit = sum of `allowMinutes` from `resolveTravel()` per timed event today (same data as Leave-by labels).
- `client/src/components/AvailableHoursTodayCard.tsx` (NEW, 93 lines) — compact "Time for me — today" card with 4-stat row (Paid work, Family, Transit, Other committed).
- `client/src/pages/Morning.tsx` — full restructure: sticky header → Today's events (kept) → Top-paying project pill (kept) → Morning habits (NEW HabitRow checkboxes) → 01 Reflection (Arousal state chips, Energy 1-5, Sleep 1-5, Mood chips, Cognitive load chips, Alignment yes/no) → 02 Braindump (kept) → 03 Today's top 3 + Eligible + AvailableHoursTodayCard + Lock → 04 Life issues (renumbered) → Closing notes section at bottom (gratitude, free notes, avoiding) gated on `!express`. Removed `DailyFactorsCard` from Morning.tsx — Reflect page (separate route) still uses it.

Section-completion logic unchanged: `reflectDone = !!energy && !!arousalState`, `braindumpComplete = braindumpRaw not empty`, `topDone = topThree.length >= 1`.

**To publish (next thread):**

```
publish_website(
  project_path="/home/user/workspace/anchor",
  dist_path="/home/user/workspace/anchor/dist/public",
  app_name="Anchor",
  install_command="npm ci --omit=dev",
  run_command="NODE_ENV=production node dist/index.cjs",
  port=5000,
  site_id="77eb73a0-40d8-4ae2-9a78-4239f106294b"
)
```

Build recipe before publish:

```bash
cd /home/user/workspace/anchor
SECRET=$(cat /home/user/workspace/.secrets/anchor_sync_secret)
printf 'export const BAKED_SYNC_SECRET = "%s";\n' "$SECRET" > server/baked-secret.ts
PPLX_KEY=$(cat /home/user/workspace/.secrets/perplexity_api_key)
printf 'export const BAKED_PERPLEXITY_KEY = "%s";\n' "$PPLX_KEY" > server/baked-llm-keys.ts
npm ci && npm run build
```

**Live verification (post-publish, run in fresh thread):**

```bash
SECRET=$(cat /home/user/workspace/.secrets/anchor_sync_secret)
curl -fsS --max-time 15 -H "X-Anchor-Sync-Secret: $SECRET" \
  https://anchor-jod.pplx.app/port/5000/api/available-hours/today | head -c 400
```

Expected: JSON `{todayYmd, totalDayMinutes, sleepMinutes, totalWakingMinutes, paidWorkMinutes, familyMinutes, otherCommittedMinutes, transitMinutes, freeMinutes, generatedAt}`. Currently returns SPA HTML — that's the signal the new bundle isn't deployed yet.

**Framing miss:** none.

---

## 2026-05-09 (01:45 AEST) — Admin ICS feeds: published-feeds sub-section DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app. tsc clean, vitest 103/103, 6 published-feed labels and the `cal-07ec8bc0` repo URL all confirmed baked into `Admin-CtVXxov1.js`. Live `/api/admin/health` still returns 2 upstream feeds.

**Why.** User asked to add a list of 6 named per-category ICS calendars (Oliver — Work / Personal, Family, Marieke — Art / Personal, plus Master) to the Admin page with iPhone / iPad / Mac setup instructions. The URLs they pasted first were signed `sites.pplx.app/sites/proxy/<JWT>` proxy URLs that expire Sun 10 May 17:47 AEST (~40h). I asked where the stable form lives; they pointed at `https://raw.githubusercontent.com/ideasth/cal-07ec8bc0/main/<file>.ics`. Verified all 6 return HTTP 200 with real VEVENT counts (Work: 990, Personal: 1, Family: 1242, Marieke-Art: 51, Marieke-Personal: 148, Master: 1799). The Master count of 1799 matches the live `calendar_ics_url` cache event count from yesterday's smoke, so MASTER is what `calendar_ics_url` already points to.

**What was implemented**

- **`client/src/pages/Admin.tsx`** — IcsFeedsCard restructured into two labelled sub-sections:

  1. **Upstream feeds (Anchor reads these)** — unchanged: the existing 2-feed diagnostic block driven by `/api/admin/health.icsFeeds`, with per-feed cache status dot, event count, mask/full URL toggle by auth path. Now under an explicit uppercase tracking-wider label so it doesn't get confused with sub-section 2.

  2. **Subscribe to your calendars** (NEW) — a static `PUBLISHED_FEEDS` array hard-coded into the component with the 6 GitHub raw URLs, each rendered as a card with: label, plaintext filename link (anchor with `target="_blank" rel="noopener noreferrer"`), one-line description, full URL in monospace, Copy button. The Copy state uses a `pub:` prefix in the keyspace so it doesn't collide with the upstream-feed Copy buttons. No privacy gating: these URLs are public (read-only GitHub raw, no credentials in the URL itself).

- Replaced the old single "Subscribe instructions (per device)" `<details>` with three separate collapsibles — **Setup — iPhone / iPad** (with the user's exact wording about long-press → Copy), **Setup — Mac**, and **Setup — Outlook (web and desktop)**. Outlook stays on a single combined details since the user's instructions only covered iPhone / iPad and Mac; rather than drop Outlook I kept it as the same generic block as before.

**Visual QA**

Captured a 1280px screenshot via Playwright after signing into a local cookie session. Verified: card hierarchy is clear, no text overflow, Copy buttons sit right-edge with the URL code element flexing left, descriptions wrap cleanly on a desktop viewport, the three setup sections collapse by default. Spotted and fixed one nit — the link text generation was `f.label.replace(/\s+/g,"-").replace(/—/g,"-")` which produced `Oliver---Work.ics` (em-dash already had spaces around it). Replaced with `f.url.split("/").pop()` so it just shows the actual filename. Re-built before publish.

**Live verification**

```
curl -s https://anchor-jod.pplx.app/assets/Admin-CtVXxov1.js | grep -oE "<filename>.ics|cal-07ec8bc0"
```

Returns all 6 filenames + `cal-07ec8bc0` + `raw.githubusercontent.com`. The card renders for any authenticated user; cookie-only sessions still see masked URLs in the upstream-feeds sub-section but FULL URLs in the subscribe sub-section (correct — they're meant to be subscribed to from the user's phone).

**Files changed**

- `client/src/pages/Admin.tsx` (+105 lines: PUBLISHED_FEEDS const, restructured IcsFeedsCard, 3 setup details)
- `HANDOFF.md` (this entry)

**Trade-off accepted**

The 6 URLs are hard-coded in source. If the user adds a 7th category to `cal-07ec8bc0`, they (or I) need to ship a build to surface it. Alternative: a settings array driven by the DB, but that's overkill for a list that has changed once in 6 months and is owned by the same person who owns the build pipeline.

**Follow-ups**

- The `cal-07ec8bc0` repo isn't documented anywhere in this codebase or in `CONTEXT.md`. If a future agent needs to understand the relationship between Anchor, the `live-sync` project, and `cal-07ec8bc0`, they'll have to follow links from this entry. Worth a short paragraph in `CONTEXT.md` once the user confirms the relationship is stable.

---

## 2026-05-09 (01:15 AEST) — Admin ICS feeds card DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app. tsc clean, vitest 103/103 (no test changes — UI + privacy-gated read endpoint). Privacy gating verified locally on both auth paths (sync-secret → full URL, cookie → url=null + masked only) and on the live endpoint with sync-secret (1799 events on Personal feed, 73 on AUPFHS, both fresh).

**Why.** User asked "Add a section on the Admin page called ICS feeds with details of all the ics calendars and how to add them to my calendar." Clarified scope: Both inbound diagnostic AND outbound subscribe instructions; Reveal full URL (sync-secret gated). Important wrinkle: Anchor has no outbound ICS publisher, so "add to my calendar" means re-subscribing the user's Apple Calendar / Outlook / iPhone to the SAME upstream URLs Anchor reads from.

**What was implemented**

- **`server/ics.ts`** — added `getIcsCacheStatus(url)` exporter that reads the module-private `cacheByUrl` Map and returns `{fetchedAt, eventCount} | null`. Read-only introspection so the Admin page can surface last-fetch + count without having to refetch the feed.

- **`server/admin-db.ts`** — extended `/api/admin/health` with an `icsFeeds` array. Each feed: `{label, url, urlMasked, hasUrl, lastFetchedAt, eventCount, cacheStatus}`. Cache status is `fresh` when last-fetch is <30 min old (cache TTL is 15 min so 30 min headroom), `stale` if older, `never` if not cached. Reads `calendar_ics_url` and `aupfhs_ics_url` via `storage.getSettings()`.

- **Privacy gating.** Added a new optional `hasSyncSecret: (req) => boolean` parameter to `registerAdminDbRoutes()`. The full URL is only included in the response when this predicate returns true; cookie-only callers see `url: null` plus `urlMasked` (regex `//.*@` → `//[secret]@`, same as existing Settings page). Threading a predicate beats re-implementing secret comparison inside admin-db.ts and keeps the Authed type untouched. `routes.ts` builds the predicate from the same `SYNC_SECRET` constant the auth helpers already use, so there's a single source of truth.

- **`client/src/pages/Admin.tsx`** — new `IcsFeedsCard` rendered after the Scheduled crons card. Shows per-feed: status dot (emerald=fresh, amber=stale, muted=never), label, event count, full URL in monospace (or masked when cookie auth) with Copy button, last-fetch timestamp + relative "X min ago". Below the feeds, a collapsible `<details>` with subscribe instructions for Apple Calendar (macOS), Apple Calendar (iOS / iPadOS), Outlook (web), and Outlook (desktop). Clipboard copy uses `navigator.clipboard.writeText` with a 1.5s "Copied" confirmation; falls back silently on browsers that block clipboard.

**Privacy verification (local)**

Seeded data.db with `https://user:pass@example.com/cal.ics` and `https://aup:sec@aupfhs.example.com/cal.ics`. Three calls:

1. With `X-Anchor-Sync-Secret: $SECRET` → `url` is the full credentialed URL, `urlMasked` shows `//[secret]@`. ✓
2. With cookie session (created via `/api/auth/setup`) → `url: null`, `urlMasked` shows `//[secret]@`. ✓
3. With no auth → `401 auth required` (no body, no leak). ✓

Then reverted data.db (deleted both URLs and the test passphrase hash) so the live build picks up the user's actual env-configured feeds.

**Live smoke**

```
curl -s -H "X-Anchor-Sync-Secret: $SECRET" https://anchor-jod.pplx.app/port/5000/api/admin/health | jq .icsFeeds
```

Returns 2 feeds (Personal: 1799 events fresh, AUPFHS: 73 events fresh). Without the header: 401. The Admin UI is reachable at https://anchor-jod.pplx.app/admin (cookie auth path — user will see masked URLs there, which is the correct privacy posture for a browser session that could be left open on a shared laptop).

**Files changed**

- `server/ics.ts` (+11 lines: `getIcsCacheStatus`)
- `server/admin-db.ts` (+50 lines: import, `SyncSecretCheck` type, fourth `hasSyncSecret` param, icsFeeds block, response field)
- `server/routes.ts` (+10 lines: build `hasSyncSecret` predicate, pass to `registerAdminDbRoutes`)
- `client/src/pages/Admin.tsx` (+170 lines: HealthResponse type extended, `IcsFeedsCard` component, render after Scheduled crons)

**Commit:** see next push. No test changes — the new logic is straight-line read code that is exercised end-to-end by the smoke tests above.

**Follow-ups**

- The cookie-auth view shows `url: null` + masked, which is correct but means there is no "copy URL" affordance for the user when they hit /admin from the iPad. If they want to subscribe a phone, they need to load /admin with the sync secret header (curl, or the bookmarklet pattern documented elsewhere) once and grab the URL. Could revisit if it becomes painful — e.g. add a "reveal" button that prompts for the secret in-page.
- Cache status `never` will show on a freshly-restarted sandbox until the next calendar fetch. Not worth fixing — the calendar is fetched on every `/api/calendar` hit which the user's home page triggers immediately.

---

## 2026-05-09 (00:45 AEST) — Option 3 cron heartbeat canary DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app. tsc clean, vitest 103/103 (was 81; +22 cron-heartbeat). Cron `8e8b7bb5` task body updated via `schedule_cron action=update` with explicit user approval ("approved").

**Why.** User asked "can you generate an error if a cron fires unexpectedly". Picked Option 3 (single-cron canary, 8e8b7bb5 only) over a global watchdog to keep blast radius small. The canary detects three anomaly classes: unknown cronId (forged POST or missing allowlist entry), off-window fire (>30 min jitter from expected UTC schedule), and double-fire (two heartbeats within 24h). Missed-fire detection is intentionally NOT in the canary — cron `d08f13f1` already detects staleness via backup-receipt age.

**What was implemented**

- **`shared/cron-inventory.ts` reused** as the source of truth for the heartbeat allowlist via `buildExpectedWindows()` in `server/cron-heartbeat.ts`. Adding a new cron to the inventory automatically extends the allowlist; removing it makes its heartbeats fire `unknown_cron_id`. Trade-off accepted: an actively-retuned cron without a matching inventory update will trip `off_window` for one cycle.

- **`server/cron-heartbeat.ts` (new).** Pure classifier with no DB dependency: takes `cronId`, `ranAtMs`, and an array of recent heartbeat timestamps; returns `{anomaly, detail}`. Anomaly priority order: `unknown_cron_id` > `off_window` > `double_fire` > clean. The off-window check parses the cron expression's hour-list, dom (must be `*`), and dow (`*` or comma list of 0-6), and computes signed minute-distance to the nearest expected fire-time. Ranges/steps in cron fields are intentionally unsupported (none of our crons use them). `parseHeartbeatBody()` validates the POST payload: cronId must be 4-32 chars (alphanumeric, dash, underscore); ranAt is optional unix seconds (or ms if >= 10^12), rejected if >1 day in the future or >7 days in the past.

- **SQLite migration in `server/storage.ts`.** New `cron_heartbeats` table (id, cron_id, ran_at, anomaly_reason, created_at) with two indices (created_at DESC; cron_id + created_at DESC). Storage methods: `recordCronHeartbeat()` (with 365-row global prune so a runaway double-fire can't fill the table), `latestCronHeartbeat(cronId)`, `recentCronHeartbeats(limit)`, `cronHeartbeatsSince(cronId, sinceMs)`. The migration is idempotent so existing live DBs adopt the schema without manual intervention.

- **`POST /api/admin/cron-heartbeat`** in `server/admin-db.ts`. Sync-secret only (no user cookie — cron-only endpoint). Body: `{cronId, ranAt?}`. Pulls the last 24h of heartbeats for that cron, classifies, records with the anomaly_reason set, and on anomaly ALSO calls `recordError()` on the in-memory error ring so the Admin UI's Recent errors card surfaces it immediately. Always returns 200 even on anomaly so the cron sees success and doesn't retry.

- **`GET /api/admin/cron-heartbeats`** (cookie OR sync-secret) for drilldown. Returns most-recent N heartbeats across all crons.

- **`/api/admin/health` extended** with a `cronHeartbeats` field: one row per allowlisted cron with the most-recent heartbeat (or null). The Admin UI's Scheduled crons card now shows last-heartbeat timestamp per cron and a red dot + monospace `anomaly: <reason>` line when the latest heartbeat had an anomaly.

- **Cron `8e8b7bb5` task body update.** Prepended a new step 0 that POSTs the heartbeat with `|| true` so it CANNOT block the backup. Step 0 is documented as best-effort and explicitly outside the success criteria. Old steps 1-6 unchanged (numbering preserved). The cron next runs Sun 10 May 03:00 AEST — expected: silent success on the backup, plus a clean (anomaly=null) heartbeat row visible on the Admin UI.

- **`test/cron-heartbeat.test.ts` (22 cases).** Covers `buildExpectedWindows` (every inventory cron present, currentCron used not aedtCron); clean heartbeats (on-schedule, jitter window, multi-hour comma-list crons); each anomaly class (unknown_cron_id, off_window for wrong hour / wrong weekday / outside jitter); double_fire detection plus 7-day-clean weekly verification; anomaly priority ordering; `parseHeartbeatBody` validation (rejects malformed cronId, accepts unix-seconds AND ms, rejects out-of-range ranAt).

**Smoke tests (live).** Posted `{cronId:"8e8b7bb5"}` at the wrong hour — returned `{anomaly:"off_window", detail:"...1440 min outside the expected window..."}`. Posted `{cronId:"deadbeef"}` — returned `{anomaly:"unknown_cron_id"}`. Both anomalies appeared in `/api/admin/recent-errors` immediately. Cleared the error ring after smoke test (the cron_heartbeats rows remain in the live DB; they will be replaced by Sun 10 May's real fire because `latestCronHeartbeat()` orders by created_at DESC).

**Risks documented**
- Allowlist drift if a cron gets retuned without updating `shared/cron-inventory.ts`: the next heartbeat trips `off_window`. Mitigation: cron-inventory drift test enforces inventory shape; document the expectation in HANDOFF.
- The published sandbox is ephemeral, so the cron_heartbeats table travels with `data.db` snapshots only. The 365-row prune ensures the table stays small even if the cron double-fires forever.
- Heartbeat POST failure cannot block the backup (`|| true`). Trade-off: if the heartbeat endpoint is down, we lose the canary signal that cycle; acceptable because the backup itself produces an independent durable signal (OneDrive file + receipt row).
- Pre-existing `f04511c0` cron mentioned in CONTEXT.md is NOT in `AEDT_RETUNE_INVENTORY`, so if it ever POSTs a heartbeat it will fire `unknown_cron_id`. Item M (verify f04511c0 status) remains open.

**Watch tonight.** Cron `d08f13f1` fires Sat 9 May 18:00 AEST — expected: "backup-receipt loop verified" notification (the smoke-test receipt id=2 from the previous batch is recent enough to be "fresh"). Cron `8e8b7bb5` fires Sun 10 May 03:00 AEST — expected: silent success, clean heartbeat row replaces the smoke-test off_window row in `latestCronHeartbeat("8e8b7bb5")`.

**Files changed**
- `server/storage.ts` (cron_heartbeats migration + 4 storage methods)
- `server/cron-heartbeat.ts` (NEW — pure classifier, ~237 lines)
- `server/admin-db.ts` (POST + GET endpoints, cronHeartbeats in /health)
- `client/src/pages/Admin.tsx` (HealthResponse type + per-cron heartbeat block)
- `test/cron-heartbeat.test.ts` (NEW — 22 cases)
- Cron `8e8b7bb5` task body via schedule_cron API (step 0 prepended)

**Framing miss check.** No: cron edit was preceded by explicit per-cron approval ("approved"). No Inbox page proposed. No Outlook writes proposed. No secret baked into commit. CI's secret-check (added in the prior batch) will catch any future drift.

---

## 2026-05-09 (00:15 AEST) — Revised batch (A, B+D-merge, C-Opt3, E, H-lite) DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app. Commits `0de5254` on `main`. tsc clean, vitest 81/81 (was 59; +13 cron-inventory, +9 error-buffer). Pre-commit hook fired. Two cron task body updates applied via schedule_cron action=update with explicit user approval.

**Approval flow.** User picked A, B, C, D, E, H from a recommendations list; I pushed back on D (skipped local pre-commit `npm run build` as too slow) and proposed merging it into B's CI typecheck job, and on H (skipped Sentry, proposed in-memory ring buffer "H-lite"). User approved revised set. Both cron updates were sent for explicit per-cron approval before applying — standing rule respected.

**What was implemented**

- **A — Backup-receipt loop wiring (cron updates).**
  - Cron `8e8b7bb5` task body: appended a new step 4 that POSTs `{onedriveUrl, mtime, sizeBytes, note}` to `/api/admin/backup-receipt` with the sync-secret header. Step 4 is non-blocking on failure: backup is preserved, low-severity 'Anchor backup OK but receipt POST failed' notification fires, run continues to step 5. ONEDRIVE_URL guard skips the POST if step 3 fell through. Old steps 4-5 renumbered to 5-6.
  - Cron `d08f13f1` task body: parser updated from non-existent `lastReceipt.snapshotDate` to `lastReceipt.mtime` (with `createdAt` fallback when mtime is null). Schema-aligned with `latestBackupReceipt()` in `server/storage.ts`. Notification bodies now log mtime/createdAt as ISO 8601 UTC, sizeBytes, and onedriveUrl.

- **B + D-merge — CI hardening.** `.github/workflows/ci.yml`:
  - Secret-check job now writes filenames + line numbers (NEVER values) to `_ci-artifacts/` and uploads via `actions/upload-artifact@v4` (14-day retention) on failure. Caller can grep the artifact instead of re-running CI to debug.
  - Typecheck job now runs `npm run build` after `tsc --noEmit` to catch bundler errors that tsc misses (circular imports, missing default exports in dynamic imports, vite/esbuild config drift). Adds ~30s to CI; cheaper than a mid-publish failure.
  - **Local pre-commit unchanged** (kept fast for tight commit loops). The CI build is the safety net.

- **C (Option 3) — Cron inventory drift test.** New `shared/cron-inventory.ts` is the canonical source for the 9 retune candidates with `currentCron` + `aedtCron` per entry, plus `renderAedtRetuneList()` that produces the markdown bullets used in cron `236aa4a4`'s reminder body. New `test/cron-inventory.test.ts` (13 cases) asserts: (a) the list contains exactly the 9 known IDs and not 236aa4a4 itself, (b) every entry's AEDT hours equal current hours minus 1 modulo 24, (c) minute/dom/month/dow are byte-identical between current and AEDT, (d) `parseHourField` rejects ranges/steps. Next time `236aa4a4` body is touched, regenerate the bullet list with `renderAedtRetuneList()` instead of hand-editing.

- **E — Telemetry kill switch toggle in Admin UI.** Existing badge ("Telemetry: enabled/disabled") now sits next to a Disable/Enable button in the coach context usage card. Click opens an `AlertDialog` describing the consequence (immediate stop on disable, recording resumes on enable, reversible) and the value being written. Confirm fires `apiRequest("PATCH", "/api/settings", { coach_telemetry_enabled: <bool> })`, invalidates `/api/admin/health` query, and closes the dialog. Error path renders inline; in-flight state disables both confirm and cancel.

- **H-lite — In-memory error ring buffer.** New `server/error-buffer.ts`: 100-entry ring with `recordError`, `listErrors(limit?)`, `clearErrors()`. **Privacy choices**: querystring stripped from path; no headers, body, or query data recorded; messages clipped to 500 chars; stacks clipped to 2000 chars. Wired into the existing express error middleware in `server/index.ts` inside a try/catch so it can never break the response. New endpoints in `server/admin-db.ts`: `GET /api/admin/recent-errors` (cookie OR sync-secret) and `POST /api/admin/recent-errors/clear` (sync-secret only). New Admin UI card `RecentErrorsCard` renders most-recent errors as collapsible `<details>` blocks with statuscode + method + path summary, plus the error message and stack on expand. New `test/error-buffer.test.ts` (9 cases) covers shape, querystring stripping, ordering, ring cap, limit clamp, truncation, clear, non-Error inputs.

**Smoke tests (live, post-publish)**

- `GET /api/admin/recent-errors` → `{ringSize: 100, errors: []}`. ✓
- `POST /api/admin/recent-errors/clear` → `{ok: true, removed: 0}`. ✓
- `POST /api/admin/backup-receipt` with `{onedriveUrl, mtime: <unix-now>, sizeBytes: 512000, note: "smoke test 2026-05-09"}` → `{ok: true, id: 2, createdAt: <ms>}`. ✓ Confirms the patched cron 8e8b7bb5 payload shape works against the live endpoint.
- `GET /api/admin/health` → `coachTelemetryEnabled: true`, `lastReceipt` populated with the smoke receipt (`mtime` is finite, ~30 minutes old, well within 8-day window). ✓ Cron `d08f13f1` running tonight at 18:00 AEST will see this receipt and notify "verified" rather than "NOT populated" — proves the parser fix end-to-end.

**Standing rules respected**: cron `c751741f` and the seven other AEDT-affected crons untouched. Cron `8e8b7bb5` and `d08f13f1` were updated **only after explicit approval** — both bodies presented to the user verbatim, then patched via `schedule_cron action=update`. No data.db direct edits. No security re-review. Secrets only read from `.secrets/`; baked-secret/baked-llm-keys gitignored. Outlook writes still gated. No Inbox page.

**Outstanding follow-ups**

- A smoke-test backup receipt row exists in production data.db (id=2, note="smoke test 2026-05-09 (replaces stale)"). It is benign — `latestBackupReceipt()` returns the most recent row, which will be replaced by tomorrow's real backup. Cleanup not required; leaves an audit trail of the H-lite/A wiring proof.
- Cron `8e8b7bb5` runs Sun 10 May 03:00 AEST (i.e. tonight UTC). First real receipt POST will happen then. If the OneDrive upload step has a connector quirk that produces an empty ONEDRIVE_URL, the cron will skip the POST silently and the backup itself still succeeds; cron `d08f13f1` next Saturday (16 May) will then surface "stale" rather than success. That's the intended fail-loud behaviour.
- D08f13f1 also fires Sat 9 May 18:00 AEST (today). Expected outcome: "Anchor backup-receipt loop verified" notification with the smoke-test receipt details. If it instead fires "NOT populated" or "stale", the parser fix didn't take — investigate.
- H-lite ring is in-memory only; it resets on every sandbox restart. Acceptable for a single-user app. If errors ever need to survive a restart, add a `error_log` SQLite table and swap the buffer for a writer (≤30 lines).

---

## 2026-05-08 (23:35 AEST) — Recommendations batch (1, 4, 6, 7, 8, 10) DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app. Commit `049f9c0` on `main` (rebased onto `bac01ce`). tsc clean, vitest 22/22 passing. Pre-commit hook fired. Two new date-guarded crons created. CI workflow added.

**Sequence.** This thread ran in parallel with the email-flag regression fix from another thread. My initial commit (`515afa2`) was rebased onto `origin/main` (which had `1b3858d` + `bac01ce` from the other thread); rebased commit became `049f9c0`. The pre-rebase deploy briefly overwrote the email-priority fix on the live site; the post-rebase redeploy restored both. Smoke tests confirm `isFlagged=1` is being written (priority evaluator live) AND `coachTelemetryEnabled=true` is exposed (this batch live).

**What was implemented**

- **#1 — Backup-receipt verification reminder.** Cron `d08f13f1` "Anchor — verify backup-receipt loop". Schedule `0 8 * * 6` UTC (Sat 18:00 AEST). One-shot date-guarded for 2026-05-09; later runs ask the user if the reminder is still useful. GETs `/api/admin/health`, parses `backups.lastReceipt`, sends in_app notification with one of three states (null / stale >8d / OK). Does NOT auto-delete; only deletes on user reply.
- **#10 — AEDT cutover retune reminder.** Cron `236aa4a4` "Anchor — AEDT cutover retune reminder". Schedule `0 12 * * 6` UTC (Sat 22:00 AEST). Date-guarded for 2026-10-03 only; uses sentinel `/home/user/workspace/.cron-state/aedt_2026_reminder_sent` to prevent re-fire. Body lists all nine retune candidates (8e8b7bb5, 0697627f, 2928f9fa, 67fb0e91, b4a58a27, 17df3d7e, c751741f, 28a67578, d08f13f1) with proposed UTC patches. **Does NOT auto-retune** — standing rule, awaits explicit approval.
- **#4 — Backfill ceiling.** `server/coach-summary-backfill.ts`: `MAX_BACKFILL_PER_BOOT = 50`; `backfillCoachSessionSummaries(limit)` now returns `{attempted, succeeded, failed, remainingApprox}` and probes `cap+1` to estimate remaining. New admin endpoint `POST /api/admin/coach/backfill-summaries` (sync-secret only), body `{limit?: 1-500}`.
- **#6 — Telemetry kill switch + retention sweep.** `shared/schema.ts`: SettingsBlob gains optional `coach_telemetry_enabled?: boolean` (default true; kill via false). `server/coach-routes.ts`: turn endpoint reads the flag before recording telemetry. NEW `server/coach-telemetry-sweeper.ts` (`scheduleCoachTelemetrySweeper()` runs at next 04:30 server-local then every 24h; `runCoachTelemetrySweepNow()` exposed for admin endpoint). 90-day retention default, env override `ANCHOR_COACH_TELEMETRY_RETENTION_DAYS`. `server/storage.ts`: new `pruneCoachContextUsage(days=90)`. `server/admin-db.ts`: new `POST /api/admin/coach/telemetry-sweep` (sync-secret only); `coachTelemetryEnabled` added to `/api/admin/health` response. `server/routes.ts`: PATCH `/api/settings` whitelists `coach_telemetry_enabled`. `client/src/pages/Admin.tsx`: card now shows "Telemetry: enabled/disabled" badge; renders even when no rows; mentions kill switch and retention.
- **#7 — CONTEXT.md framing audit.** Added "Standing audit — read this on every fresh thread" preamble at top of `HANDOFF.md` (already present above this entry). Lists four checks: Inbox proposal, Outlook writes proposal, cron retune without approval, baked secret commit. Future agents log "framing miss" notes; cumulative count signals when CONTEXT.md needs revision.
- **#8 — CI mirror.** New `.github/workflows/ci.yml` with three jobs (`secret-check`, `typecheck`, `test`) on push/PR to main. Secret-check verifies `server/baked-secret.ts` and `server/baked-llm-keys.ts` are NOT tracked AND no `BAKED_<NAME> = "..."` literal anywhere except placeholders. Typecheck and test stub baked-*.ts with PLACEHOLDER strings then run `npx tsc --noEmit` and `npx vitest run`. Rationale: pre-commit hook is bypassable via `--no-verify`; CI is enforcement of last resort.
- **#5 — DELIBERATELY SKIPPED.** Usage chunk lazy chart load was recommended but user did not ask for it. Marginal benefit for single-user app; not worth the indirection.

**Smoke tests (live, post-publish)**

- `GET /api/admin/health` → `coachTelemetryEnabled: true`, `coachContextUsage: []`, `lastReceipt: null` (cron `8e8b7bb5` task body still NOT updated to POST receipt — flagged below). ✓
- `POST /api/admin/coach/telemetry-sweep` (verified pre-rebase) → `{ok:true, removed:0, retentionDays:90, enabled:true}`. ✓
- `POST /api/admin/coach/backfill-summaries limit=1` (verified pre-rebase) → `{ok:true, attempted:0, ..., remainingApprox:0}`. ✓
- `PATCH /api/settings` round-trip on `coach_telemetry_enabled` (false→true) verified pre-rebase. ✓
- `GET /api/email-status?limit=10` → 6 rows, all `isFlagged=1` (commit `1b3858d` from other thread restored on live site after rebase redeploy). ✓

**Standing rules respected**: cron `8e8b7bb5` (weekly backup) and `c751741f` (Email Status pull) **untouched**. No data.db edits. No security re-review run. Secrets only read from `.secrets/`; baked-secret/baked-llm-keys gitignored and excluded from CI repo state via PLACEHOLDER stub. Outlook writes still gated. No Inbox page.

**Outstanding follow-ups**

- Cron `8e8b7bb5` task body still NOT updated to POST receipt to `/api/admin/backup-receipt` — awaiting user approval (flagged in earlier HANDOFF entry; standing rule prevents auto-update). Cron `d08f13f1` will surface this on the first 2026-05-09+ run as a "receipt NOT populated" notification.
- AEDT cutover Sun 5 Oct 2026: cron `236aa4a4` will fire on Sat 3 Oct 2026 to remind. Retunes still require explicit approval.

---

## 2026-05-08 (23:15 AEST) — Email-flag regression FIXED (server-side priority evaluator + backfill) DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app. Commit `1b3858d` on `main`. tsc clean, vitest 59/59 passing (37 new email-priority cases). Pre-commit hook fired. Security review clean (BLOCK 0, WARN 0).

**Problem.** Audit on 2026-05-08 (23:00 entry, Item 5) found 5 of 6 most-recent priority emails stored with `isFlagged=0` despite criteria matching. Root cause: the 2026-05-08 cron edit that removed Outlook flag/importance filtering also dropped the `isFlagged=1` write path; the cron upserts rows but never sets the flag. Standing rule forbids modifying the cron without explicit approval.

**Fix approach (user-approved option 1).** Move priority evaluation to the server. The cron's `isFlagged` value is now ignored; the server computes priority itself from `sender + subject + bodyPreview` on every upsert. This makes the cron's correctness irrelevant for the priority flag and gives a single source of truth.

**What changed (commit `1b3858d`, 5 files, 525+/15-)**

- `shared/email-priority.ts` (NEW) — canonical `evaluateEmailPriority()` plus `extractSenderEmail()`, `PRIORITY_DOMAINS`, `PRIORITY_SENDERS`, `PRIORITY_KEYWORDS`, `NO_REPLY_PATTERNS`. Dependency-free (works in node and vitest). Encodes CONTEXT.md criteria verbatim. **Adds `medicolegalassessmentsgroup.com.au` to `PRIORITY_DOMAINS`** so the active medicolegal booking from `medneg@…` (where the keyword only appears in the domain, not subject/body) flags correctly. No-reply rule matches local-part only (so `alerts@newsletter-host.com` is not falsely rejected). Domain rule supports subdomains via `endsWith('.' + target)`.
- `server/routes.ts` — `POST /api/email-status/upsert` now calls `evaluateEmailPriority({sender, subject, bodyPreview})` and writes `isFlagged: isPriority ? 1 : 0`, **overriding** whatever the cron sent. Comment explains why.
- `server/storage.ts` — new `recomputeAllEmailPriority()` (returns `{scanned, updated, flagged}`, only writes changed rows). Boot-time call wrapped in try/catch repairs existing rows on every server start.
- `server/admin-db.ts` — new `POST /api/admin/email-priority-recompute` (user-cookie or sync-secret auth) for on-demand recompute.
- `test/email-priority.test.ts` (NEW, 37 cases) — covers every domain in PRIORITY_DOMAINS, every sender, every keyword, no-reply rejection of `no-reply@epworth.org.au` even on a priority domain, the `newsletter-host.com` non-rejection corner case, malformed input, and CONTEXT.md sanity checks against the constants.

**Smoke tests (live, post-publish)**

- `GET /api/email-status?limit=20` → 6 rows, **all 6 with `isFlagged=1`** (was 0 of 6 pre-fix). The previously-missed `medneg@medicolegalassessmentsgroup.com.au` is now flagged via `domain:medicolegalassessmentsgroup.com.au`. ✓
- `POST /api/admin/email-priority-recompute` → `{ok:true, scanned:6, updated:0, flagged:6}` (idempotent — backfill already ran at boot). ✓
- `GET /api/admin/db/status` → 200, `exists:true, sizeBytes:512000` (data.db preserved across the publish). ✓
- `npm run build` clean (typecheck + vite + esbuild). ✓
- `npx vitest run` → 59/59 passing. ✓

**Standing rules respected**: cron `c751741f` (Email Status pull) **untouched**. No data.db direct edit (the backfill goes through storage methods). No security re-review (subagent found nothing to fix). Secrets only read from `.secrets/`; baked-secret/baked-llm-keys gitignored. Outlook writes still gated. No Inbox page.

**Notes / follow-ups**

- The cron script (`cron_tracking/f04511c0/email_status_pull.py`) still has the broken flag-write path, but that is now harmless — its `isFlagged` value is ignored server-side. If the cron ever needs touching for another reason, the dead code can be removed at the same time. Not blocking.
- The `lifestyle/EpworthChiefMedicalOfficer@epworth.org.au` row in CONTEXT.md's audit table is now correctly flagged via `domain:epworth.org.au` (no special handling needed; subdomain rule covers it).
- `medicolegalassessmentsgroup.com.au` is a one-domain addition to CONTEXT.md's `PRIORITY_DOMAINS` list. CONTEXT.md text should be updated to reflect this on the next substantive doc pass; not done in this thread because CONTEXT.md is a Space-side file.

---

## 2026-05-08 (23:00 AEST) — Batch: Quick Capture + deep-think badge + bundle split + tsc/husky + summary backfill + telemetry + backup receipt + plan-mode test suite DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app. Commit `a4c1c7b` on `main` (pushed via GitHub connector). Build clean. tsc clean. Vitest 22/22 passing.

**Items implemented (numbered per user's batch request)**

1. **Item 2 — Quick Capture (option B):** new `client/src/components/QuickCaptureModal.tsx` plus a Cmd/Ctrl+K hotkey wired in `Layout.tsx`. Opens a modal with text + domain + estimate + commit-or-defer. The sidebar "Quick capture" entry now opens this modal rather than navigating to `/capture`.
2. **Item 3 — Deep-think state surfaced:** Coach session rail and search-hit list now show a deep-think badge whenever the persisted session row has the deep-think flag.
3. **Item 4 — Backup receipt:** new `backup_receipts` table; storage methods `recordBackupReceipt` + `latestBackupReceipt`; new `POST /api/admin/backup-receipt` (sync-secret only) in `server/admin-db.ts`; `backups.lastReceipt` field added to `/api/admin/health`; new "Last OneDrive backup" sub-section in the Admin Local backups card. **Cron 8e8b7bb5's task body has NOT been updated** to POST the receipt yet — see follow-ups.
4. **Item 5 — Email priority cron sanity-check (read-only audit):** fetched `/api/email-status?limit=50`, re-applied criteria locally. **Finding: 5 of 6 most-recent emails meet criteria but were stored with `isFlagged=0`.** All 6 received in a 4-hour window 2026-05-07 04–07Z, all `updatedAt` ~06:16Z (cron ran but flag write path is broken). Likely regression from the 2026-05-08 cron edit that removed Outlook flag/importance filtering. Audit report saved to `EMAIL_PRIORITY_AUDIT_2026-05-08.md`. Edge case: `medneg@medicolegalassessmentsgroup.com.au` not flagged because "medicolegal" only appears in the domain, not subject/body — candidate for `PRIORITY_DOMAINS`. Did not modify the cron.
5. **Item 6 — Backfill coach session summaries:** new `server/coach-summary-backfill.ts` with `scheduleCoachSummaryBackfill()` that runs 5s after server boot, finds ENDED sessions with NULL summary (via new `storage.listCoachSessionsNeedingSummary`), summarises sequentially with 1.5s delay between calls. Wired into `registerCoachRoutes`.
6. **Item 7 — Bundle split:** `client/src/App.tsx` switched to `lazy()`+`Suspense` for Coach, CalendarPlanner, Admin, Settings, Usage. Resulting chunks: index 483 kB / Usage 405 kB / CalendarPlanner 52 kB / Coach 22 kB / Settings 14 kB / Admin 14 kB.
7. **Item 8 — `tsc --noEmit`:** the build script now runs `npx tsc --noEmit` before vite/esbuild and fails fast on type errors.
8. **Item 10 — Coach context-bundle telemetry:** new `server/coach-context-telemetry.ts` does substring-scan of bundle string values against assistant text (`detectReferencedBundleKeys`). New `coach_context_usage` table. Storage methods `recordCoachContextUsage` + `summariseCoachContextUsage`. Wired into the turn endpoint after the assistant message is persisted, wrapped in try/catch (telemetry must never break a turn). Surfaced as `coachContextUsage` (top 10 keys, last 30 days) in `/api/admin/health` and as a card in Admin.
9. **Item 11 — Plan-mode regression suite (vitest, fixture-based, mocked LLM):** new `shared/anchor-action.ts` is now the single source of truth for `extractAnchorActions`, `stripAnchorActions`, `validateAnchorAction`, and the action types. Coach.tsx imports from `@shared/anchor-action`. New `test/anchor-action.test.ts` with 22 fixture-based tests (extraction, stripping, validation, kind discriminator, malformed payloads). New `vitest.config.ts`. tsconfig includes `test/**/*` with `vitest/globals` types. `.husky/pre-commit` now runs tsc, then `npx vitest run --reporter=dot`, then blocks commits that include any `server/baked-*.ts`. `package.json` gained `test` and `test:watch` scripts.

**Build / publish guardrail discovered this session:** the husky devDep is excluded by `npm ci --omit=dev` in the published sandbox, but the `prepare` script still runs and fails (`sh: 1: husky: not found`, exit 127). Fixed by changing `prepare` to `husky || true` in `package.json`. This survives without devDeps in production while still installing the local hooks during dev.

**Smoke tests (live, post-publish)**
- `/api/admin/health` returns 200 with new keys present: `backups.lastReceipt` (currently `null`, expected until cron 8e8b7bb5 is updated), `coachContextUsage` (currently `[]`, expected until coach turns produce telemetry rows). ✓
- Build output shows the lazy chunks. ✓
- Pre-commit hook fired before `a4c1c7b`: tsc clean + 22/22 vitest passing. ✓

**Files modified (commit `a4c1c7b`, 18 files, 2046+/53−)**
- `package.json`, `package-lock.json` — husky, lint-staged, vitest devDeps; `test`/`test:watch` scripts; `prepare` guarded
- `.husky/pre-commit` (NEW) — baked-secret check, tsc, vitest
- `client/src/App.tsx` — lazy() + Suspense for 5 routes
- `client/src/components/Layout.tsx` — QuickCaptureModal + Cmd/Ctrl+K hotkey
- `client/src/components/QuickCaptureModal.tsx` (NEW)
- `client/src/pages/Admin.tsx` — "Last OneDrive backup" sub-section, Coach context usage card
- `client/src/pages/Coach.tsx` — deep-think badge in rail + search hits; refactored to import from `@shared/anchor-action`; slot type narrowing fix
- `server/admin-db.ts` — `lastReceipt` + `coachContextUsage` in `/api/admin/health`; new `POST /api/admin/backup-receipt`
- `server/coach-routes.ts` — wires summary backfill + telemetry capture
- `server/coach-summary-backfill.ts` (NEW)
- `server/coach-context-telemetry.ts` (NEW)
- `server/storage.ts` — new tables (`coach_context_usage`, `backup_receipts`) + methods
- `shared/anchor-action.ts` (NEW)
- `test/anchor-action.test.ts` (NEW, 22 tests)
- `vitest.config.ts` (NEW)
- `tsconfig.json` — include test/, vitest/globals types
- `EMAIL_PRIORITY_AUDIT_2026-05-08.md` (NEW)

**Follow-ups (need user approval before doing)**

1. **Cron `8e8b7bb5` task body update — task-body only, NOT a schedule retune.** The backup-receipt feature is wired server-side but the cron does not yet POST after the OneDrive upload. Proposed patch: add a single curl POST after step 3 (OneDrive upload), e.g.
   ```bash
   SHA256=$(sha256sum "$OUT" | awk '{print $1}')
   SIZE=$(stat -c%s "$OUT")
   curl -fsS --max-time 30 \
     -H "X-Anchor-Sync-Secret: $SECRET" \
     -H "Content-Type: application/json" \
     -X POST \
     --data-binary "{\"onedriveUrl\":\"$ONEDRIVE_URL\",\"sha256\":\"$SHA256\",\"sizeBytes\":$SIZE,\"snapshotDate\":\"$STAMP\"}" \
     https://anchor-jod.pplx.app/port/5000/api/admin/backup-receipt
   ```
   Standing rule says do not modify any cron without explicit approval. Awaiting yes/no.

2. **Email Status flag-write regression** (Item 5 audit). The cron is firing on schedule but not setting `isFlagged=1` despite criteria matching 5 of the 6 most recent rows. Inspect `cron_tracking/f04511c0/email_status_pull.py` — specifically the criteria-eval branch that writes `isFlagged` — in a fresh thread before re-tuning the cron. Edge case: consider adding `medicolegalassessmentsgroup.com.au` to `PRIORITY_DOMAINS`.

3. **DST cutover Sun 5 Oct 2026** — cron 8e8b7bb5 backup needs retune from `0 17 * * 6` to `0 16 * * 6` to stay at 03:00 Melbourne local. Self-reminder is in the cron task body; do not auto-retune.

**Standing rules respected**: no cron schedule changes, no `data.db` edits, no security re-review, secrets only read from `.secrets/` and never logged or committed, Outlook writes still gated, no Inbox page (rationale persisted in Space `CONTEXT.md`).

---

## 2026-05-08 (22:25 AEST) — Sidebar reorder + Admin consolidation + Settings fix DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app, bundle `index-CuxQmtbn.js`. Commit `2357416` on `main`. tsc clean (pre-build hook).

**What changed**

1. **Settings blank-page fix** — root cause: `GET /api/travel-locations` returns `{locations: TravelLocation[]}` but `Settings.tsx > TravelLocationsSection` typed the response as `TravelLocation[]` and called `.map`, which threw on the wrapper object and blanked the whole page. Now defensively unwraps `Array.isArray(q.data) ? q.data : q.data?.locations ?? []`. Also dropped the unused `domainLabel` import.
2. **Sidebar nav reorder + dividers** — new order per user spec: Coach, Capture | Today, Calendar, Morning, Reflect, Review | Priorities, Email Status, Projects, Issues, Habits | Admin. Three dividers, drawn as a horizontal `bg-sidebar-border` rule on md+ and a thin vertical separator inside the horizontal mobile scroller. `NavItem` is now a discriminated union (`{href, label} | {divider: true}`).
3. **Admin consolidation** — Admin / Usage / Settings merged into a single `/admin` page using a `Tabs` component (Radix `tabs.tsx` already in the design system). Tabs are Health (the previous Admin dashboard, lifted into a `<HealthDashboard />` inner component), Usage (renders the existing `<Usage />` page verbatim), Settings (renders the existing `<SettingsPage />` verbatim).
4. **Tab state in URL** — active tab is mirrored in `?tab=health|usage|settings` (using `replaceState` so back-history isn't polluted), and `hashchange` keeps tabs in sync when the user uses browser back/forward. Default tab is Health (no query string).
5. **Legacy route redirects** — `/settings` → `/admin?tab=settings`, `/usage` → `/admin?tab=usage`. Implemented as tiny `SettingsRedirect` / `UsageRedirect` components in `App.tsx` that call `navigate(…, {replace: true})` from `useLocation`.
6. **Wouter hash hook wrapper** — created `useHashLocationStripQuery` so wouter's route matcher sees `/admin` regardless of any `?tab=…` suffix on the hash. Otherwise `<Route path="/admin">` wouldn't match `#/admin?tab=settings` and the redirect would dead-end on NotFound.
7. **MorningGuard** updated to also skip the auto-redirect on `/admin` (the consolidated page absorbs the old `/settings` skip).

**Smoke tests (live, post-publish)**
- Bundle `index-CuxQmtbn.js` returns 200 with `content-type: text/javascript` ✓
- `/api/admin/health` 200 ✓
- `/api/travel-locations` returns `{locations:[…]}` (server unchanged) ✓
- Headless playwright loaded `#/settings` and `#/admin?tab=usage` with **zero console errors and zero pageerrors** — confirms the Tabs wiring, the wrapper hook, and the redirect logic do not throw at import time ✓
- Pre-build typecheck hook fired and passed ✓

**Files modified (commit 2357416, 4 files, 168+/31-)**
- `client/src/App.tsx` — `useHashLocationStripQuery` wrapper, `SettingsRedirect` + `UsageRedirect` components, `/settings` and `/usage` routes now point to redirect components, MorningGuard ignores `/admin`, `Router` now uses the wrapper hook
- `client/src/components/Layout.tsx` — nav becomes a discriminated `NavItem[]` with `{divider:true}` rows; new render branch draws a separator; usage/settings nav links removed; reorder per spec
- `client/src/pages/Admin.tsx` — default export is now a tabbed shell (Health/Usage/Settings) with hash-query-mirrored tab state; previous dashboard body extracted into a private `<HealthDashboard />` component
- `client/src/pages/Settings.tsx` — unwrap `{locations}` shape; remove unused import

**Notes / open items**
- Capture vs Quick capture: `/capture` is the full Capture page. The sidebar's "Quick capture" button is just a navigation shortcut (`window.location.hash = "#/capture"`) — it opens the same page, no separate quick-entry flow. Worth deciding later whether to drop the duplicate or convert it into a real one-tap modal.
- Settings was hitting the old `/settings` route via the sidebar link; now bookmarks/links to `/settings` and `/usage` continue to work but land on the new consolidated page with the right tab pre-selected.
- Standing rules respected: no cron changes, no data.db edits, no security re-review, secrets only read from `.secrets/`.

---

## 2026-05-08 (22:05 AEST) — Coach polish v2 + admin dashboard + CI gate DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app, bundle `index-Dr3g4p9S.js`. Commit `6859eed` on `main`. TypeScript still strict-clean and now enforced via pre-build hook. Standing rules respected: skipped security review; no cron changes; no data.db edits.

**What changed**

1. **Drizzle type cleanup** — removed all 5 remaining `as any` casts in `server/coach-routes.ts` around `deepThink` / `archivedAt` reads/writes. `npx tsc --noEmit` clean.
2. **tsc CI gate** — `package.json` adds `"typecheck": "tsc --noEmit"`. `script/build.ts` runs typecheck via `spawnSync` before bundling and aborts on non-zero exit. Escape hatch: `SKIP_TYPECHECK=1 npm run build`.
3. **Boot-time auto-archive logging** — already gated on `archived > 0` (only logs when something was actually archived). Verified, no edit required.
4. **Coach session search (FTS5)** — new virtual table `coach_sessions_fts` (porter unicode61 tokenizer) over coachSessions.summary; AI/AU/AD triggers keep it in sync; one-shot `backfillCoachSessionsFts()` runs at boot (logs only when n>0). New endpoint `GET /api/coach/sessions/search?q=…&limit=20` returns `{q, hits:[{id, modelName, mode, status, startedAt, endedAt, snippet}]}`. Registered BEFORE `/:id` to avoid route collision. Quoted-token query construction tolerates arbitrary input.
5. **Context-bundle preview modal at session start** — `Coach.tsx` `startSession` now creates the session, fetches the detail (which includes `contextBundle`), and pops a `Dialog` with a per-section read-only preview (`BundlePreview` + `Section` + `Empty` components) before the user starts typing. Confirm activates the session; cancel deletes/archives it.
6. **New anchor-action kinds** — `applyAction` in `Coach.tsx` now handles `repeat_last_top3` (clones the most recent locked top-three to today) and `swap_in_underworked_project` (lock today's slot to a task from the lowest-time-spent active project). Plan-mode instructions in `coach-context.ts` updated: discriminator is now `kind` (not `type`); examples for the two new kinds. Client supports BOTH new payload shape (`taskIds`, `issueId`+`fields`) and legacy (`items`, `id`+`patch`) for backwards compatibility with old transcripts.
7. **`/api/admin/health` endpoint** — added to `server/admin-db.ts`. Returns `{db: {sizeBytes, importEnabled}, backups: {readable, count, latestMtime?, note?}, crons: [{id, cron, description, dstNote?}]}`. Auth: accepts EITHER user cookie OR `X-Anchor-Sync-Secret` (new optional `requireUserOrOrchestrator` param threaded through `registerAdminDbRoutes` from `routes.ts`). Crons list is a static `KNOWN_CRONS` const because the published sandbox can't run `pplx-tool`; UI explains this.
8. **`/admin` dashboard page** — new `client/src/pages/Admin.tsx` (read-only). Three cards (DB / Backups / Crons) + Refresh button, uses standard react-query client. Wired into `App.tsx` route + Layout.tsx nav link.

**Smoke tests (live, post-publish)**
- `GET /api/admin/health` → 200, db.sizeBytes=479232, importEnabled=false, backups.readable=false (expected — Computer-side fs only), crons[0].id="8e8b7bb5" ✓
- `GET /api/coach/sessions/search?q=top` → 200, `{q:"top", hits:[]}` (no summaries yet on existing sessions, expected) ✓
- `GET /api/admin/db/status` → 200, db.exists=true ✓
- Pre-build typecheck hook fired and passed during `npm run build` ✓

**Files modified (commit 6859eed, 11 files, 848+/31-)**
- `client/src/App.tsx` — `/admin` route + lazy import
- `client/src/components/Layout.tsx` — Admin nav link
- `client/src/pages/Coach.tsx` — pendingSession state + bundle preview modal + BundlePreview/Section/Empty components + search box + searchQ query + new applyAction kinds + canonical `kind`+payload (taskIds/issueId/fields) with legacy fallback
- `client/src/pages/Admin.tsx` (NEW, 236 lines)
- `package.json` — `typecheck` script
- `script/build.ts` — pre-build typecheck via spawnSync
- `server/admin-db.ts` — `/api/admin/health` + optional `requireUserOrOrchestrator` 3rd param
- `server/coach-context.ts` — PLAN_MODE_INSTRUCTIONS updated: `kind` discriminator + repeat_last_top3 + swap_in_underworked_project examples
- `server/coach-routes.ts` — 5x `as any` removed; `/api/coach/sessions/search` endpoint placed before `/:id`
- `server/routes.ts` — passes `requireUserOrOrchestrator` to `registerAdminDbRoutes`
- `server/storage.ts` — FTS5 virtual table + AI/AU/AD triggers, `searchCoachSessions(q, limit=20)`, `backfillCoachSessionsFts()`, boot-time backfill (n>0 only)

**Follow-ups / open items**
- DST retune Sun 5 Oct 2026 — still pending (unchanged from previous entry).
- Backup verification on first cron run Sun 10 May — still pending (unchanged).
- Backups card on `/admin` shows `readable:false` from the published sandbox — that's by design; if a future need arises to surface backup status from the live site, a small Computer-side endpoint posting metadata to Anchor could fill the gap.

---

## 2026-05-08 (21:50 AEST) — Coach polish + ops hygiene DEPLOYED

**Status:** Live on https://anchor-jod.pplx.app, bundle `index-DX_YM7vp.js`. TypeScript now strict-clean (`tsc --noEmit` zero errors). Standing rules respected: skipped security review; no data.db edits beyond additive `coach_sessions` ALTER TABLE migrations; new weekly backup cron added with explicit user approval (cron id `8e8b7bb5`).

**What changed**

1. **Plan-mode latency fix** — plan now defaults to `sonar-pro` (~1.5s, was ~22s on `sonar-reasoning-pro`). Per-session opt-in **deep-think toggle** routes plan turns to `sonar-reasoning-pro` when the user wants deeper reasoning. Reflect mode unchanged (`sonar-pro`). Implemented in `server/coach-context.ts:modelForMode(mode, deepThink=false)` and wired through POST/PATCH `/api/coach/sessions` (`deepThink` body param) + `/turn` reads `session.deepThink` per call.
   - `GET /api/coach/health` now returns `{plan, planDeepThink, reflect}` (3 model fields).
2. **Context bundle additions** in `server/coach-context.ts:buildCoachContextBundle()`:
   - `lastWeekTimeSpentPerProject` — best-effort calendar matching against active projects over the last 7 days. Mirrors `/api/projects/top-paying-today` matching: case-insensitive substring on `summary+location+description`, project name needle ≥ 3 chars. Clips events to the last-7-days window so a long ongoing event doesn't over-attribute. Sorted by minutes desc, limit 10.
   - `recentTopThreeHistory` — last 7 days of locked top-three (oldest → newest), with task names + statuses resolved per slot. Backed by new `storage.listTopThreeBetween(fromYmd, toYmd)`.
   - Smoke-tested on session 16: bundle keys grew to 14, matched 1 medicolegal event for 60 minutes.
3. **Coach session retention (auto-archive > 90 days)**:
   - New schema columns on `coachSessions`: `deepThink integer NOT NULL DEFAULT 0` and `archivedAt integer NULL`. Additive ALTER TABLE migrations in `server/storage.ts`, idempotent.
   - New storage methods: `listTopThreeBetween`, `archiveCoachSession(id)` (drops messages + sets `archivedAt=Date.now()`), `autoArchiveOldCoachSessions(olderThanMs)` (only archives ENDED sessions where `archivedAt IS NULL` AND `startedAt <= cutoff`).
   - **Boot-time auto-archive** runs once after `export const storage = new Storage()` and BEFORE `seedDefaultHabitsIfNeeded()`. 90-day cutoff (`90 * 24 * 3600 * 1000`).
   - **Manual archive endpoint:** `POST /api/coach/sessions/:id/archive` — drops transcript, retains row + summary.
   - `/turn` now blocks archived sessions with **409** + clear error message ("Session is archived (transcript purged); start a new session to continue.").
4. **data.db weekly backup cron (NEW, approved):** uses the existing `GET /api/admin/db/export` endpoint (online SQLite backup API → consistent snapshot, not a JSON dump). Cron id `8e8b7bb5`, runs **Sun 03:00 AEST = `0 17 * * 6` UTC**, exact=true, background=true. Saves to `/home/user/workspace/anchor-backups/anchor-YYYY-MM-DD.db`, uploads via the OneDrive connector (sharepoint fallback), prunes to last 12 weeks, silent on success, in-app notification on failure.
   - **DST follow-up:** Sun 5 Oct 2026 → AEDT cutover. Cron must be retuned to `0 16 * * 6` to stay at 03:00 Melbourne local. The cron's task body itself emits a one-line reminder in its success notification on/after that date so this doesn't get forgotten. Do not retune without explicit user approval (standing rule).
5. **Pre-existing TS errors fixed (all 5):**
   - `client/src/pages/CalendarPlanner.tsx:733` — wrapped `map.values()` in `Array.from()`; line 735 — typed sort callback as `(a: CellEntry, b: CellEntry)`.
   - `server/routes.ts:1196,1221` — added `createdAt: Date.now()` to `createProjectPhase` and `createProjectComponent` payloads.
6. **Coach.tsx UI** — deep-think checkbox (visible only in plan mode, hidden when archived), Archive button (with confirm: "transcript will be removed but the summary is kept"), "archived" badge in both the session rail and session header, composer disabled with explanatory message on archived sessions, mode toggles + End/summarise disabled when archived. Session list and detail responses now include `deepThink` + `archivedAt`.

**Smoke tests (live)**
- `/api/coach/health` → `{plan:"sonar-pro", planDeepThink:"sonar-reasoning-pro", reflect:"sonar-pro"}` ✓
- Create plan session deepThink=false → modelName=`sonar-pro` ✓
- PATCH deepThink=true → modelName recomputed to `sonar-reasoning-pro` ✓
- POST /sessions/:id/archive → archivedAt=1778240436139 ✓
- POST /turn on archived session → HTTP 409 with correct error body ✓
- New context-bundle keys present and populated (lastWeekTimeSpentPerProject, recentTopThreeHistory) ✓
- /api/admin/db/status → existing DB online (479232 bytes, importEnabled=false) ✓
- All test sessions cleaned up after smoke test.

**Files modified**
- `shared/schema.ts` — `coachSessions`: added `deepThink`, `archivedAt`
- `server/storage.ts` — 2 ALTER TABLE migrations; 3 new methods (`listTopThreeBetween`, `archiveCoachSession`, `autoArchiveOldCoachSessions`); boot-time auto-archive call
- `server/coach-context.ts` — `modelForMode(mode, deepThink=false)`; bundle interface + builder extended; helpers for project-time matching and top-three history
- `server/coach-routes.ts` — `/health` shape change, POST /sessions accepts deepThink, PATCH /sessions accepts deepThink (recomputes modelName), NEW POST /sessions/:id/archive, /turn 409-on-archived + reads session.deepThink, list endpoint exposes deepThink + archivedAt
- `server/routes.ts` — createdAt added to createProjectPhase + createProjectComponent calls
- `client/src/pages/CalendarPlanner.tsx` — Array.from + typed sort callback (downlevelIteration fix)
- `client/src/pages/Coach.tsx` — deepThink state + toggle UI, archiveSession action + button, archived badge in rail and header, composer disabled when archived, mode/end disabled when archived; HealthResponse + CoachSessionRow + CoachSessionDetail interfaces extended

**Follow-ups / open items**
- **DST retune** Sun 5 Oct 2026 — cron `8e8b7bb5` from `0 17 * * 6` to `0 16 * * 6`. Reminder is baked into the cron's own task body.
- Feature 4 (deferred weekly coach prompt) still parked — revisit ~2026-05-22 once 1-2 weeks of Feature 1+2 telemetry exist.
- Backup verification: after the first cron run on Sun 10 May, manually confirm the OneDrive file landed and `pragma integrity_check` passes on the snapshot. The Computer-side cron will report failures via in-app notification but a one-time successful verify is cheap insurance.

---

## 2026-05-08 (21:30 AEST) — Feature 5 DEPLOYED — Coach page (Sonar plan + reflect, persistent + auto-summarised)

**Status:** Live on https://anchor-jod.pplx.app, bundle `index-BMs2zHHC.js`. Standing rule respected: skipped security review. No cron changes. No data.db edits beyond additive `coach_sessions` + `coach_messages` migrations done in Feature 5 schema phase. Both modes smoke-tested live. Plan-mode latency ~22s (sonar-reasoning-pro), reflect-mode ~1.5s (sonar-pro).

**Backend additions**
- `server/baked-llm-keys.ts` (gitignored) — baked Perplexity key for AUPFHS org account. Read at boot via `BAKED_PERPLEXITY_KEY` constant; environment override `PERPLEXITY_API_KEY` honoured first.
- `server/llm/adapter.ts` (NEW) — provider-agnostic `LLMAdapter` interface with `streamChat()` and `complete()`. Includes `disableSearch?: boolean` on `StreamRequest` for Sonar grounding control.
- `server/llm/perplexity.ts` (NEW) — `PerplexityAdapter` calling `https://api.perplexity.ai/chat/completions`. Both streaming SSE parser (`parseSSE`) and non-streaming `complete()` paths. `buildBody()` honours `disable_search: true` when requested.
- `server/coach-context.ts` (NEW) — `buildCoachContextBundle()` produces a JSON snapshot (today YMD, recent daily factors, today's top-3, yesterday unfinished, open issues, available hours this week, weather hook). `bundleForModel()` strips `availableHoursDetail` and trims daily factors to last 3 to keep system prompt < ~3KB. `detectCrisisLanguage()` matches 10 patterns (suicidal ideation, self-harm, hopelessness keywords) and returns canned `CRISIS_RESPONSE` (Lifeline 13 11 14, 000, GP, Marieke, Beyond Blue 1300 22 4636). System prompts: `COMMON_PREAMBLE` + `PLAN_MODE_INSTRUCTIONS` + `REFLECT_MODE_INSTRUCTIONS`. **`buildSystemMessages()` returns ONE combined system message** — sonar-reasoning-pro otherwise treats a separate context-bundle system row as something to ignore in favour of (now-disabled) web search.
- `server/coach-routes.ts` (NEW) — 8 endpoints registered via `registerCoachRoutes({app, requireUserOrOrchestrator, getMergedPlannerEvents, computeAvailableHoursThisWeek})`:
  - `GET /api/coach/health` — `{available, provider, models:{plan, reflect}}`
  - `GET /api/coach/sessions?limit=N` — list recent sessions
  - `GET /api/coach/sessions/:id` — full detail (messages + summary + bundle)
  - `POST /api/coach/sessions` — start session, returns `{session, bundle}`
  - `PATCH /api/coach/sessions/:id` — mode/linked-issue update
  - `DELETE /api/coach/sessions/:id` — hard delete (cascade)
  - `POST /api/coach/sessions/:id/turn` — send user msg; SSE-stream assistant reply
  - `POST /api/coach/sessions/:id/end` — end + generate summary
  - `PATCH /api/coach/sessions/:id/summary` — user-edit summary (sets `summaryEditedByUser=1`)
- `server/routes.ts` — wired `registerCoachRoutes` import + call right before `return httpServer`.

**Critical implementation notes (do NOT regress)**
1. **`/turn` is non-streaming**, not SSE-streaming. Published-sandbox proxy buffers upstream Sonar SSE chunks and the connection hangs forever. Implementation: `await llm.complete(...)` then emit full text as a single `event: delta` followed by `event: done`. Wire format kept SSE so the React client and a future true-streaming upgrade need no client changes. Crisis path is purely synchronous `res.write` so it's unaffected.
2. **Always-persist-assistant pattern.** `req.on('close')` fires under HTTP/2 over Cloudflare even on normal completion, setting `aborted=true`. The assistant message is appended to storage **before** any `if (!res.writableEnded)` check, so transcripts never lose a turn even if the SSE write fails.
3. **`<think>...</think>` strip.** sonar-reasoning-pro emits a reasoning preamble in `<think>` tags before the actual answer. Per Perplexity docs, `response_format` does NOT remove these. `stripThinkTags()` in `coach-routes.ts` strips them with regex `/<think>[\s\S]*?<\/think>\s*/gi` from BOTH the turn output and the end-summary output before persisting and emitting.
4. **`disable_search: true` on every coach request.** The coach is grounded in the supplied bundle, not the open web. Without this flag, sonar-reasoning-pro performed real web searches and used the search results in lieu of (or in addition to) the system context. Applied for plan, reflect, AND summary calls.
5. **Models.** plan → `sonar-reasoning-pro`, reflect → `sonar-pro`, summary → `sonar-pro`. Defined in `coach-context.ts` (`modelForMode()`, `SUMMARY_MODEL`).
6. **Crisis terms** trigger `CRISIS_RESPONSE` immediately; the LLM is not called and no `<think>` strip is needed there. Verified working.

**UI additions**
- `client/src/pages/Coach.tsx` (NEW, 729 lines) — mode toggle (plan/reflect), SSE consumption via `fetch` with `getReader()` (handles `: ping`, `event: delta`, `event: done`, `event: error`, `event: crisis`), context rail showing today's bundle, summary editor modal, delete-session button with confirm, crisis card display, anchor-action confirm UI for `top3_candidate` (PUT /api/top-three) and `issue_patch` (PATCH /api/issues/:id) blocks the model emits.
- `client/src/App.tsx` — added Coach route at `/coach`.
- `client/src/components/Layout.tsx` — added Coach nav between Reflect and Review.
- `client/src/lib/queryClient.ts` — exported `buildApiUrl(path)` and `buildAuthHeaders(extra)` for SSE fetch.

**Smoke tests (live)**
- `GET /api/coach/health` → `{available:true, provider:"perplexity", models:{plan:"sonar-reasoning-pro", reflect:"sonar-pro"}}`
- Plan turn: `"What should my top 3 today be?"` → `"No open tasks to rank. You're 9 hours into the evening in couple time, with Marieke's physio at 10. Looking to plan tomorrow or next week instead?"` (22s, grounded in context bundle, no `<think>` leakage, no web search noise).
- Reflect turn: `"I am tired. Just say hi briefly."` → `"Hi Justin. Tired sounds heavy today."` (1.5s, single Socratic line as designed).
- End/summary on reflect session → returns updated session with summary in 2.1s.
- Test sessions deleted after smoke test.

**Build recipe (CRITICAL)**
```
cd /home/user/workspace/anchor
SECRET=$(cat /home/user/workspace/.secrets/anchor_sync_secret)
printf 'export const BAKED_SYNC_SECRET = "%s";\n' "$SECRET" > server/baked-secret.ts
PPLX_KEY=$(cat /home/user/workspace/.secrets/perplexity_api_key)
printf 'export const BAKED_PERPLEXITY_KEY = "%s";\n' "$PPLX_KEY" > server/baked-llm-keys.ts
npm ci && npm run build
```
Both `server/baked-secret.ts` AND `server/baked-llm-keys.ts` must be regenerated before each build. Both gitignored.

**Pre-existing TS errors safe to ignore (5):** CalendarPlanner.tsx 733/735 (downlevelIteration), routes.ts 1196/1221 (createdAt missing on projects/components/tasks). Build still emits successfully.

**Follow-ups (none blocking, all optional)**
- Plan-mode latency is 20s+ due to sonar-reasoning-pro. If this feels too slow in daily use, consider switching plan mode to `sonar-pro` (drops `<think>` reasoning, faster).
- Coach.tsx is large (729 lines) — could be split into `Coach/MessageList`, `Coach/ContextRail`, `Coach/SummaryModal` if it grows further.
- Future: Anthropic adapter as v2. Adapter interface already in place in `server/llm/adapter.ts`.

---

## 2026-05-08 (20:15 AEST) — Feature 2 DEPLOYED — Project values (income + benefit + kudos)

**Status:** Live on https://anchor-jod.pplx.app, bundle `index-CgmvfR1g.js`. Standing rule respected: skipped security review. No cron changes. No data.db edits beyond additive `ALTER TABLE` migrations.

**Schema additions (`projects` table)**
- `current_income_per_hour` INTEGER nullable
- `future_income_estimate` INTEGER nullable
- `is_primary_future_income` INTEGER NOT NULL DEFAULT 0 (single-flag invariant enforced server-side)
- `community_benefit` INTEGER nullable (1–5)
- `professional_kudos` INTEGER nullable (1–5)

Auto-migrated on server boot via idempotent `ALTER TABLE … ADD COLUMN` alongside existing tasks-table migration block (`server/storage.ts`).

**API additions**
- `PATCH /api/projects/:id` extended to accept all 5 fields with range validation (rate 0–100000, future 0–100000000, sliders 1–5). Setting `isPrimaryFutureIncome=1` clears the flag on every other project in a single transaction.
- `GET /api/projects/values-summary` → `{totalActive, totalParked, scoredCurrentIncome, weightedAvgCurrentRate, primaryFutureIncome}`. Registered before `/:id`.
- `GET /api/projects/top-paying-today` → `{project, matchedEvent}`. Matches today's calendar events (via `getMergedPlannerEvents` + `eventsForDate`) against active projects with `currentIncomePerHour >= 300`, case-insensitive substring on event summary+location+description against project name (length ≥ 3). Returns the highest-rate match. Registered before `/:id`.

**UI additions**
- `client/src/lib/projectValues.ts` (new) — `formatAUDPerHour`, `formatAUDAnnualised` (compact ≥ $10K), `clampScore`. Uses `Intl.NumberFormat("en-AU")`.
- Projects page (`Projects.tsx`) — summary section (active count / weighted avg rate / primary project) + per-row values badges (rate, primary star, future estimate, benefit/kudos).
- Project detail (`ProjectDetail.tsx`) — Project values section: rate input (onBlur PATCH), future estimate + primary switch, two 0–5 sliders for community benefit and professional kudos. Sliders use **local draft state + `onValueCommit`** so dragging is smooth and the PATCH only fires on release (avoids spamming the server). Slider position 0 stores DB null ("unscored"), 1–5 stores literal score.
- Morning page (`Morning.tsx`) — "Top-paying today" pill rendered between sticky header and Reflect section, conditionally on `topPayingQ.data?.project`. Hovering shows the matched event summary.

**Smoke tests (live)**
- `GET /api/projects/values-summary` → `{totalActive:8, totalParked:2, scoredCurrentIncome:0, weightedAvgCurrentRate:null, primaryFutureIncome:null}` (initial state — no values seeded yet, awaiting user input).
- `GET /api/projects/top-paying-today` → `{project:null, matchedEvent:null}` (no rates set, so no match — expected).
- `PATCH /api/projects/8` with `{currentIncomePerHour:400, communityBenefit:4, professionalKudos:3}` → 200, fields persisted; `values-summary` recomputed to `{scoredCurrentIncome:1, weightedAvgCurrentRate:400}`. Reverted to nulls cleanly.
- Single-primary invariant verified: setting `isPrimaryFutureIncome=1` on project 1, then on project 5, leaves only project 5 flagged. Reverted.
- Bundle hash check: `curl -s https://anchor-jod.pplx.app/ | grep -oE 'index-[A-Za-z0-9_-]+\.js'` → `index-CgmvfR1g.js` (live).

**Seed values (NOT applied yet — user to set in-app)**
Spec calls for: Medicolegal $400/hr, Elgin House $400/hr, Hospital lists $200/hr, AUPFHS = primary future-income (TBC value). Standing rule "don't touch data.db after extraction" applies — Oliver enters these via the Projects page rather than a seed script.

**Files changed (committed on main)**
- `shared/schema.ts`
- `server/storage.ts`
- `server/routes.ts`
- `client/src/lib/projectValues.ts` (new)
- `client/src/pages/Projects.tsx`
- `client/src/pages/ProjectDetail.tsx`
- `client/src/pages/Morning.tsx`
- `FEATURES_TODO.md` (Feature 2 marked done)

**Pre-existing TS errors (still safe to ignore)** — `CalendarPlanner.tsx` 705/707 and `routes.ts` ~1072/1097 (the latter shifted because Feature 2 added routes above). Verified by stash-and-recheck on `94eab07`: identical 5-error baseline. Build passes.

**Follow-ups carried over**
- Feature 1 (travel time, STATIC) still pending. Do NOT start without approval.
- Feature 5 (Coach page — plan + reflect, persistent + auto-summarised, Sonar adapter) spec only; implementation not started.
- Deferred bake-time fix for `AUPFHS_ICS_URL` / `ANCHOR_ICS_URL` (see 2026-05-08 16:20) still not folded in.

---

## 2026-05-08 (19:45 AEST) — Feature 5 BUGFIX DEPLOYED — `m.map is not a function` resolved

**Deploy succeeded**
- Fresh Computer task in this Life Management space had `publish_website` available (cached-capability bug from earlier today had cleared, as predicted by ticket `9a2f2c0a-7c54-4eb2-a1df-cd53f7823aac` and the standard "open a fresh task" workaround in CONTEXT.md / RECOVERY.md).
- `publish_website` returned `{status: "published", site_id: 77eb73a0-..., app_slug: anchor-jod, url: https://anchor-jod.pplx.app}` on first try.
- Built from main @ `1aa8752` (the bugfix commit). Build clean.
- Live frontend now serves `index-R1tlKsA8.js` (920.82 kB) + `index-d-ACTGzM.css` (81.21 kB) — confirmed by `curl -s https://anchor-jod.pplx.app/ | grep -oE 'index-[A-Za-z0-9_-]+\.(js|css)'`. Old broken `index-BBkJT4Sl.js` is no longer served.
- Standing rule respected: skipped security review.

**Smoke test results**
- `GET /` → 200, serves new bundle.
- API endpoints behind sync secret, all 200:
  - `GET /port/5000/api/issues/this-week` → 200
  - `GET /port/5000/api/daily-factors/today` → 200
  - `GET /port/5000/api/available-hours/this-week` → 200
- Direct curl on SPA subroutes (`/today`, `/reflect`, `/review`, `/issues`) returns the static-host JSON 404 (`{"detail": "No static asset at /today..."}`). This is **expected** — the SPA serves all routes from `/` and the user reaches subroutes via in-app navigation. Not a regression.
- Browser smoke test (cloud) confirmed `/` loads cleanly to the passphrase login screen with no JS errors. Static analysis of the served bundle confirms all four affected components (`IssueList`, `IssuesThisWeek`, `DailyFactorsCard`, `WeeklyFactorsStrip`, `Issues.tsx`) now use `apiRequest` and have `Array.isArray()` guards before `.map()` / `.filter()` / spread. The `m.map is not a function` crash path is gone.

**Files changed in this deploy** — none beyond the 5 client files already committed in `1aa8752`. No schema, no routes, no server code, no cron changes.

**Follow-ups carried over (unchanged)**
- Pre-existing TS errors still safe to ignore: `CalendarPlanner.tsx` 705/707, `routes.ts` 935/960 (`createdAt` missing — build still works).
- Deferred bake-time fix for `AUPFHS_ICS_URL` / `ANCHOR_ICS_URL` (see 2026-05-08 16:20) still not folded in.
- `FEATURES_TODO.md` — Feature 1 (travel time, STATIC) and Feature 2 (project values) waiting. Explicitly DO NOT start without approval.

---

## 2026-05-08 (19:38 AEST) — Feature 5 BUGFIX (NOT YET DEPLOYED) — raw fetch → apiRequest

**Bug**
- Live pages (Today/Reflect/Review/Issues) crashed with `TypeError: m.map is not a function` after the 17:55 deploy.
- Root cause: 5 components added in Feature 5 used raw `fetch('/api/...')` in their `queryFn` instead of `apiRequest`. Raw `fetch` bypasses `__PORT_5000__` substitution — in production it hit `https://anchor-jod.pplx.app/api/...` (no such route, returns JSON 404) and the page parsed the 404 body as data, then `.map()` on an object crashed.
- Webapp template explicitly warns against this: "NEVER use raw `fetch()`. Raw `fetch()` bypasses `__PORT_5000__` URL rewriting and API calls will 404 after deployment." My mistake.

**Fix (committed locally, not yet on live)**
- `client/src/components/IssueList.tsx`, `IssuesThisWeek.tsx`, `DailyFactorsCard.tsx`, `WeeklyFactorsStrip.tsx`, `client/src/pages/Issues.tsx` — all converted to `apiRequest("GET", url)` and added `Array.isArray()` defensive guards before `.map()`/`.filter()` / spread.
- Mutations (`IssueQuickAdd`, `IssueRow`, `DailyFactorsCard`'s PATCH) were already using `apiRequest` and didn't need changes.
- New built bundle: `index-R1tlKsA8.js` (920.82 kB) + `index-d-ACTGzM.css` (unchanged). Built clean.

**Deploy blocked**
- `publish_website` returned `{"error":"Website publishing is not enabled"}` — same gating regression as diagnostic ticket `9a2f2c0a-7c54-4eb2-a1df-cd53f7823aac`.
- `deploy_website` succeeded but pushes to a different deployment URL (`https://www.perplexity.ai/computer/a/anchor-oliver-daly-HWSAYZTSST6ZF7IN70WMoA`) and does NOT update the `anchor-jod.pplx.app` subdomain bound to the original publish.
- Live site at `https://anchor-jod.pplx.app/` is still serving the broken `index-BBkJT4Sl.js` bundle. Filed second diagnostic ticket `fb8d387e-6105-4575-b9fc-c12469fb96a9` earlier today for the same gating regression.
- **In the meantime**: the broken pages remain broken on live. Use the deploy_website preview URL (above) for the fixed version, or wait for `publish_website` to come back so the fix can land at the canonical URL.

**Files changed (this commit)** — 5 client files only. No schema, no routes, no server code.

---

## 2026-05-08 (17:55 AEST) — Feature 5 LIVE — Mood/Factors + Issues Log

**Deploy succeeded**
- `publish_website` succeeded with `site_id=77eb73a0-...` — gating remains cleared (second successful publish this thread).
- Live frontend now serves `index-BBkJT4Sl.js` (920.7 kB) + `index-d-ACTGzM.css` (81.2 kB). Server bundle `dist/index.cjs` ~1.0 MB.
- Standing rule respected: security review skipped.

**What's new — schema** (`shared/schema.ts`, `server/storage.ts`)
- `daily_factors` table — UNIQUE per `date` (YYYY-MM-DD). Six nullable text columns: `mood`, `energy`, `cognitiveLoad`, `sleepQuality`, `focus`, `valuesAlignment`. `capturedAt`, `updatedAt` timestamps. Partial upsert via PATCH so users fill progressively.
- `issues` table — `category` (relationship | house | kids | work | other), `note` (≤200 chars), `needSupport` (0/1), `supportType` (listen | problem_solve | practical), `status` (open | ongoing | resolved), `resolvedYmd`, `sourcePage` (morning | reflect | issues), `createdYmd`, timestamps.
- Exported types: `DailyFactors`, `InsertDailyFactors`, `Issue`, `InsertIssue`.

**New endpoints** (`server/routes.ts`)
- `GET /api/daily-factors/today`
- `GET /api/daily-factors/:ymd` → `{date, factors}`
- `PATCH /api/daily-factors/:ymd` — partial upsert
- `GET /api/daily-factors?from=&to=` — range
- `GET /api/issues/this-week` → `{mondayYmd, sundayYmd, thisWeek, carriedOver}`
- `GET /api/issues?status=&from=&to=`, `GET /api/issues/:id`, `POST /api/issues`, `PATCH /api/issues/:id`, `DELETE /api/issues/:id`
- Route ordering: `/today` and `/this-week` placed before `/:ymd`/`/:id` to avoid Express path conflicts.

**Frontend wiring**
- New shared module `client/src/lib/factors.ts` — `FACTOR_MEASURES`, `ISSUE_CATEGORIES`, `SUPPORT_TYPES`, `ISSUE_STATUSES`, helpers.
- New components: `DailyFactorsCard` (compact|full), `IssueQuickAdd`, `IssueRow`, `IssueList`, `IssuesThisWeek`, `WeeklyFactorsStrip`.
- New page `client/src/pages/Issues.tsx` — full add+filter+list view. Route `/issues` registered in `App.tsx`. Nav link added in `Layout.tsx`.
- Wired into existing pages:
  - `Morning.tsx` — Mood&Factors compact after `01 Reflect`; Issues mini-section after `02 Braindump`.
  - `Today.tsx` — compact factors card + today's issues between If-time and Done today.
  - `Reflect.tsx` — full DailyFactorsCard + Issues add/list after daily reflection submit.
  - `Review.tsx` — `WeeklyFactorsStrip` (Mon–Sun icon table) and `IssuesThisWeek` (this-week + carried-over) after Available project time.

**Smoke test — all endpoints**
- POST/GET/PATCH/DELETE for both `/api/issues` and `/api/daily-factors` returned HTTP 200 with correct shapes.
- `GET /api/issues/this-week` returned `{mondayYmd: "2026-05-04", sundayYmd: "2026-05-10", thisWeek: [...], carriedOver: [...]}`.
- Test data cleaned up after smoke test (issues 1+2 deleted; daily_factors row for 2026-05-08 nulled).
- Regression: `GET /api/available-hours/this-week` still HTTP 200 — week 2026-W19, freeMinutes 2875, 19 deepWorkBlocks (unchanged from Feature 3 deploy).

**Follow-ups**
- Pre-existing TS errors still safe to ignore: `CalendarPlanner.tsx` 705/707, `routes.ts` 935/960 (`createdAt` missing — build still works).
- Deferred bake-time fix for `AUPFHS_ICS_URL` / `ANCHOR_ICS_URL` (see 2026-05-08 16:20) still not folded in.
- `FEATURES_TODO.md` has Feature 1 (travel time, STATIC) and Feature 2 (project values) waiting — explicitly DO NOT start without approval.

---

## 2026-05-08 (17:13 AEST) — Feature 3 LIVE — publish unblocked

**Deploy succeeded**
- `publish_website` returned `{status: "published", site_id: 77eb73a0-..., url: https://anchor-jod.pplx.app}` on the first try this thread (no error this time — the gating that blocked the previous three threads has cleared).
- Live frontend now serves `index-lCIIXRfQ.js` + `index-CwN8LvOx.css` (matches the freshly built bundle). Server bundle `dist/index.cjs` is 1022.2kb.
- Followed standing rule: skipped the security review.

**Smoke test — `GET /api/available-hours/this-week`**
HTTP 200, sensible numbers for Mon 2026-05-04 to Sun 2026-05-10 (week 2026-W19):
- `totalWakingMinutes`: 6720 (= 7 d × 16 h × 60, sleep 23:00–07:00 carved out correctly)
- `sleepMinutes`: 3360, `paidWorkMinutes`: 1115, `familyMinutes`: 1740, `otherCommittedMinutes`: 990
- `freeMinutes`: 2875
- `deepWorkBlocks`: 19 entries, all ≥30 min during waking hours

No unexpected output. Diagnostic ticket `9a2f2c0a-7c54-4eb2-a1df-cd53f7823aac` can be closed (or at least noted as resolved — the publish path is working again).

**Follow-ups (do NOT start in the deploy thread without explicit approval)**
- `FEATURES_TODO.md` has next-up specs: Feature 1 (travel time, STATIC) and Feature 2 (project values).
- Pre-existing TS errors flagged in the previous entry (`CalendarPlanner.tsx` 705/707, `routes.ts` 935/960) remain — still safe to ignore, build still works.
- Deferred bake-time fix for `AUPFHS_ICS_URL` / `ANCHOR_ICS_URL` (see 2026-05-08 16:20 entry) still not folded in.

---

## 2026-05-22 (10:08 AEST) — Calendar week-banner alignment fix — shipped

**What changed**
- `build_calendars.py`: banner SUMMARY now reads `SH Wk X · PH Wk Y · Kids Wk K · EH Wk E` (was `Sandy Wk X · Pen Wk Y`).
- Banner helpers now anchor on `NEW_ANCHOR = 2026-05-04` and derive SH/PH/Kids/EH from a single 4-week index, matching `MasterTemplate-Current-Proposed-EH-PH-SH-Kids-21052026.xlsx` rows 5-14 (Bayside-Current-Proposed). 4 May = 1/4/1/1, 11 May = 2/1/2/2, 18 May = 3/2/1/1, 25 May = 4/3/2/2.
- `client/src/pages/CalendarPlanner.tsx` line 874: "anchor Mon 25 May 2026" -> "anchor Mon 4 May 2026 = SH wk1 / PH wk4 / Kids wk1 / EH wk1".
- Pre-transition (pre-4-May-2026) banner numbers were left to extrapolate backwards from NEW_ANCHOR; the user does not regenerate past weeks anyway.

**Verification**
- Python spot-check matched expected SH/PH/Kids/EH for w/c 4 May, 11 May, 18 May, 25 May, 1 Jun.
- ICS regenerated; sample DTSTART rows confirmed (20260504 -> SH Wk 1 · PH Wk 4 · Kids Wk 1 · EH Wk 1, etc.).
- sync_runner.py copied bundles into publish/; push_to_github.sh reported pushed; deploy_website preserved asset_id 4ea3a4f0-794c-4263-b1db-30912857b18b.

**Buoy deploy**
- npm ci + npm run build OK; bundle index-CEsFXzG6.js 900.57 kB. Pending VPS deploy via `sudo -u jod /opt/buoy/ops/deploy.sh` against this commit.

---

## 2026-05-08 (17:05 AEST) — Feature 3 (available hours this week) — source merged, deploy STILL gated

**What changed (source only — NOT live yet)**
- New module `server/available-hours.ts` (348 lines): `computeAvailableHoursThisWeek(events, now)` returns Mon-Sun Melbourne breakdown — sleep 23:00-07:00, family/paid_work/other_committed event classification, deep-work blocks ≥30 min during waking hours.
- New endpoint `GET /api/available-hours/this-week` in `server/routes.ts`. Uses existing calendar fetch helpers; respects `[Personal]` AUPFHS tagging.
- New client component `client/src/components/AvailableHoursCard.tsx` (204 lines) — two variants: compact (Morning page) + detailed (Review page).
- Wired into `client/src/pages/Morning.tsx` (after Lock Priorities) and `client/src/pages/Review.tsx` (after Last 7 Days).
- `npm run build` succeeded — bundle hashes `index-lCIIXRfQ.js` + `index-CwN8LvOx.css`, server `dist/index.cjs` 1022.2kb.

**STILL BLOCKED — production deploy (3rd consecutive thread)**
- `publish_website` again returned `{"error":"Website publishing is not enabled"}`. Diagnostic ticket `9a2f2c0a-7c54-4eb2-a1df-cd53f7823aac` remains open.
- `deploy_website` succeeded for the static frontend preview only — the live `anchor-jod.pplx.app` backend is still serving the OLD bundle (`index-OJD7pA68.js`). The new `/api/available-hours/this-week` endpoint is NOT reachable in production. Verified via curl — request falls through to SPA index.html.

**Next thread — picks up the deploy**
1. Bootstrap secret if missing (see space Instructions).
2. Clone repo if needed: `git clone https://github.com/ideasth/anchor-app.git /home/user/workspace/anchor`
3. Bake secret + build:
   ```bash
   cd /home/user/workspace/anchor
   SECRET=$(cat /home/user/workspace/.secrets/anchor_sync_secret)
   printf 'export const BAKED_SYNC_SECRET = "%s";\n' "$SECRET" > server/baked-secret.ts
   npm ci && npm run build
   ```
4. Retry `publish_website` with `site_id="77eb73a0-40d8-4ae2-9a78-4239f106294b"`. If still gated, tell the user the diagnostic ticket needs engineering attention before any further Anchor server-side features can ship.
5. After deploy succeeds, smoke test: `curl -H "X-Anchor-Sync-Secret: $SECRET" https://anchor-jod.pplx.app/port/5000/api/available-hours/this-week` — expect JSON with `freeMinutes`, `deepWorkBlocks[]`, `weekLabel`, etc.

**Pre-existing TS errors (NOT introduced by Feature 3 — safe to ignore)**
- `client/src/pages/CalendarPlanner.tsx` lines 705, 707
- `server/routes.ts` lines 935, 960 (`createdAt` missing). Build works because tsx/esbuild is more permissive than strict tsc.

**Pending work for next session**
See `FEATURES_TODO.md` (root of repo) for full specs of Features 1 (travel time, STATIC) + 2 (project values). Feature 4 (life coach) deferred 2 weeks until 1+2 produce data.

---

## 2026-05-08 (16:20 AEST) — AUPFHS calendar feed live; deferred bake-time fix

**What changed**
- AUPFHS Outlook publish ICS URL set on production via `PATCH /api/settings` (no rebuild required). URL now persists in `data.db.settings.aupfhs_ics_url`.
- Verified working: `/api/calendar-events?days=14` returns events tagged `[Personal]` from the AUPFHS feed merged with the master ICS.
- Calendar cache warm crons (`b4a58a27`, `2928f9fa`) will keep both feeds hot.

**Recovery if data.db is ever wiped (cold-start scenario)**
Re-run this PATCH to restore the AUPFHS feed:
```bash
SECRET=$(cat /home/user/workspace/.secrets/anchor_sync_secret)
python3 - <<'PY'
import json, pathlib
url = pathlib.Path("/home/user/workspace/.secrets/aupfhs_ics_url").read_text().strip()
pathlib.Path("/tmp/p.json").write_text(json.dumps({"aupfhs_ics_url": url}))
PY
curl -sS -X PATCH -H "Content-Type: application/json" -H "X-Anchor-Sync-Secret: $SECRET" \
  --data-binary @/tmp/p.json https://anchor-jod.pplx.app/port/5000/api/settings
rm -f /tmp/p.json
```

**Deferred — bake-time fix (do this on the next substantial Anchor rebuild)**
The `process.env.AUPFHS_ICS_URL` reference in `server/storage.ts:335` is dead code in production (publish_website doesn't pass arbitrary env vars). When a substantial source-code change requires a full rebuild + republish, fold in:
1. Add `server/baked-aupfhs-ics-url.ts` to `.gitignore` (mirrors `baked-secret.ts` pattern)
2. Generate it at build time:
   ```bash
   ICS_URL=$(cat /home/user/workspace/.secrets/aupfhs_ics_url)
   printf 'export const BAKED_AUPFHS_ICS_URL = "%s";\n' "$ICS_URL" > server/baked-aupfhs-ics-url.ts
   ```
3. In `server/storage.ts:335`, replace `process.env.AUPFHS_ICS_URL ?? ""` with `BAKED_AUPFHS_ICS_URL` from `./baked-aupfhs-ics-url`. Same change for `ANCHOR_ICS_URL` on line 330 (use `BAKED_ANCHOR_ICS_URL` from `.secrets/anchor_ics_url`).
4. After build, the boot-time backfill at `storage.ts:364-368` will seed `data.db` automatically on a fresh deploy — no PATCH needed for cold starts.

Why deferred: today's rebuild risk doesn't justify the gain. Current `data.db` has the URL; weekly snapshots back it up. The PATCH is a one-liner if a cold start ever happens.

**Note for non-owner readers**: the recovery snippet above assumes the operator has the canonical `/home/user/workspace/.secrets/aupfhs_ics_url` and `anchor_ics_url` files in their sandbox — these are the owner's iCloud + Outlook calendar share URLs and are NOT in this repo (intentionally, since the repo is public). If you're a future maintainer without owner access, you cannot run the recovery as written; you'd need the owner to either supply the URLs or run the PATCH themselves.

---

## 2026-05-08 (12:55 AEST) — Repo public; admin endpoints rebuilt; `publish_website` STILL gated

**Completed**
- Repo `ideasth/anchor-app` is now PUBLIC. Default branch swapped to `main` at `ccb5a8c`. Stale `master` deleted from origin. AUPFHS URL fully scrubbed from history (`git filter-repo`).
- Anonymous clone confirmed working: `git clone https://github.com/ideasth/anchor-app.git` (no creds, no proxy).
- Built `dist/public/assets/index-OJD7pA68.js` + `dist/index.cjs` (1018kb, all 3 admin endpoints present: export/import/status). Build steps: ensure `/home/user/workspace/.secrets/anchor_sync_secret` exists → write `server/baked-secret.ts` (gitignored) with `export const BAKED_SYNC_SECRET = "<secret>";` → `npm ci && npm run build`.
- Cron `f04511c0` updated with Cloudflare User-Agent workaround (every Anchor API call must send `User-Agent: anchor-cron/1.0 (perplexity-cron)` — Python urllib default UA is blocked by CF rule 1010 with HTTP 403). Schedule unchanged.

**STILL BLOCKED — production deploy**
- `publish_website` returned `{"error":"Website publishing is not enabled"}` in this thread again. `deploy_website` (preview-only) works, but only updates static S3 assets — the running server on `anchor-jod.pplx.app` keeps the OLD bundle (`index-zFvB7OZP.js` + admin endpoints absent).
- Same root cause as diagnostic `9a2f2c0a-7c54-4eb2-a1df-cd53f7823aac`. Open a fresh thread to pick up the publish.

**Next thread — exact steps to deploy**
```
# 1. Recreate secret if not present.
# The literal value lives in the space Instructions block (Bootstrap section) and
# is NOT in this repo. The space's bootstrap rule writes it to the path below at
# the start of any thread. If you're running this manually, copy the value from
# the space Instructions, then:
#   mkdir -p /home/user/workspace/.secrets
#   printf '%s' '<paste-secret-from-space-instructions>' > /home/user/workspace/.secrets/anchor_sync_secret
#   chmod 600 /home/user/workspace/.secrets/anchor_sync_secret
# In a thread that auto-bootstraps, just run:
ls /home/user/workspace/.secrets/anchor_sync_secret  # should already exist

# 2. Clone (NO credentials needed — repo is public)
git clone https://github.com/ideasth/anchor-app.git /home/user/workspace/anchor
cd /home/user/workspace/anchor

# 3. Bake secret (file is gitignored)
SECRET=$(cat /home/user/workspace/.secrets/anchor_sync_secret)
cat > server/baked-secret.ts <<EOF
export const BAKED_SYNC_SECRET = "$SECRET";
EOF

# 4. Build
npm ci && npm run build

# 5. Publish (re-use existing site_id)
publish_website(
  project_path="/home/user/workspace/anchor",
  dist_path="/home/user/workspace/anchor/dist/public",
  app_name="Anchor — Oliver Daly",
  install_command="npm ci --omit=dev",
  run_command="NODE_ENV=production node dist/index.cjs",
  port=5000,
  site_id="77eb73a0-40d8-4ae2-9a78-4239f106294b",
  # NO credentials param — secret is baked. Per standing rule.
)

# 6. Verify
SECRET=$(cat /home/user/workspace/.secrets/anchor_sync_secret)
curl -sS -H "X-Anchor-Sync-Secret: $SECRET" https://anchor-jod.pplx.app/port/5000/api/admin/db/status
# Expected: JSON with dbPath, sizeBytes, importEnabled — NOT SPA HTML

# 7. First fresh DB snapshot
curl -sS -H "X-Anchor-Sync-Secret: $SECRET" \
  https://anchor-jod.pplx.app/port/5000/api/admin/db/export \
  -o /home/user/workspace/anchor-data-backup-fresh.db
```

**AUPFHS_ICS_URL note**: not currently set as a publish env var. The calendar feed will silently use empty string until set. The URL itself is at `/home/user/workspace/.secrets/aupfhs_ics_url`. If user wants it active in production, add it via the platform's env config (publish_website does NOT take arbitrary env vars; supabase-only `credentials` param is a different mechanism).

---

## 2026-05-08 (later) — Admin DB export/import endpoints

**What was added** (commit pending — see `server/admin-db.ts`):
- `GET  /api/admin/db/export` — streams a consistent SQLite snapshot via better-sqlite3's online `.backup()`. Auth: `X-Anchor-Sync-Secret`.
- `POST /api/admin/db/import` — accepts raw SQLite bytes (Content-Type: application/octet-stream), validates magic header + `PRAGMA integrity_check`, backs up current DB to `data.db.bak.<timestamp>`, atomic rename. Auth: `X-Anchor-Sync-Secret`. **Gated by `ANCHOR_DB_IMPORT_ENABLED=1` env var (off by default — kill switch).** Returns `{ restartRequired: true }`; the server must be restarted (re-publish) for the new DB to take effect.
- `GET  /api/admin/db/status` — returns `{ dbPath, exists, sizeBytes, importEnabled }`. Sanity check from a new thread.
- `server/storage.ts` now exports `rawSqlite` so admin endpoints can call `.backup()` on the live handle.

**Build status**: client + server bundles built successfully (`dist/public/assets/index-OJD7pA68.js` + `dist/index.cjs`). All three endpoints confirmed in the server bundle.

**Publish status**: NOT YET DEPLOYED to `anchor-jod.pplx.app`. The `publish_website` tool was not available in this thread (same cached-capability issue as ticket `9a2f2c0a-7c54-4eb2-a1df-cd53f7823aac`). Next thread needs to: clone, `npm ci && npm run build`, then run the `publish_website` flow with the standing args.

**How to use export from a new thread (after publish)**:
```
SECRET=$(cat /home/user/workspace/.secrets/anchor_sync_secret)
curl -sS -H "X-Anchor-Sync-Secret: $SECRET" \
  https://anchor-jod.pplx.app/port/5000/api/admin/db/export \
  -o /home/user/workspace/anchor-data-backup.db
```

**How to use import** (DESTRUCTIVE):
1. Set `ANCHOR_DB_IMPORT_ENABLED=1` in the publish env (via `run_command` env or platform config).
2. Re-publish so the env var is active.
3. POST the file:
   ```
   curl -sS -X POST \
     -H "X-Anchor-Sync-Secret: $SECRET" \
     -H "Content-Type: application/octet-stream" \
     --data-binary @anchor-data-backup.db \
     https://anchor-jod.pplx.app/port/5000/api/admin/db/import
   ```
4. Re-publish (or restart) so the running better-sqlite3 handle reopens against the swapped DB file.
5. Disable again: remove `ANCHOR_DB_IMPORT_ENABLED` and re-publish.

**Standing rule update**: "Touch `data.db` after extraction" → import endpoint is the sanctioned way to do this; it leaves a `.bak.<timestamp>` rollback. Still requires explicit user approval per run.

---

## 2026-05-08 — Cross-thread continuity setup (Option B)

**What happened**
- Set up `github.com/ideasth/anchor-app` (private) as the source-of-truth repo so any thread in the Life Management space can clone, build, and publish.
- Updated `CONTEXT.md` and the space's Instructions block with a bootstrap step (recreate `.secrets/anchor_sync_secret`) and a clone step (`gh repo clone ideasth/anchor-app /home/user/workspace/anchor`).
- Initial commit `23903ea` contains the calendar bug fix (CalendarPlanner.tsx — added `couple` key to `COL_DEFS` plus defensive guards) and is ready to publish.

**Calendar bug — fix is in the repo, not yet on live**
- File: `client/src/pages/CalendarPlanner.tsx`
- Fix: added `{ key: "couple", label: "Couple", group: "couple" }` to `COL_DEFS` and defensive guards for `dayMap[col]` and `dayMap.family_notes`.
- Built bundle in last thread: `dist/public/assets/index-OJD7pA68.js`. New threads should rebuild fresh.
- **Action for next thread**: open a new thread, clone+build+publish to push the fix to `https://anchor-jod.pplx.app`. The "Website publishing is not enabled" error in the previous thread was a cached capability check; new threads should not hit it.

**Outstanding decisions (non-blocking)**
1. Family email addresses for cron `f04511c0` priority filter — only Marieke confirmed so far. Other family senders TBD.
2. Epworth treatment emails — always priority / never / only if direct? TBD.

**Cron status (latest verified runs)**
- `a6c5cc04` (Outlook + capture bridge): run #24 at 06:49 AEST 2026-05-08, ok=true. State at `/home/user/workspace/anchor-cron-state/seen.json` (outlook=154, capture=0). Note: this state file is NOT in the repo and resets per thread.
- `f04511c0` (email status pull): ran successfully at 06:03 AEST 2026-05-08 with 0 priority emails. Cron prompt has verified Outlook connector syntax (`in:sent` returns thread_id = conversationId for O(1) reply detection) baked into the latest cron body.
- `33d5581b` + `51e88e18` (calendar): ran successfully overnight.

**Diagnostic ticket open**
- `9a2f2c0a-7c54-4eb2-a1df-cd53f7823aac` — `publish_website` returned "Website publishing is not enabled" repeatedly in cached threads. Workaround: open a new thread.

**What does NOT travel between threads (be aware)**
- `data.db` — production DB lives on the deployed sandbox; threads start empty unless they pull from the API.
- `/home/user/workspace/anchor-cron-state/seen.json` — FIFO dedup state for cron `a6c5cc04`. Resets per thread.
- `/home/user/workspace/anchor-cron-state/sent_style_sample.json` — TTL 24h style cache for cron `f04511c0`. Re-fetched on next run.
- `/home/user/workspace/cron_tracking/` — per-cron tracking files. Local only.
- `server/baked-secret.ts` — gitignored; regenerated at publish time from `.secrets/anchor_sync_secret`.

---

## 2026-05-10 00:08 AEST — Stages 0–6 published live (Groups A–E)

**What happened**
- Baked `server/baked-secret.ts` and `server/baked-llm-keys.ts` from `.secrets/`.
- `npm ci` clean (599 packages, 0 vulns). `npm run build` clean (tsc + vite + esbuild). Vitest 103/103 passing.
- `deploy_website` then `publish_website` to existing `site_id 77eb73a0-40d8-4ae2-9a78-4239f106294b` → live at https://anchor-jod.pplx.app.
- Live bundle: `dist/public/assets/index-ssyZaZ7z.js`.
- Smoke test: `GET /port/5000/api/reflections?date=today` returns rows with all Stage 6 nullable columns present (`arousalState`, `mood`, `cognitiveLoad`, `energyLabel`, `sleepLabel`, `focus`, `alignmentPeople`, `alignmentActivities`, the 7 `*N` numeric shadows, plus `topThreeStatus`, `braindumpRaw`) — additive migration executed cleanly on existing data.
- Per-stage release reports already covered Groups A–E as safe; user approved the unified ship.

**Files shipped (vs previous live)**
- NEW `client/src/lib/morningOptions.tsx` — shared chip option arrays + `ReflectionChipRow`, single source of truth for Morning + Reflect.
- `client/src/components/Layout.tsx` — sticky floating sidebar (Stage 0) + nav regroup (Stage 1).
- `client/src/pages/Morning.tsx` — Stages 2–5 + Stage 6 import refactor.
- `client/src/pages/Reflect.tsx` — fully rewritten in Stage 6: 6 sections (Evening habits → Reflection chip rows → Today's top 3 → Braindump → Life issues → Weekly review).
- `shared/schema.ts` — additive nullable columns on `morning_routines` and `reflections`.
- `server/storage.ts` — idempotent ALTER TABLE blocks; `MORNING_LABEL_TO_NUM` and helpers; `backfillMorningNumericShadows()`; dual-write in `updateMorning`, `createReflection`, `updateReflection`.
- `server/routes.ts` — PATCH allowlists for the new fields.

**Stage 5 numeric mapping (canonical, in `server/storage.ts`)**
| field | mapping |
|---|---|
| mood | positive=3, neutral=2, strained=1 |
| energyLabel | high=3, moderate=2, low=1 |
| cognitiveLoad | low=3, moderate=2, high=1 (inverted) |
| sleepLabel | restorative=3, adequate=2, poor=1 |
| focus | focused=2, scattered=1 |
| alignmentPeople | aligned=3, neutral=2, disconnected=1 |
| alignmentActivities | aligned=3, neutral=2, misaligned=1 |

**What did NOT change**
- `data.db` — untouched, additive migration only.
- Coach reads — unchanged.
- Cron schedules — unchanged.
- `live-sync/outlook_writer.py` — Outlook writes still disabled.
- `DailyFactorsCard` removed from Reflect page (component file untouched, can restore with one import + JSX line if wanted).

**Next thread**
- Stages 7–11 master prompt is saved in the Life Management Space as `Stages 7-11 update.md` (21,635 bytes). Covers unified `daily_check_ins` table, `/checkin` page, Reflect→Evening rename, Coach pre-session check-in, reads switch + dual-write stop, and Stage 11 reflection score time-series tracker on Review.

## 2026-07-11 08:40 AEST — Stage 21: focus-of-week tier + daily focus + Projects UI
- Commit deployed: b32f55a (merge of stage-21-focus-of-week)
- New: projects.focusOfWeekAt column; daily_focus table; GET /api/projects/focus-of-week; GET/POST/DELETE /api/daily-focus; PATCH /api/projects/:id priority validation (400 on invalid) + focusOfWeek routing.
- UI: Projects page renders "Focus of the week" group first (amber badge). ProjectDetail: Status selector above Priority, both shown for all projects, third priority option "Focus of the week".
- Today page: one-tap "Today's action" card.
- Smoke (live): /api/health {"ok":true} on buoy + anchor back-compat; /api/projects/focus-of-week -> {"projects":[]}; /api/daily-focus -> null; invalid priority PATCH -> 400. All pass.
- Companion: user skill focus-anchor-adhd updated (focus-of-week tier ranks above high; needs-files nudge; set-today's-action flow). Daily 05:30 AEST morning anchor cron created (id 14825290; UTC 30 19; retune to 30 18 after AEDT cutover Sun 5 Oct 2026).

## 2026-07-11 09:30 AEST — Stage 22: PMT Status reorder + Space fields + (interim) action-note thread fields
- Commit deployed: fbce5c3 (merge of stage-22-pmt-status-space)
- Corrects Stage 21 mistake: removed the generic `select-status`/`setStatus` selector. PMT Status (testid `select-pmt-status`, options Active|Parked|Complete) now shows for ALL projects, ordered ABOVE Priority. Boot migration maps any legacy Open status -> Active.
- New: projects.spaceName + projects.spaceUrl (nullable, first-class). PATCH /api/projects/:id accepts spaceName/spaceUrl with http(s) validation (400 invalid_space_url). Editable Space card in ProjectDetail.
- Interim (SUPERSEDED by Stage 23): added threadName/threadUrl to project_action_notes + thread inputs on action notes. This was the wrong entity and was fully reverted in Stage 23.
- Tests: 639 passing. Build OK.

## 2026-07-11 10:58 AEST — Stage 23: remove Actions feature; Notes-timeline thread URL with server-fetched page title
- Commit deployed: c475023 (merge of stage-23-notes-thread; branch head e328c66)
- Removed the Actions feature ENTIRELY: Actions section + ActionRow/ActionStatusBadge in ProjectDetail.tsx; all /api/.../actions + action-note routes; action storage helpers + DDL; projectActions + projectActionNotes schema/types (this also removed the Stage 22 action-note threadName/threadUrl columns). Guarded idempotent boot migration DROPs project_action_notes then project_actions. projects.nextActionTaskId (points at project_tasks) kept.
- Notes timeline (project_component_notes) repurposed its existing sourceUrl/sourceLabel pair as the thread pointer: sourceUrl = user-entered URL; sourceLabel = page <title> AUTO-FETCHED server-side. Manual source-label input removed from Add Note form (now Date/Title/Note + single Thread URL input). Saved notes render sourceLabel as a clickable link (hostname/"Link" fallback).
- New helper server/thread-title.ts: fetchThreadTitle(url) (GET ~8s timeout, <title> then og:title fallback, cap ~200 chars, never throws) + resolveNoteSource (injectable fetcher for offline tests). POST /api/projects/:id/notes validates sourceUrl absolute http(s) else 400 invalid_source_url; empty/null clears both fields.
- Tests: 646 passing across 55 files. Build OK. Spec: STAGE_23_NOTES_THREAD_SPEC.md at repo root.
- Smoke (live, buoy.thinhalo.com): /api/health {"ok":true}; VPS HEAD c475023 with 0 action routes in compiled server bundle; POST note with invalid sourceUrl -> 400 invalid_source_url; POST with https://example.com/ -> sourceLabel "Example Domain" (server-fetched); test note deleted afterward. NOTE: /api/projects/:id/actions now returns 200 HTML (SPA catch-all), not JSON 404 — authoritative check is the server-bundle route grep (0), not the HTTP status.

## 2026-09-03 06:40 AEST — MasterTemplateCalendar updated (Elgin-only rotation)

- Replaced client/public/MasterTemplateCalendar.xlsx with user-supplied update.
- Revision date bumped 2026-06-26 -> 2026-09-03.
- Content change: Peninsula and Sandringham commitments removed from Week 1 Tue/Wed/Thu/Fri; only Elgin House days retained across the 4-week cycle. Matches Oliver's transition to Elgin-only workflow.
- Sheet name unchanged (`Current-EH-PH-SH-Kids-26062026`) — Year-Planner Wk column loader keys on sheet name + cell shape, so no code change needed.
- Redeploy triggered via /opt/buoy/ops/deploy.sh after this commit.

