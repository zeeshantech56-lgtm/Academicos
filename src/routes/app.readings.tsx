import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Calendar, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TaskDialog } from "@/components/app/TaskDialog";
import { TaskList } from "@/components/app/TaskList";
import { calendarEventsQuery, subjectsQuery, SUBJECT_COLORS, tasksQuery } from "@/lib/data";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/app/readings")({ component: Page });

function Page() {
  const { data = [] } = useQuery(tasksQuery);
  const { data: subjects = [] } = useQuery(subjectsQuery);
  const { data: events = [] } = useQuery(calendarEventsQuery);
  const [subjectFilter, setSubjectFilter] = useState<string>("all");

  const calendarSubjectIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ev of events) {
      if (ev.subject_id) ids.add(ev.subject_id);
    }
    return ids;
  }, [events]);

  const calendarSubjects = useMemo(() => {
    if (calendarSubjectIds.size === 0) return subjects;
    return subjects.filter((s) => calendarSubjectIds.has(s.id));
  }, [subjects, calendarSubjectIds]);

  const items = useMemo(() => {
    const readings = data.filter((t) => t.kind === "pre_read" || t.kind === "post_read");
    const byCalendar =
      calendarSubjectIds.size > 0
        ? readings.filter((t) => Boolean(t.subject_id && calendarSubjectIds.has(t.subject_id)))
        : readings;
    if (subjectFilter === "all") return byCalendar;
    return byCalendar.filter((t) => t.subject_id === subjectFilter);
  }, [data, calendarSubjectIds, subjectFilter]);

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-3xl font-extrabold">Readings</h1>
          <p className="mt-1 break-words text-sm text-muted-foreground">
            {calendarSubjectIds.size > 0
              ? `Pre-reads & post-reads filtered strictly to your ${calendarSubjects.length} Google Calendar subjects.`
              : "All pre-reads and post-reads."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link to="/app/calendar">
              <Calendar className="h-4 w-4 mr-1.5" /> View on Calendar
            </Link>
          </Button>
          <TaskDialog
            kinds={[
              { value: "pre_read", label: "Pre-read" },
              { value: "post_read", label: "Post-read" },
            ]}
            trigger={<Button variant="cta"><Plus />New reading</Button>}
          />
        </div>
      </div>

      {calendarSubjects.length > 0 && (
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
            All Calendar Subjects
          </button>
          {calendarSubjects.map((s) => {
            const count = data.filter(
              (t) => (t.kind === "pre_read" || t.kind === "post_read") && t.subject_id === s.id
            ).length;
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
        </div>
      )}

      <h2 className="font-bold">Open ({items.filter((t) => t.status !== "done").length})</h2>
      <TaskList tasks={items.filter((t) => t.status !== "done")} empty="No pending readings for your calendar subjects." />
      <h2 className="font-bold">Completed ({items.filter((t) => t.status === "done").length})</h2>
      <TaskList tasks={items.filter((t) => t.status === "done")} empty="Finished readings will show here." />
    </div>
  );
}
