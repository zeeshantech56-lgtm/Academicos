import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Calendar, Clock, MapPin, Hash, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { TaskDialog } from "@/components/app/TaskDialog";
import { TaskList } from "@/components/app/TaskList";
import { meQuery, tasksQuery, subjectsQuery, calendarEventsQuery, SUBJECT_COLORS } from "@/lib/data";
import {
  DEFAULT_INTEGRATION_CONFIG,
  getLocalIntegrationConfig,
  isGoogleTokenValid,
  loadIntegrationConfig,
  requestFreshGoogleCalendarToken,
  saveIntegrationConfig,
  type IntegrationConfig,
} from "@/lib/integrationsConfig";
import { syncRealGoogleCalendar } from "@/lib/autoSync";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/app/")({ component: Dashboard });

const KINDS = [
  { value: "assignment", label: "Assignment" },
  { value: "pre_read", label: "Pre-read" },
  { value: "post_read", label: "Post-read" },
];
const PRI = { high: 0, medium: 1, low: 2 } as Record<string, number>;

function formatTimeRange(startIso: string, endIso?: string): string {
  const s = new Date(startIso);
  const startStr = s.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (!endIso || endIso === startIso) return startStr;
  const e = new Date(endIso);
  if (isNaN(e.getTime()) || e.getTime() <= s.getTime()) return startStr;
  return `${startStr} – ${e.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

function Dashboard() {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: tasks = [] } = useQuery(tasksQuery);
  const { data: subjects = [] } = useQuery(subjectsQuery);
  const { data: calendarEvents = [] } = useQuery(calendarEventsQuery);

  const [config, setConfig] = useState<IntegrationConfig>(() =>
    auth.currentUser ? getLocalIntegrationConfig(auth.currentUser.uid) : DEFAULT_INTEGRATION_CONFIG
  );
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) return;
      const loaded = await loadIntegrationConfig(user.uid);
      setConfig(loaded);
    });
    return () => unsub();
  }, []);

  const bySubject = Object.fromEntries(subjects.map((s) => [s.id, s]));

  const now = new Date();
  const endToday = new Date(now);
  endToday.setHours(23, 59, 59, 999);
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const week = new Date(now.getTime() + 7 * 864e5);

  const calendarSubjectIds = new Set(
    calendarEvents.map((ev) => ev.subject_id).filter((id): id is string => Boolean(id))
  );
  const relevantTasks =
    calendarSubjectIds.size > 0
      ? tasks.filter((t) => Boolean(t.subject_id && calendarSubjectIds.has(t.subject_id)))
      : tasks;

  const open = relevantTasks.filter((t) => t.status !== "done");
  const overdue = open.filter((t) => t.due_at && new Date(t.due_at) < now);
  const today = open
    .filter((t) => !t.due_at || new Date(t.due_at) <= endToday)
    .sort((a, b) => (PRI[a.priority] ?? 1) - (PRI[b.priority] ?? 1))
    .slice(0, 6);
  const upcoming = open.filter((t) => t.due_at && new Date(t.due_at) > endToday && new Date(t.due_at) <= week);
  const first = (me?.profile?.["full_name"] as string | undefined)?.split(" ")[0];
  const hour = now.getHours();

  const todayEvents = calendarEvents.filter((ev) => {
    const d = new Date(ev.start_at);
    return d >= startToday && d <= endToday;
  });

  const upcomingEvents = calendarEvents
    .filter((ev) => {
      const d = new Date(ev.start_at);
      return d > endToday && d <= week;
    })
    .slice(0, 8);

  const stats = [
    { label: "Open tasks", value: open.length },
    { label: "Overdue", value: overdue.length, alert: overdue.length > 0 },
    { label: "Due this week", value: upcoming.length },
    { label: "Scheduled classes", value: calendarEvents.length },
  ];

  async function quickSyncCalendar() {
    const user = auth.currentUser;
    if (!user) return;
    setSyncing(true);
    try {
      let currentCfg = config;
      let token = currentCfg.googleAccessToken || "";
      if (!isGoogleTokenValid(currentCfg)) {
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

      const res = await syncRealGoogleCalendar(token, currentCfg.googleSelectedCalendarIds);
      const updated = await saveIntegrationConfig(user.uid, currentCfg, {
        googleConnected: true,
        googleLastSyncAt: new Date().toISOString(),
        googleCalendars: res.calendarsSynced,
      });
      setConfig(updated);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["calendarEvents"] }),
        qc.invalidateQueries({ queryKey: ["tasks"] }),
      ]);
      toast.success(`Calendar synced: ${res.events} new events, ${res.updatedEvents} updated.`);
    } catch (err: any) {
      if (err?.code !== "auth/popup-closed-by-user") {
        toast.error(err?.message || "Failed to sync Google Calendar");
      }
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="min-w-0 space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">
            {now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
          </p>
          <h1 className="mt-1 text-3xl font-extrabold md:text-4xl">
            Good {hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}
            {first ? `, ${first}` : ""}.
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={quickSyncCalendar} disabled={syncing}>
            <RefreshCw className={cn("h-3.5 w-3.5 mr-1.5", syncing && "animate-spin")} />
            {config.googleConnected ? "Sync Calendar" : "Connect Calendar"}
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/app/calendar">
              <Calendar className="h-4 w-4 mr-1.5" /> View Timetable
            </Link>
          </Button>
          <TaskDialog kinds={KINDS} trigger={<Button variant="cta"><Plus />Add item</Button>} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className={s.alert ? "min-w-0 rounded-lg bg-cta p-4 sm:p-5 text-cta-foreground" : "min-w-0 rounded-lg border bg-background p-4 sm:p-5"}>
            <p className="font-display text-3xl sm:text-4xl font-extrabold tabular-nums">{s.value}</p>
            <p className={s.alert ? "mt-1 text-xs sm:text-sm text-cta-foreground/80" : "mt-1 text-xs sm:text-sm text-muted-foreground"}>{s.label}</p>
          </div>
        ))}
      </div>

      {subjects.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg bg-primary p-6 text-primary-foreground shadow-sm">
          <div>
            <p className="font-display text-lg font-bold">Start by adding your subjects or syncing Slack</p>
            <p className="text-sm text-primary-foreground/70">
              Everything you track is organized by subject and linked to your Slack channels &amp; Google Calendar.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="inverse" asChild><Link to="/app/integrations">Sync Slack &amp; Calendar</Link></Button>
            <Button variant="outline-inverse" asChild><Link to="/app/subjects">Add manually</Link></Button>
          </div>
        </div>
      )}

      {/* Schedule Banner */}
      <section className="min-w-0 rounded-lg border bg-background p-4 sm:p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-bold">
              <Calendar className="h-5 w-5 shrink-0 text-primary" />
              <span>Today's Schedule &amp; Upcoming Classes</span>
            </h2>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">
              {config.googleConnected
                ? `Synced with Google Calendar (${config.googleEmail || "connected"}) · linked to Slack subjects`
                : "Connect Google Calendar to automatically pull your class timetable"}
            </p>
          </div>
          <Button variant="ghost" size="sm" asChild className="shrink-0">
            <Link to="/app/calendar" className="text-xs font-semibold text-primary">
              Full Schedule →
            </Link>
          </Button>
        </div>

        {todayEvents.length === 0 && upcomingEvents.length === 0 ? (
          <div className="py-6 text-center text-sm text-muted-foreground">
            <p>No classes scheduled for this week.</p>
            <p className="mt-1 text-xs">
              {config.googleConnected
                ? "Click 'Sync Calendar' above to pull upcoming events from all your Google Calendars."
                : "Connect Google Calendar or add events in the Schedule tab."}
            </p>
          </div>
        ) : (
          <div className="space-y-5 pt-3">
            {todayEvents.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-bold uppercase tracking-wider text-primary">Today</p>
                <div className="divide-y overflow-hidden rounded-md border">
                  {todayEvents.map((ev) => {
                    const subj = ev.subject_id ? bySubject[ev.subject_id] : null;
                    return (
                      <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 sm:flex-nowrap sm:px-4">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <span className={cn("h-3 w-3 shrink-0 rounded-full", subj ? SUBJECT_COLORS[subj.color] || "bg-primary" : "bg-primary")} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-foreground">{ev.title}</p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              {subj && (
                                <span className="inline-flex max-w-full items-center gap-0.5 truncate font-medium text-primary">
                                  {subj.slack_channel_name ? <Hash className="h-3 w-3 shrink-0" /> : null}
                                  <span className="truncate">{subj.name}</span>
                                </span>
                              )}
                              <span className="capitalize">{ev.type}</span>
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1 whitespace-nowrap font-medium text-foreground">
                            <Clock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            {formatTimeRange(ev.start_at, ev.end_at)}
                          </span>
                          {ev.location && (
                            <span className="hidden max-w-[140px] items-center gap-1 truncate sm:flex">
                              <MapPin className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">{ev.location}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {upcomingEvents.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Upcoming This Week
                </p>
                <div className="divide-y overflow-hidden rounded-md border">
                  {upcomingEvents.map((ev) => {
                    const subj = ev.subject_id ? bySubject[ev.subject_id] : null;
                    const d = new Date(ev.start_at);
                    return (
                      <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:flex-nowrap sm:px-4">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", subj ? SUBJECT_COLORS[subj.color] || "bg-primary" : "bg-primary")} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-foreground">{ev.title}</p>
                            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                              <span className="shrink-0">{d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span>
                              {subj && (
                                <span className="inline-flex min-w-0 items-center gap-0.5 truncate font-medium text-primary">
                                  · {subj.slack_channel_name ? <Hash className="h-3 w-3 shrink-0" /> : null}
                                  <span className="truncate">{subj.name}</span>
                                </span>
                              )}
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 whitespace-nowrap text-xs font-medium text-muted-foreground sm:ml-3">
                          {formatTimeRange(ev.start_at, ev.end_at)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Priorities and Next 7 Days */}
      <section className="grid gap-8 lg:grid-cols-5">
        <div className="min-w-0 lg:col-span-3">
          <h2 className="mb-3 text-xl font-bold">Today's priorities</h2>
          <TaskList tasks={today} empty="Nothing due today. Add an item or enjoy the breathing room." />
        </div>
        <div className="min-w-0 lg:col-span-2">
          <h2 className="mb-3 text-xl font-bold">Next 7 days</h2>
          <TaskList tasks={upcoming} empty="No deadlines in the coming week." />
        </div>
      </section>
    </div>
  );
}
