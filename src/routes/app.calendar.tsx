import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Plus,
  Trash2,
  Calendar as CalendarIcon,
  Clock,
  MapPin,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Hash,
  ExternalLink,
  CheckCircle2,
  List,
  LayoutGrid,
  BookOpen,
  ClipboardList,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/lib/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  calendarEventsQuery,
  subjectsQuery,
  tasksQuery,
  addCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
  addTask,
  updateTask,
  formatTaskDisplay,
  SUBJECT_COLORS,
  KIND_LABEL,
  type CalendarEvent,
  type Task,
} from "@/lib/data";

const COMPACT_KIND_LABEL: Record<string, string> = {
  assignment: "Assign",
  pre_read: "Pre-read",
  post_read: "Post-read",
  announcement: "Notice",
};
import {
  DEFAULT_INTEGRATION_CONFIG,
  getLocalIntegrationConfig,
  isGoogleTokenValid,
  loadIntegrationConfig,
  requestFreshGoogleCalendarToken,
  saveIntegrationConfig,
  type IntegrationConfig,
} from "@/lib/integrationsConfig";
import { fetchGoogleCalendarList, syncRealGoogleCalendar } from "@/lib/autoSync";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/app/calendar")({ component: CalendarPage });

function getMondayOfWeek(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day; // Monday as start of week
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatTimeRange(startIso: string, endIso?: string): string {
  const s = new Date(startIso);
  const startStr = s.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (!endIso || endIso === startIso) return startStr;
  const e = new Date(endIso);
  if (isNaN(e.getTime()) || e.getTime() <= s.getTime()) return startStr;
  const endStr = e.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `${startStr} – ${endStr}`;
}

function CalendarPage() {
  const { data: events = [], isLoading: eventsLoading } = useQuery(calendarEventsQuery);
  const { data: subjects = [] } = useQuery(subjectsQuery);
  const { data: tasks = [] } = useQuery(tasksQuery);
  const qc = useQueryClient();

  const [config, setConfig] = useState<IntegrationConfig>(() =>
    auth.currentUser ? getLocalIntegrationConfig(auth.currentUser.uid) : DEFAULT_INTEGRATION_CONFIG
  );
  const [syncingGoogle, setSyncingGoogle] = useState(false);
  const [viewMode, setViewMode] = useState<"week" | "list">("week");
  const [itemTypeFilter, setItemTypeFilter] = useState<"all" | "classes" | "tasks">("all");
  const [weekStart, setWeekStart] = useState<Date>(() => getMondayOfWeek(new Date()));
  const [subjectFilter, setSubjectFilter] = useState<string>("all");

  // Add event dialog
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    title: "",
    subject_id: "none",
    start_at: "",
    end_at: "",
    location: "",
    type: "class" as "class" | "exam" | "deadline" | "meeting",
  });

  // Event detail / Slack-linking modal
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [quickTaskTitle, setQuickTaskTitle] = useState("");
  const [quickTaskKind, setQuickTaskKind] = useState<"pre_read" | "post_read" | "assignment">("pre_read");

  // Calendar selector modal
  const [calendarsModalOpen, setCalendarsModalOpen] = useState(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) return;
      const loaded = await loadIntegrationConfig(user.uid);
      setConfig(loaded);
    });
    return () => unsub();
  }, []);

  const bySubject = useMemo(
    () => Object.fromEntries(subjects.map((s) => [s.id, s])),
    [subjects]
  );

  // Only Subjects that actually appear on the Google Calendar
  const calendarSubjectIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ev of events) {
      if (ev.subject_id) ids.add(ev.subject_id);
    }
    return ids;
  }, [events]);

  const calendarTasks = useMemo(() => {
    const base = tasks.filter((t) => {
      if (!t.due_at) return false;
      if (calendarSubjectIds.size > 0) {
        return Boolean(t.subject_id && calendarSubjectIds.has(t.subject_id));
      }
      return true;
    });
    if (subjectFilter === "all") return base;
    if (subjectFilter === "unlinked") return base.filter((t) => !t.subject_id);
    return base.filter((t) => t.subject_id === subjectFilter);
  }, [tasks, calendarSubjectIds, subjectFilter]);

  const filteredEvents = useMemo(() => {
    if (subjectFilter === "all") return events;
    if (subjectFilter === "unlinked") return events.filter((e) => !e.subject_id);
    return events.filter((e) => e.subject_id === subjectFilter);
  }, [events, subjectFilter]);

  const weekDays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(weekStart);
      d.setDate(d.getDate() + i);
      return d;
    });
  }, [weekStart]);

  const groupedUpcoming = useMemo(() => {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const minTs = todayStart.getTime() - 24 * 60 * 60 * 1000;

    type UnifiedRow =
      | { kind: "event"; ts: number; dateStr: string; event: CalendarEvent }
      | { kind: "task"; ts: number; dateStr: string; task: Task };

    const rows: UnifiedRow[] = [];
    if (itemTypeFilter !== "tasks") {
      for (const ev of filteredEvents) {
        const ts = new Date(ev.start_at).getTime();
        if (ts >= minTs) rows.push({ kind: "event", ts, dateStr: ev.start_at, event: ev });
      }
    }
    if (itemTypeFilter !== "classes") {
      for (const t of calendarTasks) {
        if (!t.due_at) continue;
        const ts = new Date(t.due_at).getTime();
        if (ts >= minTs) rows.push({ kind: "task", ts, dateStr: t.due_at, task: t });
      }
    }
    rows.sort((a, b) => a.ts - b.ts);

    const groups: { label: string; dateKey: string; items: UnifiedRow[] }[] = [];
    const map = new Map<string, UnifiedRow[]>();

    for (const r of rows) {
      const d = new Date(r.dateStr);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(r);
    }

    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    for (const [key, items] of map.entries()) {
      const firstItem = items[0];
      if (!firstItem) continue;
      const d = new Date(firstItem.dateStr);
      let label = d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
      if (isSameDay(d, today)) label = `Today · ${label}`;
      else if (isSameDay(d, tomorrow)) label = `Tomorrow · ${label}`;
      groups.push({ label, dateKey: key, items });
    }
    return groups;
  }, [filteredEvents, calendarTasks, itemTypeFilter]);

  async function toggleCalendarTask(t: Task) {
    const done = t.status !== "done";
    try {
      await updateTask(t.id, {
        status: done ? "done" : "todo",
        completed_at: done ? new Date().toISOString() : null,
      });
      qc.invalidateQueries({ queryKey: ["tasks"] });
    } catch (err: any) {
      toast.error(err.message || "Failed to update task");
    }
  }

  async function handleConnectOrSyncGoogle(forceRefresh = false, customSelectedIds?: string[]) {
    const user = auth.currentUser;
    if (!user) {
      toast.error("Please log in first.");
      return;
    }

    setSyncingGoogle(true);
    try {
      let currentCfg = config;
      let token = currentCfg.googleAccessToken || "";

      if (forceRefresh || !isGoogleTokenValid(currentCfg)) {
        const fresh = await requestFreshGoogleCalendarToken(currentCfg.googleEmail || user.email || undefined);
        token = fresh.accessToken;
        currentCfg = await saveIntegrationConfig(user.uid, currentCfg, {
          googleConnected: true,
          googleEmail: fresh.email,
          googleAccessToken: fresh.accessToken,
          googleTokenExpiresAt: fresh.expiresAt,
        });
        setConfig(currentCfg);
      }

      let report;
      try {
        report = await syncRealGoogleCalendar(
          token,
          customSelectedIds ?? currentCfg.googleSelectedCalendarIds
        );
      } catch (err: any) {
        if (err?.status === 401) {
          // Token rejected by Google: silently re-prompt once to get a valid token
          const fresh = await requestFreshGoogleCalendarToken(currentCfg.googleEmail || user.email || undefined);
          token = fresh.accessToken;
          currentCfg = await saveIntegrationConfig(user.uid, currentCfg, {
            googleConnected: true,
            googleEmail: fresh.email,
            googleAccessToken: fresh.accessToken,
            googleTokenExpiresAt: fresh.expiresAt,
          });
          setConfig(currentCfg);
          report = await syncRealGoogleCalendar(
            token,
            customSelectedIds ?? currentCfg.googleSelectedCalendarIds
          );
        } else {
          throw err;
        }
      }

      const selectedIds =
        customSelectedIds && customSelectedIds.length > 0
          ? customSelectedIds
          : currentCfg.googleSelectedCalendarIds && currentCfg.googleSelectedCalendarIds.length > 0
          ? currentCfg.googleSelectedCalendarIds
          : report.calendarsSynced.map((c) => c.id);

      const updated = await saveIntegrationConfig(user.uid, currentCfg, {
        googleConnected: true,
        googleLastSyncAt: new Date().toISOString(),
        googleCalendars: report.calendarsSynced,
        googleSelectedCalendarIds: selectedIds,
      });
      setConfig(updated);

      await Promise.all([
        qc.invalidateQueries({ queryKey: ["calendarEvents"] }),
        qc.invalidateQueries({ queryKey: ["tasks"] }),
      ]);

      toast.success(
        `Google Calendar synced (${report.calendarsSynced.length} calendar${
          report.calendarsSynced.length === 1 ? "" : "s"
        }): ${report.events} new events, ${report.updatedEvents} updated, ${report.tasks} readings/deadlines added.`
      );
    } catch (err: any) {
      if (err?.code === "auth/popup-closed-by-user") {
        toast.info("Google authorization popup was closed.");
      } else {
        toast.error(err?.message || "Failed to sync Google Calendar");
      }
    } finally {
      setSyncingGoogle(false);
    }
  }

  async function handleOpenCalendarPicker() {
    const user = auth.currentUser;
    if (!user) return;
    setCalendarsModalOpen(true);
    if (isGoogleTokenValid(config) && config.googleAccessToken) {
      try {
        const list = await fetchGoogleCalendarList(config.googleAccessToken);
        const updated = await saveIntegrationConfig(user.uid, config, {
          googleCalendars: list,
          googleSelectedCalendarIds:
            config.googleSelectedCalendarIds?.length ? config.googleSelectedCalendarIds : list.map((c) => c.id),
        });
        setConfig(updated);
      } catch {
        // Keep cached calendars
      }
    }
  }

  async function toggleCalendarSelection(calId: string) {
    const user = auth.currentUser;
    if (!user) return;
    const currentIds = config.googleSelectedCalendarIds || (config.googleCalendars || []).map((c) => c.id);
    const exists = currentIds.includes(calId);
    const nextIds = exists ? currentIds.filter((id) => id !== calId) : [...currentIds, calId];
    const updated = await saveIntegrationConfig(user.uid, config, {
      googleSelectedCalendarIds: nextIds,
    });
    setConfig(updated);
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    try {
      await addCalendarEvent({
        title: f.title,
        subject_id: f.subject_id === "none" ? null : f.subject_id,
        start_at: new Date(f.start_at).toISOString(),
        end_at: f.end_at ? new Date(f.end_at).toISOString() : new Date(f.start_at).toISOString(),
        location: f.location || null,
        type: f.type,
      });
      toast.success("Schedule item added");
      qc.invalidateQueries({ queryKey: ["calendarEvents"] });
      setF({ title: "", subject_id: "none", start_at: "", end_at: "", location: "", type: "class" });
      setOpen(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to add event");
    }
  }

  async function handleDelete(id: string) {
    try {
      await deleteCalendarEvent(id);
      toast.success("Schedule item removed");
      if (selectedEvent?.id === id) setSelectedEvent(null);
      qc.invalidateQueries({ queryKey: ["calendarEvents"] });
    } catch (err: any) {
      toast.error(err.message || "Failed to remove event");
    }
  }

  async function handleLinkSubject(eventId: string, subjectId: string) {
    const nextSubj = subjectId === "none" ? null : subjectId;
    try {
      await updateCalendarEvent(eventId, { subject_id: nextSubj });
      setSelectedEvent((prev) => (prev ? { ...prev, subject_id: nextSubj } : null));
      qc.invalidateQueries({ queryKey: ["calendarEvents"] });
      toast.success("Linked calendar class to Slack subject!");
    } catch (err: any) {
      toast.error(err.message || "Failed to update subject link");
    }
  }

  async function handleQuickAddTask(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEvent || !quickTaskTitle.trim()) return;
    try {
      await addTask({
        title: quickTaskTitle.trim(),
        kind: quickTaskKind,
        priority: "medium",
        status: "todo",
        notes: `Linked to class: ${selectedEvent.title}`,
        source: "Schedule",
        subject_id: selectedEvent.subject_id || null,
        due_at: selectedEvent.start_at,
      });
      setQuickTaskTitle("");
      qc.invalidateQueries({ queryKey: ["tasks"] });
      toast.success("Task added & linked to this class!");
    } catch (err: any) {
      toast.error(err.message || "Failed to add task");
    }
  }

  const today = new Date();
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);

  const selectedSubject = selectedEvent?.subject_id ? bySubject[selectedEvent.subject_id] : null;
  const relatedTasks = selectedEvent?.subject_id
    ? tasks.filter((t) => t.subject_id === selectedEvent.subject_id && t.status !== "done")
    : [];

  return (
    <div className="min-w-0 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-3xl font-extrabold">Academic Schedule</h1>
          <p className="mt-1 break-words text-sm text-muted-foreground">
            Your Google Calendar timetable linked directly with your Slack course subjects.
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div className="flex flex-wrap rounded-md border bg-background p-0.5">
            {(
              [
                { id: "all", label: "All" },
                { id: "classes", label: "Classes" },
                { id: "tasks", label: `Assignments (${calendarTasks.length})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setItemTypeFilter(opt.id)}
                className={cn(
                  "rounded px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap",
                  itemTypeFilter === opt.id ? "bg-cta text-cta-foreground" : "text-muted-foreground hover:text-foreground"
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="flex rounded-md border bg-background p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("week")}
              className={cn(
                "flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold transition-colors",
                viewMode === "week" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" /> Week
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={cn(
                "flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold transition-colors",
                viewMode === "list" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <List className="h-3.5 w-3.5" /> Upcoming
            </button>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm">
                <Plus className="h-4 w-4 mr-1" /> Add Item
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle className="pr-8">Add Class or Event</DialogTitle>
              </DialogHeader>
              <form onSubmit={handleAdd} className="min-w-0 space-y-4">
                <div className="space-y-1.5">
                  <Label>Event / Class Title</Label>
                  <Input required placeholder="e.g. Consumer Behavior Lecture" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label>Type</Label>
                    <Select value={f.type} onValueChange={(v: any) => setF({ ...f, type: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="class">Class</SelectItem>
                        <SelectItem value="exam">Exam</SelectItem>
                        <SelectItem value="deadline">Project Deadline</SelectItem>
                        <SelectItem value="meeting">Study Group / Meeting</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label>Subject (Slack Channel)</Label>
                    <Select value={f.subject_id} onValueChange={(v) => setF({ ...f, subject_id: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No subject</SelectItem>
                        {subjects.map((s) => (
                          <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label>Starts At</Label>
                    <Input type="datetime-local" required value={f.start_at} onChange={(e) => setF({ ...f, start_at: e.target.value })} />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label>Ends At</Label>
                    <Input type="datetime-local" value={f.end_at} onChange={(e) => setF({ ...f, end_at: e.target.value })} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label>Location / Room / Meet Link</Label>
                  <Input placeholder="e.g. Hall B or Google Meet URL" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} />
                </div>
                <Button type="submit" variant="cta" className="w-full">Save to Schedule</Button>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Google Calendar Live Attachment Bar */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-4 rounded-lg border bg-background p-4 shadow-sm">
        <div className="flex min-w-0 items-center gap-3">
          <div className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-md",
            config.googleConnected ? "bg-emerald-50 text-emerald-600" : "bg-primary/10 text-primary"
          )}>
            <CalendarIcon className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-sm">
                {config.googleConnected ? "Google Calendar Attached" : "Google Calendar Not Attached"}
              </span>
              {config.googleConnected && (
                <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                  <CheckCircle2 className="h-3 w-3 shrink-0" /> <span className="truncate">{config.googleEmail || "Connected"}</span>
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {config.googleConnected ? (
                <>
                  {config.googleLastSyncAt
                    ? `Last synced ${new Date(config.googleLastSyncAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
                    : "Ready to pull your primary & shared Google Calendars"}
                  {config.googleCalendars && config.googleCalendars.length > 0
                    ? ` · ${(config.googleSelectedCalendarIds?.length || config.googleCalendars.length)}/${config.googleCalendars.length} calendars active`
                    : ""}
                </>
              ) : (
                "Attach your Google Calendar to automatically pull classes, reading blocks, and exams."
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {config.googleConnected && (
            <Button variant="outline" size="sm" onClick={handleOpenCalendarPicker}>
              <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5" /> Calendars
            </Button>
          )}
          <Button
            variant="cta"
            size="sm"
            onClick={() => handleConnectOrSyncGoogle(!config.googleConnected)}
            disabled={syncingGoogle}
          >
            <RefreshCw className={cn("h-3.5 w-3.5 mr-1.5", syncingGoogle && "animate-spin")} />
            {syncingGoogle
              ? "Syncing..."
              : config.googleConnected
              ? "Sync Google Calendar"
              : "Connect Google Calendar"}
          </Button>
        </div>
      </div>

      {/* Subject (Slack Channel) Filter Pills */}
      {subjects.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSubjectFilter("all")}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
              subjectFilter === "all"
                ? "border-primary bg-primary text-primary-foreground"
                : "bg-background text-muted-foreground hover:text-foreground"
            )}
          >
            All ({events.length})
          </button>
          {subjects.map((s) => {
            const count = events.filter((e) => e.subject_id === s.id).length;
            if (count === 0) return null;
            return (
              <button
                type="button"
                key={s.id}
                onClick={() => setSubjectFilter(s.id)}
                className={cn(
                  "flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  subjectFilter === s.id
                    ? "border-primary bg-primary text-primary-foreground"
                    : "bg-background text-foreground hover:bg-surface"
                )}
              >
                <span className={cn("h-2 w-2 shrink-0 rounded-full", SUBJECT_COLORS[s.color] || "bg-primary")} />
                <span className="truncate">{s.name}</span>
                <span className="shrink-0 opacity-70">({count})</span>
              </button>
            );
          })}
          {events.some((e) => !e.subject_id) && (
            <button
              type="button"
              onClick={() => setSubjectFilter("unlinked")}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                subjectFilter === "unlinked"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-background text-muted-foreground hover:text-foreground"
              )}
            >
              Unlinked ({events.filter((e) => !e.subject_id).length})
            </button>
          )}
        </div>
      )}

      {/* Main Content */}
      {eventsLoading ? (
        <div className="rounded-lg border bg-background p-12 text-center text-sm text-muted-foreground">
          Loading your schedule...
        </div>
      ) : viewMode === "week" ? (
        <div className="space-y-4">
          {/* Week Navigator */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const prev = new Date(weekStart);
                  prev.setDate(prev.getDate() - 7);
                  setWeekStart(prev);
                }}
                aria-label="Previous week"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setWeekStart(getMondayOfWeek(new Date()))}
              >
                Today
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const next = new Date(weekStart);
                  next.setDate(next.getDate() + 7);
                  setWeekStart(next);
                }}
                aria-label="Next week"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            <h2 className="font-display text-base font-bold">
              {weekStart.toLocaleDateString(undefined, { month: "short", day: "numeric" })} –{" "}
              {weekEnd.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
            </h2>
            <span className="text-xs text-muted-foreground">
              Click any class to link Slack subject or view readings
            </span>
          </div>

          {/* 7-Day Responsive Grid */}
          <div className="overflow-x-auto pb-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:min-w-[920px] lg:grid-cols-7 lg:gap-2.5">
              {weekDays.map((day) => {
                const isToday = isSameDay(day, today);
                const dayEvents =
                  itemTypeFilter !== "tasks"
                    ? filteredEvents.filter((ev) => isSameDay(new Date(ev.start_at), day))
                    : [];
                const dayTasks =
                  itemTypeFilter !== "classes"
                    ? calendarTasks.filter((t) => t.due_at && isSameDay(new Date(t.due_at), day))
                    : [];
                return (
                  <div
                    key={day.toISOString()}
                    className={cn(
                      "flex min-h-[160px] min-w-0 flex-col overflow-hidden rounded-lg border bg-background p-2.5 sm:min-h-[210px]",
                      isToday && "border-primary ring-1 ring-primary/30"
                    )}
                  >
                    <div className="mb-3 flex items-center justify-between border-b pb-2">
                      <span className={cn("text-xs font-semibold uppercase tracking-wide", isToday ? "text-primary" : "text-muted-foreground")}>
                        {day.toLocaleDateString(undefined, { weekday: "short" })}
                      </span>
                      <span
                        className={cn(
                          "flex h-7 w-7 items-center justify-center rounded-full text-sm font-extrabold",
                          isToday ? "bg-primary text-primary-foreground" : "text-foreground"
                        )}
                      >
                        {day.getDate()}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1 space-y-2">
                      {dayEvents.length === 0 && dayTasks.length === 0 ? (
                        <p className="py-6 text-center text-[11px] text-muted-foreground/60">No items</p>
                      ) : (
                        <>
                          {dayTasks.map((t) => {
                            const subj = t.subject_id ? bySubject[t.subject_id] : null;
                            const isDone = t.status === "done";
                            const { title: displayTitle } = formatTaskDisplay(t.title, t.notes);
                            return (
                              <div
                                key={`task-${t.id}`}
                                className={cn(
                                  "min-w-0 overflow-hidden rounded-md border p-2 text-left transition-colors",
                                  t.kind === "assignment"
                                    ? "border-cta/30 bg-cta/5"
                                    : "border-primary/25 bg-primary/5"
                                )}
                              >
                                <div className="flex min-w-0 items-start gap-1.5">
                                  <Checkbox
                                    checked={isDone}
                                    onCheckedChange={() => toggleCalendarTask(t)}
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                    aria-label="Mark assignment done"
                                  />
                                  <div className="min-w-0 flex-1 overflow-hidden">
                                    <p className={cn("break-words text-xs font-bold leading-snug text-foreground line-clamp-2", isDone && "line-through text-muted-foreground")}>
                                      {displayTitle}
                                    </p>
                                    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1 overflow-hidden">
                                      <span
                                        className={cn(
                                          "max-w-full truncate rounded px-1.5 py-0.5 text-[9px] font-bold uppercase leading-none",
                                          t.kind === "assignment" ? "bg-cta text-cta-foreground" : "bg-primary text-primary-foreground"
                                        )}
                                      >
                                        {COMPACT_KIND_LABEL[t.kind] || t.kind}
                                      </span>
                                      {subj && (
                                        <span className="min-w-0 truncate text-[10px] font-semibold text-primary">
                                          {subj.name}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                          {dayEvents.map((ev) => {
                            const subj = ev.subject_id ? bySubject[ev.subject_id] : null;
                            return (
                              <button
                                type="button"
                                key={ev.id}
                                onClick={() => setSelectedEvent(ev)}
                                className="w-full min-w-0 overflow-hidden rounded-md border bg-surface/70 p-2 text-left transition-colors hover:border-primary hover:bg-surface"
                              >
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span
                                    className={cn(
                                      "h-2 w-2 shrink-0 rounded-full",
                                      subj ? SUBJECT_COLORS[subj.color] || "bg-primary" : "bg-primary"
                                    )}
                                  />
                                  <span className="min-w-0 flex-1 truncate text-xs font-bold text-foreground">{ev.title}</span>
                                </div>
                                <p className="mt-1 truncate text-[11px] font-medium text-muted-foreground">
                                  {formatTimeRange(ev.start_at, ev.end_at)}
                                </p>
                                {subj && (
                                  <p className="mt-1 flex max-w-full items-center gap-1 overflow-hidden rounded bg-background px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                    {subj.slack_channel_name ? <Hash className="h-2.5 w-2.5 shrink-0" /> : null}
                                    <span className="min-w-0 truncate">{subj.name}</span>
                                  </p>
                                )}
                              </button>
                            );
                          })}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : groupedUpcoming.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-background p-12 text-center text-muted-foreground">
          <CalendarIcon className="mx-auto h-8 w-8 opacity-40 mb-3" />
          <p className="font-medium">No classes or schedule items found.</p>
          <p className="mt-1 text-sm">
            Click <strong>{config.googleConnected ? "Sync Google Calendar" : "Connect Google Calendar"}</strong> above to pull your live timetable.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {groupedUpcoming.map((group) => (
            <div key={group.dateKey} className="space-y-2">
              <h3 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">{group.label}</h3>
              <div className="grid gap-3">
                {group.items.map((row) => {
                  if (row.kind === "task") {
                    const t = row.task;
                    const subj = t.subject_id ? bySubject[t.subject_id] : null;
                    const isDone = t.status === "done";
                    const { title: displayTitle, url } = formatTaskDisplay(t.title, t.notes);
                    return (
                      <div
                        key={`task-${t.id}`}
                        className={cn(
                          "flex min-w-0 items-center justify-between gap-3 overflow-hidden rounded-lg border p-3.5 shadow-sm sm:p-4",
                          t.kind === "assignment" ? "border-cta/30 bg-cta/5" : "border-primary/25 bg-primary/5"
                        )}
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
                          <Checkbox checked={isDone} onCheckedChange={() => toggleCalendarTask(t)} aria-label="Mark done" className="mt-0.5 shrink-0 sm:mt-0" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={cn(
                                  "shrink-0 rounded px-2 py-0.5 text-[10px] font-bold uppercase",
                                  t.kind === "assignment" ? "bg-cta text-cta-foreground" : "bg-primary text-primary-foreground"
                                )}
                              >
                                {KIND_LABEL[t.kind] || t.kind}
                              </span>
                              <h4 className={cn("min-w-0 break-words font-semibold text-foreground sm:truncate", isDone && "line-through text-muted-foreground")}>
                                {displayTitle}
                              </h4>
                              {url && (
                                <a href={url} target="_blank" rel="noreferrer" className="shrink-0 text-primary hover:opacity-80" title="Open link">
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                              )}
                              {subj && (
                                <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-background px-2.5 py-0.5 text-[11px] font-semibold text-primary">
                                  {subj.slack_channel_name ? <Hash className="h-3 w-3 shrink-0" /> : null}
                                  <span className="truncate">{subj.name}</span>
                                </span>
                              )}
                            </div>
                            <p className="mt-1 break-words text-xs text-muted-foreground">
                              Due {t.due_at ? new Date(t.due_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""}
                              {t.source ? ` · ${t.source}` : ""}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  const ev = row.event;
                  const subj = ev.subject_id ? bySubject[ev.subject_id] : null;
                  return (
                    <div
                      key={ev.id}
                      onClick={() => setSelectedEvent(ev)}
                      className="flex min-w-0 cursor-pointer items-center justify-between gap-3 overflow-hidden rounded-lg border bg-background p-3.5 shadow-sm transition-colors hover:border-primary/50 sm:p-4"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3 sm:gap-4">
                        <div className="flex min-w-12 shrink-0 flex-col items-center justify-center rounded-md bg-surface px-2.5 py-2 text-center sm:min-w-14 sm:px-3">
                          <span className="text-xs font-semibold uppercase text-muted-foreground">
                            {new Date(ev.start_at).toLocaleString("default", { month: "short" })}
                          </span>
                          <span className="text-xl font-extrabold text-foreground">
                            {new Date(ev.start_at).getDate()}
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={cn(
                                "inline-block h-2.5 w-2.5 shrink-0 rounded-full",
                                subj ? SUBJECT_COLORS[subj.color] || "bg-primary" : "bg-primary"
                              )}
                            />
                            <h4 className="min-w-0 break-words font-semibold text-foreground">{ev.title}</h4>
                            <span className="shrink-0 rounded bg-muted px-2 py-0.5 text-[11px] font-medium capitalize text-muted-foreground">
                              {ev.type}
                            </span>
                            {subj && (
                              <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
                                {subj.slack_channel_name ? <Hash className="h-3 w-3 shrink-0" /> : null}
                                <span className="truncate">{subj.name}</span>
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                            <span className="flex items-center gap-1 whitespace-nowrap">
                              <Clock className="h-3.5 w-3.5 shrink-0" />
                              {formatTimeRange(ev.start_at, ev.end_at)}
                            </span>
                            {ev.location && (
                              <span className="flex min-w-0 items-center gap-1 break-words">
                                <MapPin className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{ev.location}</span>
                              </span>
                            )}
                            {ev.calendar_name && (
                              <span className="truncate text-[11px] text-muted-foreground/80">
                                Calendar: {ev.calendar_name}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDelete(ev.id);
                        }}
                        className="shrink-0 p-2 text-muted-foreground hover:text-cta"
                        aria-label="Delete"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Event Details & Slack Subject Linker Modal */}
      <Dialog open={Boolean(selectedEvent)} onOpenChange={(o) => !o && setSelectedEvent(null)}>
        <DialogContent className="max-w-lg">
          {selectedEvent && (
            <>
              <DialogHeader className="min-w-0">
                <DialogTitle className="pr-8 text-lg font-extrabold leading-snug break-words sm:text-xl">
                  {selectedEvent.title}
                </DialogTitle>
              </DialogHeader>
              <div className="min-w-0 w-full space-y-5">
                <div className="min-w-0 space-y-2 rounded-lg bg-surface p-3.5 text-sm sm:p-4">
                  <div className="flex min-w-0 items-start gap-2 text-foreground sm:items-center">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-primary sm:mt-0" />
                    <span className="min-w-0 break-words font-medium">
                      {new Date(selectedEvent.start_at).toLocaleDateString(undefined, {
                        weekday: "long",
                        month: "short",
                        day: "numeric",
                      })}{" "}
                      · {formatTimeRange(selectedEvent.start_at, selectedEvent.end_at)}
                    </span>
                  </div>
                  {selectedEvent.location && (
                    <div className="flex min-w-0 items-start gap-2 text-muted-foreground sm:items-center">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" />
                      <span className="min-w-0 break-words">{selectedEvent.location}</span>
                    </div>
                  )}
                  {selectedEvent.calendar_name && (
                    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                      <CalendarIcon className="h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 truncate">Google Calendar: {selectedEvent.calendar_name}</span>
                    </div>
                  )}
                  {selectedEvent.html_link && (
                    <a
                      href={selectedEvent.html_link}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                    >
                      Open in Google Calendar <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  )}
                </div>

                {/* Link to Slack Subject */}
                <div className="min-w-0 space-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Linked Slack Subject
                  </Label>
                  <Select
                    value={selectedEvent.subject_id || "none"}
                    onValueChange={(val) => handleLinkSubject(selectedEvent.id, val)}
                  >
                    <SelectTrigger className="w-full min-w-0">
                      <SelectValue placeholder="Choose matching Slack subject" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No linked subject</SelectItem>
                      {subjects.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.slack_channel_name ? `#${s.slack_channel_name} — ` : ""}
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {selectedSubject?.slack_channel_name && (
                    <p className="flex min-w-0 items-center gap-1 text-xs text-primary">
                      <Hash className="h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 truncate">
                        Connected to Slack channel <strong>#{selectedSubject.slack_channel_name}</strong>
                      </span>
                    </p>
                  )}
                </div>

                {/* Related Tasks & Readings from Slack/Calendar for this Subject */}
                <div className="min-w-0 space-y-2 border-t pt-4">
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <h4 className="flex min-w-0 items-center gap-1.5 text-sm font-bold">
                      <BookOpen className="h-4 w-4 shrink-0 text-primary" />
                      <span className="truncate">Related Pre-reads &amp; Assignments</span>
                    </h4>
                    <Link to="/app/readings" className="shrink-0 whitespace-nowrap text-xs font-semibold text-primary hover:underline">
                      View all →
                    </Link>
                  </div>
                  {!selectedEvent.subject_id ? (
                    <p className="text-xs text-muted-foreground">
                      Link a Slack subject above to see related pre-reads and assignments for this class.
                    </p>
                  ) : relatedTasks.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No open readings or assignments for {selectedSubject?.name} yet.
                    </p>
                  ) : (
                    <ul className="max-h-44 space-y-1.5 overflow-y-auto overflow-x-hidden">
                      {relatedTasks.map((t) => {
                        const { title: displayTitle, url } = formatTaskDisplay(t.title, t.notes);
                        return (
                          <li key={t.id} className="flex min-w-0 items-center justify-between gap-2 rounded border bg-background px-3 py-2 text-xs">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <ClipboardList className="h-3.5 w-3.5 shrink-0 text-primary" />
                              <span className="min-w-0 flex-1 truncate font-medium">{displayTitle}</span>
                              {url && (
                                <a
                                  href={url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="shrink-0 text-primary hover:opacity-80"
                                  title="Open link"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                            </div>
                            <span className="shrink-0 rounded bg-surface px-2 py-0.5 text-[10px] font-semibold">
                              {KIND_LABEL[t.kind] || t.kind}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  {/* Quick Add Task for this Class */}
                  <form onSubmit={handleQuickAddTask} className="mt-3 flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
                    <Input
                      placeholder="Add pre-read or assignment for this class..."
                      value={quickTaskTitle}
                      onChange={(e) => setQuickTaskTitle(e.target.value)}
                      className="h-8 min-w-0 flex-1 text-xs"
                    />
                    <div className="flex shrink-0 items-center gap-2">
                      <Select value={quickTaskKind} onValueChange={(v: any) => setQuickTaskKind(v)}>
                        <SelectTrigger className="h-8 w-28 shrink-0 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="pre_read">Pre-read</SelectItem>
                          <SelectItem value="post_read">Post-read</SelectItem>
                          <SelectItem value="assignment">Assignment</SelectItem>
                        </SelectContent>
                      </Select>
                      <Button type="submit" size="sm" variant="cta" className="h-8 shrink-0 px-3 text-xs">
                        Add
                      </Button>
                    </div>
                  </form>
                </div>

                <div className="flex justify-end border-t pt-3">
                  <Button variant="ghost" size="sm" className="text-xs text-cta" onClick={() => handleDelete(selectedEvent.id)}>
                    <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete Event
                  </Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Google Calendar Selector Modal */}
      <Dialog open={calendarsModalOpen} onOpenChange={setCalendarsModalOpen}>
        <DialogContent>
          <DialogHeader className="min-w-0">
            <DialogTitle className="pr-8">Select Google Calendars to Sync</DialogTitle>
          </DialogHeader>
          <div className="min-w-0 space-y-3">
            <p className="break-words text-xs text-muted-foreground">
              Choose which calendars from your Google account ({config.googleEmail}) should sync into your Academic Schedule.
            </p>
            {(config.googleCalendars || []).length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                Click "Sync with Selection" below to load your Google Calendars.
              </p>
            ) : (
              <div className="max-h-64 space-y-2 overflow-y-auto overflow-x-hidden">
                {(config.googleCalendars || []).map((cal) => {
                  const checked = (
                    config.googleSelectedCalendarIds?.length
                      ? config.googleSelectedCalendarIds
                      : (config.googleCalendars || []).map((c) => c.id)
                  ).includes(cal.id);
                  return (
                    <label
                      key={cal.id}
                      className="flex min-w-0 cursor-pointer items-center justify-between gap-3 rounded-md border p-3 hover:bg-surface"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Checkbox checked={checked} onCheckedChange={() => toggleCalendarSelection(cal.id)} className="shrink-0" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{cal.summary}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {cal.primary ? "Primary Calendar" : "Shared / Secondary Calendar"}
                          </p>
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
            <Button
              variant="cta"
              className="w-full"
              disabled={syncingGoogle}
              onClick={async () => {
                setCalendarsModalOpen(false);
                await handleConnectOrSyncGoogle(false, config.googleSelectedCalendarIds);
              }}
            >
              {syncingGoogle ? "Syncing..." : "Sync Selected Calendars"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
