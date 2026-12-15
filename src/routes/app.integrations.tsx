import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CalendarDays,
  Hash,
  Check,
  RefreshCw,
  Zap,
  CheckCircle2,
  AlertTriangle,
  Link2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DEFAULT_INTEGRATION_CONFIG,
  getLocalIntegrationConfig,
  isGoogleTokenValid,
  loadIntegrationConfig,
  requestFreshGoogleCalendarToken,
  saveIntegrationConfig,
  type IntegrationConfig,
} from "@/lib/integrationsConfig";
import {
  clearMockAndDemoData,
  clearSyncedCalendarEvents,
  relinkCalendarEventsToSubjects,
  syncRealGoogleCalendar,
  syncRealSlack,
} from "@/lib/autoSync";

export const Route = createFileRoute("/app/integrations")({ component: Integrations });

function Integrations() {
  const qc = useQueryClient();
  const [config, setConfig] = useState<IntegrationConfig>(() =>
    auth.currentUser ? getLocalIntegrationConfig(auth.currentUser.uid) : DEFAULT_INTEGRATION_CONFIG
  );
  const [slackTokenInput, setSlackTokenInput] = useState(() =>
    auth.currentUser ? getLocalIntegrationConfig(auth.currentUser.uid).slackBotToken || "" : ""
  );
  const [isSlackModalOpen, setIsSlackModalOpen] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingGoogle, setSyncingGoogle] = useState(false);
  const [syncingSlack, setSyncingSlack] = useState(false);
  const [lastSyncResult, setLastSyncResult] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) return;
      const loaded = await loadIntegrationConfig(user.uid);
      setConfig(loaded);
      setSlackTokenInput(loaded.slackBotToken || "");
    });
    return () => unsub();
  }, []);

  async function invalidateAllData() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["subjects"] }),
      qc.invalidateQueries({ queryKey: ["tasks"] }),
      qc.invalidateQueries({ queryKey: ["calendarEvents"] }),
    ]);
  }

  async function syncGoogleWithAutoRefresh(forcePrompt = false): Promise<{
    events: number;
    updatedEvents: number;
    tasks: number;
    calendarsCount: number;
  }> {
    const user = auth.currentUser;
    if (!user) throw new Error("Please sign in first.");

    let currentCfg = config;
    let token = currentCfg.googleAccessToken || "";

    if (forcePrompt || !isGoogleTokenValid(currentCfg)) {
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
      report = await syncRealGoogleCalendar(token, currentCfg.googleSelectedCalendarIds);
    } catch (err: any) {
      if (err?.status === 401) {
        const fresh = await requestFreshGoogleCalendarToken(currentCfg.googleEmail || user.email || undefined);
        token = fresh.accessToken;
        currentCfg = await saveIntegrationConfig(user.uid, currentCfg, {
          googleConnected: true,
          googleEmail: fresh.email,
          googleAccessToken: fresh.accessToken,
          googleTokenExpiresAt: fresh.expiresAt,
        });
        setConfig(currentCfg);
        report = await syncRealGoogleCalendar(token, currentCfg.googleSelectedCalendarIds);
      } else {
        throw err;
      }
    }

    const updated = await saveIntegrationConfig(user.uid, currentCfg, {
      googleConnected: true,
      googleLastSyncAt: new Date().toISOString(),
      googleCalendars: report.calendarsSynced,
      googleSelectedCalendarIds:
        currentCfg.googleSelectedCalendarIds?.length
          ? currentCfg.googleSelectedCalendarIds
          : report.calendarsSynced.map((c) => c.id),
    });
    setConfig(updated);
    await invalidateAllData();

    return {
      events: report.events,
      updatedEvents: report.updatedEvents,
      tasks: report.tasks,
      calendarsCount: report.calendarsSynced.length,
    };
  }

  async function connectOrSyncGoogle(forcePrompt = false) {
    setSyncingGoogle(true);
    try {
      const res = await syncGoogleWithAutoRefresh(forcePrompt);
      toast.success(
        `Google Calendar synced (${res.calendarsCount} calendar${res.calendarsCount === 1 ? "" : "s"}): ${res.events} new events, ${res.updatedEvents} updated, ${res.tasks} reading/deadline tasks.`
      );
    } catch (err: any) {
      if (err?.code === "auth/popup-closed-by-user") {
        toast.info("Google authorization popup was closed.");
      } else {
        toast.error("Google Calendar sync failed: " + (err?.message || "Unknown error"));
      }
    } finally {
      setSyncingGoogle(false);
    }
  }

  async function disconnectGoogle() {
    const user = auth.currentUser;
    if (!user) return;
    const updated = await saveIntegrationConfig(user.uid, config, {
      googleConnected: false,
      googleEmail: "",
      googleAccessToken: "",
      googleTokenExpiresAt: 0,
    });
    setConfig(updated);
    toast.info("Google Calendar disconnected.");
  }

  async function runSlackSync(token: string) {
    const user = auth.currentUser;
    if (!user) return null;

    setSyncingSlack(true);
    try {
      const res = await syncRealSlack(token);
      const updated = await saveIntegrationConfig(user.uid, config, {
        slackBotToken: token,
        slackConnected: true,
        slackLastSyncAt: new Date().toISOString(),
        slackChannelsTotal: res.channelsTotal,
        slackChannelsReadable: res.channelsReadable,
        slackUnjoinedChannels: res.unjoinedChannels,
      });
      setConfig(updated);
      await invalidateAllData();
      return res;
    } finally {
      setSyncingSlack(false);
    }
  }

  async function handleSaveSlack(e: React.FormEvent) {
    e.preventDefault();
    const token = slackTokenInput.trim();
    if (!token) {
      toast.error("Please enter your Slack Bot or User OAuth Token.");
      return;
    }

    if (!token.startsWith("xoxb-") && !token.startsWith("xoxp-")) {
      toast.error("Invalid token. Slack tokens start with 'xoxb-' (Bot) or 'xoxp-' (User).");
      return;
    }

    setIsSlackModalOpen(false);
    const toastId = toast.loading("Importing Slack channels as Subjects & reading messages...");
    try {
      const res = await runSlackSync(token);
      toast.dismiss(toastId);
      if (res) {
        toast.success(
          `Slack synced: ${res.subjects} new Subjects (${res.channelsTotal} total channels), ${res.tasks} assignments/readings extracted.`
        );
      }
    } catch (err: any) {
      toast.dismiss(toastId);
      toast.error("Slack sync error: " + (err?.message || "Failed"));
    }
  }

  async function disconnectSlack() {
    const user = auth.currentUser;
    if (!user) return;
    const updated = await saveIntegrationConfig(user.uid, config, {
      slackConnected: false,
      slackBotToken: "",
      slackChannelsTotal: 0,
      slackChannelsReadable: 0,
      slackUnjoinedChannels: [],
    });
    setConfig(updated);
    setSlackTokenInput("");
    toast.info("Slack disconnected.");
  }

  async function handleSyncAll() {
    setSyncingAll(true);
    setLastSyncResult(null);

    const summaryParts: string[] = [];

    if (config.slackConnected && config.slackBotToken) {
      try {
        const sRes = await runSlackSync(config.slackBotToken);
        if (sRes) {
          summaryParts.push(`${sRes.subjects} new Slack subjects (${sRes.channelsTotal} active channels)`);
          if (sRes.tasks > 0) summaryParts.push(`${sRes.tasks} Slack tasks`);
        }
      } catch (e: any) {
        toast.error("Slack sync: " + e.message);
      }
    }

    if (config.googleConnected) {
      try {
        const gRes = await syncGoogleWithAutoRefresh(false);
        summaryParts.push(`${gRes.events} new calendar events (${gRes.updatedEvents} linked)`);
        if (gRes.tasks > 0) summaryParts.push(`${gRes.tasks} reading/exam tasks`);
      } catch (e: any) {
        toast.error("Google Calendar sync: " + e.message);
      }
    }

    try {
      const relinked = await relinkCalendarEventsToSubjects();
      if (relinked > 0) summaryParts.push(`${relinked} calendar classes linked to Slack subjects`);
      await invalidateAllData();
    } catch (e) {
      console.warn("Relink skipped:", e);
    }

    setSyncingAll(false);

    if (summaryParts.length > 0) {
      const summary = `Sync complete: ${summaryParts.join(", ")}.`;
      setLastSyncResult(summary);
      toast.success(summary);
    } else if (!config.slackConnected && !config.googleConnected) {
      toast.info("Connect Google Calendar or Slack first.");
    }
  }

  async function handleRelink() {
    const count = await relinkCalendarEventsToSubjects();
    await invalidateAllData();
    toast.success(
      count > 0
        ? `Linked ${count} calendar events to matching Slack subjects!`
        : "All matching calendar events are already linked to your Slack subjects."
    );
  }

  async function handleClearDemoData() {
    const res = await clearMockAndDemoData();
    await invalidateAllData();
    const total = res.tasks + res.subjects + res.events;
    toast.success(
      total > 0
        ? `Removed ${res.tasks} old sample tasks, ${res.subjects} sample subjects, and ${res.events} sample events.`
        : "No old sample/demo items found — all data is real!"
    );
  }

  async function handleClearAndResyncCalendar() {
    if (!config.googleConnected) return;
    setSyncingGoogle(true);
    try {
      const removed = await clearSyncedCalendarEvents();
      const res = await syncGoogleWithAutoRefresh(false);
      toast.success(`Refreshed calendar: cleared ${removed} old entries and imported ${res.events} fresh events.`);
    } catch (err: any) {
      toast.error("Refresh failed: " + (err?.message || "Error"));
    } finally {
      setSyncingGoogle(false);
    }
  }

  return (
    <div className="min-w-0 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-extrabold sm:text-3xl">Integrations &amp; Automations</h1>
          <p className="mt-1 break-words text-sm text-muted-foreground">
            Direct sync connecting your Slack channels (as Subjects) and Google Calendar events (as Schedule &amp; Tasks).
          </p>
        </div>

        <Button
          variant="cta"
          onClick={handleSyncAll}
          disabled={syncingAll}
          className="flex max-w-full items-center gap-2 shadow-md"
        >
          {syncingAll ? <RefreshCw className="h-4 w-4 shrink-0 animate-spin" /> : <Zap className="h-4 w-4 shrink-0" />}
          <span className="truncate">{syncingAll ? "Syncing Everything..." : "Sync All Slack & Calendar Data"}</span>
        </Button>
      </div>

      {lastSyncResult && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
            <span>{lastSyncResult}</span>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" asChild className="bg-white text-xs">
              <Link to="/app/calendar">View Schedule →</Link>
            </Button>
            <Button variant="outline" size="sm" asChild className="bg-white text-xs">
              <Link to="/app">Dashboard →</Link>
            </Button>
          </div>
        </div>
      )}

      {/* Slack channel permission notice if bot isn't in channels */}
      {config.slackConnected && config.slackUnjoinedChannels && config.slackUnjoinedChannels.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 space-y-1.5">
          <div className="flex items-center gap-2 font-bold text-sm">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            Slack Bot imported {config.slackChannelsTotal} channels as Subjects, but could not read messages inside {config.slackUnjoinedChannels.length} channels
          </div>
          <p>
            Slack returned <code className="rounded bg-amber-100 px-1 py-0.5">not_in_channel</code> for{" "}
            {config.slackUnjoinedChannels.slice(0, 5).join(", ")}
            {config.slackUnjoinedChannels.length > 5 ? ` +${config.slackUnjoinedChannels.length - 5} more` : ""}.
          </p>
          <p className="font-medium">
            To extract pre-reads &amp; assignments from messages automatically: either invite <strong>@Academic OS</strong> to your course channels, OR add the <code className="rounded bg-amber-100 px-1 py-0.5">channels:join</code> scope in Slack App Settings → OAuth &amp; Permissions and reinstall, OR use a User OAuth Token (<code className="rounded bg-amber-100 px-1 py-0.5">xoxp-</code>).
          </p>
        </div>
      )}

      {/* Info Card */}
      <div className="min-w-0 rounded-xl border bg-surface p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Cross-Platform Sync Rules</h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={handleClearDemoData} className="text-xs">
              <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Clean Old Sample Items
            </Button>
            <Button variant="outline" size="sm" onClick={handleRelink} className="text-xs">
              <Link2 className="h-3.5 w-3.5 mr-1.5" /> Re-link Calendar ↔ Slack Subjects
            </Button>
          </div>
        </div>
        <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
          <li className="flex min-w-0 items-start gap-2">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span className="min-w-0 break-words">
              <strong>Slack Channels → Subjects:</strong> Channels like{" "}
              <code className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs">consumer-behavior</code> and{" "}
              <code className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs">business-finance</code> are imported as Subjects and linked by channel name.
            </span>
          </li>
          <li className="flex min-w-0 items-start gap-2">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span className="min-w-0 break-words">
              <strong>All Google Calendars → Schedule &amp; Readings:</strong> Pulls events from your primary and shared calendars (e.g.{" "}
              <code className="break-words rounded bg-muted px-1.5 py-0.5 font-mono text-xs">Consumer Behavior</code>,{" "}
              <code className="break-words rounded bg-muted px-1.5 py-0.5 font-mono text-xs">Design Thinking</code>,{" "}
              <code className="break-words rounded bg-muted px-1.5 py-0.5 font-mono text-xs">Book Reading</code>), links them to matching Slack Subjects, and creates Reading tasks automatically.
            </span>
          </li>
        </ul>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        {/* Google Calendar */}
        <div className="flex min-w-0 flex-col justify-between rounded-lg border bg-background p-5 shadow-sm sm:p-6">
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-blue-50 text-blue-600">
                <CalendarDays className="h-6 w-6" />
              </span>
              {config.googleConnected && (
                <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-600">
                  <Check className="h-3.5 w-3.5" /> Connected
                </span>
              )}
            </div>
            <h3 className="mt-4 text-lg font-bold">Google Calendar</h3>
            <p className="mt-2 break-words text-sm text-muted-foreground">
              Queries all your active Google Calendars (primary &amp; shared) and attaches classes to your Academic OS timetable.
            </p>
            {config.googleConnected && (
              <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                <p className="break-all font-medium">
                  Account: <span className="text-foreground">{config.googleEmail || "Active"}</span>
                </p>
                {config.googleLastSyncAt && (
                  <p>
                    Last synced: {new Date(config.googleLastSyncAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="mt-6 space-y-2">
            {config.googleConnected ? (
              <>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="cta"
                    size="sm"
                    className="flex-1 text-xs"
                    disabled={syncingGoogle}
                    onClick={() => connectOrSyncGoogle(false)}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${syncingGoogle ? "animate-spin" : ""}`} />
                    {syncingGoogle ? "Syncing..." : "Sync Events Now"}
                  </Button>
                  <Button variant="outline" size="sm" className="text-xs" onClick={() => connectOrSyncGoogle(true)} disabled={syncingGoogle}>
                    Switch Account
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-muted-foreground" onClick={handleClearAndResyncCalendar} disabled={syncingGoogle}>
                    <Trash2 className="h-3 w-3 mr-1" /> Clear &amp; Re-sync
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-red-600 hover:text-red-700" onClick={disconnectGoogle}>
                    Disconnect
                  </Button>
                </div>
              </>
            ) : (
              <Button variant="cta" size="sm" className="w-full text-xs" onClick={() => connectOrSyncGoogle(true)} disabled={syncingGoogle}>
                {syncingGoogle ? "Connecting..." : "Connect Google Calendar"}
              </Button>
            )}
          </div>
        </div>

        {/* Slack Integration */}
        <div className="flex min-w-0 flex-col justify-between rounded-lg border bg-background p-5 shadow-sm sm:p-6">
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-purple-50 text-purple-600">
                <Hash className="h-6 w-6" />
              </span>
              {config.slackConnected && (
                <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-600">
                  <Check className="h-3.5 w-3.5" /> Connected
                </span>
              )}
            </div>
            <h3 className="mt-4 text-lg font-bold">Slack Workspace</h3>
            <p className="mt-2 break-words text-sm text-muted-foreground">
              Fetches course channels from your Slack workspace as Subjects and reads messages for pre-reads &amp; deadlines.
            </p>
            {config.slackConnected && (
              <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                <p className="font-medium">
                  Status: <span className="font-semibold text-emerald-600">Connected</span>
                  {config.slackChannelsTotal ? ` · ${config.slackChannelsTotal} channels` : ""}
                </p>
                {config.slackLastSyncAt && (
                  <p>
                    Last synced: {new Date(config.slackLastSyncAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="mt-6 space-y-2">
            {config.slackConnected ? (
              <>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="cta"
                    size="sm"
                    className="flex-1 text-xs"
                    disabled={syncingSlack}
                    onClick={async () => {
                      if (!config.slackBotToken) return;
                      const tid = toast.loading("Syncing Slack channels & messages...");
                      try {
                        const r = await runSlackSync(config.slackBotToken);
                        toast.dismiss(tid);
                        if (r) {
                          toast.success(`Synced ${r.channelsTotal} channels (${r.subjects} new Subjects) & ${r.tasks} tasks!`);
                        }
                      } catch (err: any) {
                        toast.dismiss(tid);
                        toast.error("Fetch error: " + err.message);
                      }
                    }}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${syncingSlack ? "animate-spin" : ""}`} />
                    {syncingSlack ? "Syncing..." : "Sync Slack Channels"}
                  </Button>
                  <Button variant="outline" size="sm" className="text-xs" onClick={() => setIsSlackModalOpen(true)}>
                    Change Token
                  </Button>
                </div>
                <div className="flex justify-end pt-1">
                  <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-red-600 hover:text-red-700" onClick={disconnectSlack}>
                    Disconnect
                  </Button>
                </div>
              </>
            ) : (
              <Button variant="cta" size="sm" className="w-full text-xs" onClick={() => setIsSlackModalOpen(true)}>
                Connect Slack with OAuth Token
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Slack Token Modal */}
      <Dialog open={isSlackModalOpen} onOpenChange={setIsSlackModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Connect Slack Workspace</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveSlack} className="space-y-4">
            <div className="space-y-1.5">
              <Label>Slack OAuth Token (Bot xoxb- or User xoxp-)</Label>
              <Input
                placeholder="xoxb-... or xoxp-..."
                value={slackTokenInput}
                onChange={(e) => setSlackTokenInput(e.target.value)}
                required
              />
              <p className="mt-1 text-[12px] text-muted-foreground">
                Bot tokens (<code className="rounded bg-muted px-1 text-xs">xoxb-</code>) need{" "}
                <code className="rounded bg-muted px-1 text-xs">channels:join</code> or channel invites to read message history. User tokens (<code className="rounded bg-muted px-1 text-xs">xoxp-</code>) can read all channels you belong to automatically.
              </p>
            </div>
            <Button type="submit" variant="cta" className="w-full">
              Connect &amp; Fetch Real Slack Channels
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
