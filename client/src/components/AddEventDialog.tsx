// AddEventDialog — CalendarPlanner "Add event" affordance.
//
// Two entry modes:
//   1. Pickers — category dropdown, title, all-day toggle, start/end Melbourne
//                wall-clock, location, notes.
//   2. Paste  — free-text natural language ("Coffee with Sam next Thurs 3pm at
//                Higher Ground"). Sent to POST /api/events/parse, which uses
//                Buoy's local AI on the VPS first and Perplexity Sonar only if
//                that is unavailable (Stage 39). Result populates the picker
//                fields for the user to confirm before saving.
//
// Stage 39: calendars are Work / Personal / Social; events can repeat
// (presets plus a custom rule). Edits and deletes apply to the whole series.
//
// Modes share the same underlying form state. Saving POSTs /api/events with
// the four required fields; server enforces validation and category enum.

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Loader2, Sparkles } from "lucide-react";
import {
  buildRrule,
  describeRrule,
  defaultRepeatSpec,
  specFromRrule,
  dayCodeOf,
  weekdayOrdinal,
  type RepeatSpec,
  type RepeatPreset,
} from "@shared/recurrence";

type Category = "oliver_work" | "oliver_personal" | "social";

const CATEGORY_LABEL: Record<Category, string> = {
  oliver_work: "Work",
  oliver_personal: "Personal",
  social: "Social",
};

const WEEKDAY_BUTTONS: Array<{ code: string; label: string }> = [
  { code: "MO", label: "M" },
  { code: "TU", label: "T" },
  { code: "WE", label: "W" },
  { code: "TH", label: "T" },
  { code: "FR", label: "F" },
  { code: "SA", label: "S" },
  { code: "SU", label: "S" },
];
const ORDINAL_WORD = ["", "first", "second", "third", "fourth", "fourth"];
const DAY_WORD: Record<string, string> = {
  MO: "Monday", TU: "Tuesday", WE: "Wednesday", TH: "Thursday", FR: "Friday", SA: "Saturday", SU: "Sunday",
};

// Convert a Melbourne wall-clock "YYYY-MM-DDTHH:mm" string to a UTC ISO. The
// browser's runtime timezone is trustworthy for its own user, so we build a
// Date in local time then read toISOString(). This assumes the user's device
// clock is set to Melbourne (or a timezone with the same offset as Melbourne
// on the chosen date), which is true for Oliver on his primary devices.
function melbourneLocalToUtc(local: string, allDay: boolean): string {
  if (!local) return "";
  if (allDay) {
    // Store as floating midnight in UTC (matches how build_calendars.py emits
    // DATE-valued VEVENT DTSTART).
    return new Date(local + "T00:00:00Z").toISOString();
  }
  // Interpret the local wall-clock in the browser's timezone (which is
  // Australia/Melbourne on Oliver's devices).
  const d = new Date(local);
  return d.toISOString();
}

function utcIsoToMelbourneLocalInput(iso: string, allDay: boolean): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (allDay) {
    // For all-day, read the UTC calendar date directly.
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  // Show the browser's local wall-clock (Melbourne on Oliver's devices).
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day}T${hh}:${mm}`;
}

// Default: 09:00 today (Melbourne) for 1 hour.
function defaultStartLocal(): string {
  const d = new Date();
  d.setHours(9, 0, 0, 0);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}T09:00`;
}
function addOneHour(local: string): string {
  if (!local) return "";
  const d = new Date(local);
  d.setHours(d.getHours() + 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day}T${hh}:${mm}`;
}

export interface AddEventDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Optional edit context — when present, dialog opens in edit mode and PATCHes on save.
  editingId?: number | null;
  initial?: {
    category: Category;
    title: string;
    start_utc: string;
    end_utc: string;
    all_day: boolean;
    location: string;
    notes: string;
    rrule?: string | null;
  } | null;
}

export function AddEventDialog({
  open,
  onOpenChange,
  editingId,
  initial,
}: AddEventDialogProps) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isEdit = !!editingId;

  const [mode, setMode] = useState<"pickers" | "paste">("pickers");
  const [category, setCategory] = useState<Category>("oliver_work");
  const [title, setTitle] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [startLocal, setStartLocal] = useState(defaultStartLocal());
  const [endLocal, setEndLocal] = useState(addOneHour(defaultStartLocal()));
  const [location, setLocation] = useState("");
  const [notes, setNotes] = useState("");
  const [repeat, setRepeat] = useState<RepeatSpec>(defaultRepeatSpec());
  const [parseEngine, setParseEngine] = useState<"local" | "sonar" | null>(null);

  const [pasteText, setPasteText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);

  const [saving, setSaving] = useState(false);

  // Reset when opened.
  useEffect(() => {
    if (!open) return;
    if (initial) {
      setCategory(initial.category);
      setTitle(initial.title);
      setAllDay(initial.all_day);
      setStartLocal(utcIsoToMelbourneLocalInput(initial.start_utc, initial.all_day));
      setEndLocal(utcIsoToMelbourneLocalInput(initial.end_utc, initial.all_day));
      setLocation(initial.location);
      setNotes(initial.notes);
      setRepeat(specFromRrule(initial.rrule ?? null));
      setMode("pickers");
    } else {
      setCategory("oliver_work");
      setTitle("");
      setAllDay(false);
      const s = defaultStartLocal();
      setStartLocal(s);
      setEndLocal(addOneHour(s));
      setLocation("");
      setNotes("");
      setRepeat(defaultRepeatSpec());
      setMode("pickers");
    }
    setParseEngine(null);
    setPasteText("");
    setParseWarnings([]);
    setParsing(false);
    setSaving(false);
  }, [open, initial]);

  // When start changes, if end < start snap end to start + 1h.
  useEffect(() => {
    if (!startLocal || !endLocal) return;
    if (allDay) return;
    if (new Date(endLocal) <= new Date(startLocal)) {
      setEndLocal(addOneHour(startLocal));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startLocal, allDay]);

  async function runParse() {
    if (!pasteText.trim()) return;
    setParsing(true);
    setParseWarnings([]);
    try {
      const r = await apiRequest("POST", "/api/events/parse", {
        text: pasteText.trim(),
        referenceDate: new Date().toISOString(),
      });
      const data = await r.json();
      if (!r.ok) {
        toast({
          title: "Couldn't parse that",
          description: data.error || "Try rephrasing or use the pickers.",
          variant: "destructive",
        });
        return;
      }
      setTitle(data.title || "");
      setAllDay(!!data.all_day);
      setStartLocal(utcIsoToMelbourneLocalInput(data.start_utc, !!data.all_day));
      setEndLocal(utcIsoToMelbourneLocalInput(data.end_utc, !!data.all_day));
      setLocation(data.location || "");
      setNotes(data.notes || "");
      if (data.category === "oliver_work" || data.category === "oliver_personal" || data.category === "social") {
        setCategory(data.category);
      }
      setRepeat(specFromRrule(data.rrule ?? null));
      setParseEngine(data.engine === "local" || data.engine === "sonar" ? data.engine : null);
      setParseWarnings(Array.isArray(data.warnings) ? data.warnings : []);
      setMode("pickers");
      if (data.confidence === "low") {
        toast({
          title: "Low confidence parse",
          description: "Please check the fields before saving.",
        });
      }
    } catch (err: any) {
      toast({
        title: "Parse request failed",
        description: String(err?.message ?? err),
        variant: "destructive",
      });
    } finally {
      setParsing(false);
    }
  }

  async function save() {
    if (!title.trim()) {
      toast({ title: "Title required", variant: "destructive" });
      return;
    }
    if (!startLocal || !endLocal) {
      toast({ title: "Start and end required", variant: "destructive" });
      return;
    }
    const startYmd = startLocal.slice(0, 10);
    const rrule = buildRrule(repeat, startYmd);
    const body = {
      category,
      rrule,
      title: title.trim(),
      start_utc: melbourneLocalToUtc(startLocal, allDay),
      end_utc: melbourneLocalToUtc(
        allDay ? endLocal : endLocal,
        allDay,
      ),
      all_day: allDay,
      location: location.trim() || null,
      notes: notes.trim() || null,
    };
    setSaving(true);
    try {
      const url = isEdit ? `/api/events/${editingId}` : "/api/events";
      const method = isEdit ? "PATCH" : "POST";
      const r = await apiRequest(method, url, body);
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        toast({
          title: isEdit ? "Update failed" : "Save failed",
          description: err.error || `HTTP ${r.status}`,
          variant: "destructive",
        });
        return;
      }
      toast({
        title: isEdit ? "Event updated" : "Event added",
        description: `${CATEGORY_LABEL[category]} — ${title.trim()}${rrule ? ` (${describeRrule(rrule, startYmd)})` : ""}`,
      });
      qc.invalidateQueries({ queryKey: ["/api/planner/events"] });
      qc.invalidateQueries({ queryKey: ["/api/today-events"] });
      qc.invalidateQueries({ queryKey: ["/api/events"] });
      onOpenChange(false);
    } catch (err: any) {
      toast({
        title: "Network error",
        description: String(err?.message ?? err),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  const startInputType = allDay ? "date" : "datetime-local";
  const endInputType = allDay ? "date" : "datetime-local";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" data-testid="add-event-dialog">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit event" : "Add event"}</DialogTitle>
        </DialogHeader>

        {!isEdit && (
          <div className="flex gap-1 border rounded-md p-1 bg-muted/30">
            <button
              type="button"
              className={
                "flex-1 text-xs py-1 rounded " +
                (mode === "pickers"
                  ? "bg-background font-medium shadow-sm"
                  : "text-muted-foreground")
              }
              onClick={() => setMode("pickers")}
            >
              Pickers
            </button>
            <button
              type="button"
              className={
                "flex-1 text-xs py-1 rounded flex items-center justify-center gap-1 " +
                (mode === "paste"
                  ? "bg-background font-medium shadow-sm"
                  : "text-muted-foreground")
              }
              onClick={() => setMode("paste")}
            >
              <Sparkles className="h-3 w-3" />
              Paste free text
            </button>
          </div>
        )}

        {mode === "paste" && !isEdit ? (
          <div className="space-y-3">
            <div>
              <Label htmlFor="paste-text">
                Describe the event in your own words
              </Label>
              <Textarea
                id="paste-text"
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="e.g. Coffee with Sam next Thursday 3pm at Higher Ground for 30 min"
                rows={4}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Read by Buoy's own AI on the server (Perplexity Sonar only if
                that is unavailable). On iPhone, tap the keyboard microphone to
                speak instead of typing. You'll confirm the fields before saving.
              </p>
            </div>
            <div className="flex justify-end">
              <Button
                onClick={runParse}
                disabled={parsing || !pasteText.trim()}
                data-testid="button-parse-event"
              >
                {parsing ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                    Parsing… (up to a minute)
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4 mr-1" />
                    Parse
                  </>
                )}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {parseEngine && (
              <p className="text-xs text-muted-foreground" data-testid="text-parse-engine">
                {parseEngine === "local"
                  ? "Read by Buoy's local AI. Please check the details."
                  : "Read by Perplexity Sonar (Buoy's local AI was unavailable). Please check the details."}
              </p>
            )}
            {parseWarnings.length > 0 && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                <div className="font-medium mb-1">Assumptions made:</div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {parseWarnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <Label htmlFor="category">Calendar</Label>
              <Select
                value={category}
                onValueChange={(v) => setCategory(v as Category)}
              >
                <SelectTrigger id="category" data-testid="select-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="oliver_work">Work</SelectItem>
                  <SelectItem value="oliver_personal">Personal</SelectItem>
                  <SelectItem value="social">Social</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="title">Title</Label>
              <Input
                id="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Coffee with Sam"
                maxLength={200}
                data-testid="input-title"
              />
            </div>

            <div className="flex items-center justify-between">
              <Label htmlFor="all-day">All day</Label>
              <Switch
                id="all-day"
                checked={allDay}
                onCheckedChange={setAllDay}
                data-testid="switch-all-day"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label htmlFor="start">Start (Melbourne)</Label>
                <Input
                  id="start"
                  type={startInputType}
                  value={
                    allDay
                      ? startLocal.slice(0, 10)
                      : startLocal
                  }
                  onChange={(e) => {
                    const v = e.target.value;
                    setStartLocal(allDay ? v : v);
                  }}
                  data-testid="input-start"
                />
              </div>
              <div>
                <Label htmlFor="end">End (Melbourne)</Label>
                <Input
                  id="end"
                  type={endInputType}
                  value={
                    allDay
                      ? endLocal.slice(0, 10)
                      : endLocal
                  }
                  onChange={(e) => {
                    const v = e.target.value;
                    setEndLocal(allDay ? v : v);
                  }}
                  data-testid="input-end"
                />
              </div>
            </div>

            <RepeatEditor
              spec={repeat}
              onChange={setRepeat}
              startYmd={startLocal.slice(0, 10)}
              isEdit={isEdit}
            />

            <div>
              <Label htmlFor="location">Location</Label>
              <Input
                id="location"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Optional"
                maxLength={300}
                data-testid="input-location"
              />
            </div>

            <div>
              <Label htmlFor="notes">Notes</Label>
              <Textarea
                id="notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional"
                rows={2}
                maxLength={2000}
                data-testid="input-notes"
              />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            onClick={save}
            disabled={saving || mode === "paste"}
            data-testid="button-save-event"
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                Saving…
              </>
            ) : isEdit ? (
              "Update event"
            ) : (
              "Save event"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Stage 39 — repeat editor (presets + custom).
// ---------------------------------------------------------------------------

function RepeatEditor({
  spec,
  onChange,
  startYmd,
  isEdit,
}: {
  spec: RepeatSpec;
  onChange: (s: RepeatSpec) => void;
  startYmd: string;
  isEdit: boolean;
}) {
  const set = (patch: Partial<RepeatSpec>) => onChange({ ...spec, ...patch });
  const validStart = /^\d{4}-\d{2}-\d{2}$/.test(startYmd);
  const rule = validStart ? buildRrule(spec, startYmd) : null;
  const startCode = validStart ? dayCodeOf(startYmd) : "MO";
  const ord = validStart ? weekdayOrdinal(startYmd) : { n: 1, isLast: false };

  return (
    <div className="space-y-2" data-testid="repeat-editor">
      <div>
        <Label htmlFor="repeat">Repeat</Label>
        <Select
          value={spec.preset}
          onValueChange={(v) => {
            const preset = v as RepeatPreset;
            if (preset === "custom" && spec.preset !== "custom") {
              set({ preset, freq: "WEEKLY", interval: 1, byDay: validStart ? [startCode] : [] });
            } else {
              set({ preset });
            }
          }}
        >
          <SelectTrigger id="repeat" data-testid="select-repeat">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Does not repeat</SelectItem>
            <SelectItem value="daily">Every day</SelectItem>
            <SelectItem value="weekly">Every week</SelectItem>
            <SelectItem value="fortnightly">Every fortnight</SelectItem>
            <SelectItem value="monthly">Every month</SelectItem>
            <SelectItem value="yearly">Every year</SelectItem>
            <SelectItem value="custom">Custom…</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {spec.preset === "custom" && (
        <div className="rounded-md border p-2 space-y-2" data-testid="repeat-custom">
          <div className="flex items-center gap-2">
            <span className="text-sm">Every</span>
            <Input
              type="number"
              min={1}
              max={99}
              value={spec.interval}
              onChange={(e) => set({ interval: Math.max(1, Math.min(99, parseInt(e.target.value, 10) || 1)) })}
              className="w-16"
              aria-label="Repeat interval"
              data-testid="input-repeat-interval"
            />
            <Select value={spec.freq} onValueChange={(v) => set({ freq: v as RepeatSpec["freq"] })}>
              <SelectTrigger className="w-32" data-testid="select-repeat-freq">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="DAILY">{spec.interval === 1 ? "day" : "days"}</SelectItem>
                <SelectItem value="WEEKLY">{spec.interval === 1 ? "week" : "weeks"}</SelectItem>
                <SelectItem value="MONTHLY">{spec.interval === 1 ? "month" : "months"}</SelectItem>
                <SelectItem value="YEARLY">{spec.interval === 1 ? "year" : "years"}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {spec.freq === "WEEKLY" && (
            <div className="flex gap-1" role="group" aria-label="Repeat on">
              {WEEKDAY_BUTTONS.map((d) => {
                const on = spec.byDay.includes(d.code);
                return (
                  <button
                    key={d.code}
                    type="button"
                    aria-pressed={on}
                    aria-label={DAY_WORD[d.code]}
                    onClick={() =>
                      set({ byDay: on ? spec.byDay.filter((c) => c !== d.code) : [...spec.byDay, d.code] })
                    }
                    className={
                      "h-8 w-8 rounded-full text-xs border " +
                      (on ? "bg-primary text-primary-foreground border-primary" : "bg-background text-foreground")
                    }
                    data-testid={`button-repeat-day-${d.code}`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          )}

          {spec.freq === "MONTHLY" && (
            <Select value={spec.monthlyMode} onValueChange={(v) => set({ monthlyMode: v as RepeatSpec["monthlyMode"] })}>
              <SelectTrigger data-testid="select-repeat-monthly">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="day">On day {validStart ? +startYmd.slice(8, 10) : "—"}</SelectItem>
                {ord.n <= 4 && (
                  <SelectItem value="nth">On the {ORDINAL_WORD[ord.n]} {DAY_WORD[startCode]}</SelectItem>
                )}
                {ord.isLast && (
                  <SelectItem value="last">On the last {DAY_WORD[startCode]}</SelectItem>
                )}
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {spec.preset !== "none" && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Ends</span>
          <Select value={spec.ends} onValueChange={(v) => set({ ends: v as RepeatSpec["ends"] })}>
            <SelectTrigger className="w-32" data-testid="select-repeat-ends">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="never">Never</SelectItem>
              <SelectItem value="until">On date</SelectItem>
              <SelectItem value="count">After</SelectItem>
            </SelectContent>
          </Select>
          {spec.ends === "until" && (
            <Input
              type="date"
              value={spec.until}
              min={validStart ? startYmd : undefined}
              onChange={(e) => set({ until: e.target.value })}
              className="w-40"
              aria-label="Repeat until"
              data-testid="input-repeat-until"
            />
          )}
          {spec.ends === "count" && (
            <>
              <Input
                type="number"
                min={1}
                max={999}
                value={spec.count}
                onChange={(e) => set({ count: Math.max(1, Math.min(999, parseInt(e.target.value, 10) || 1)) })}
                className="w-20"
                aria-label="Number of times"
                data-testid="input-repeat-count"
              />
              <span className="text-sm">times</span>
            </>
          )}
        </div>
      )}

      {rule && (
        <p className="text-xs text-muted-foreground" data-testid="text-repeat-summary">
          {describeRrule(rule, startYmd)}
          {isEdit ? ". Changes apply to every event in the series." : "."}
        </p>
      )}
    </div>
  );
}
