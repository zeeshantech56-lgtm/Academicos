import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Calendar, Hash, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SUBJECT_COLORS,
  subjectsQuery,
  tasksQuery,
  calendarEventsQuery,
  addSubject,
  deleteSubject,
} from "@/lib/data";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/app/subjects")({ component: Subjects });

function Subjects() {
  const { data: subjects = [] } = useQuery(subjectsQuery);
  const { data: tasks = [] } = useQuery(tasksQuery);
  const { data: events = [] } = useQuery(calendarEventsQuery);
  const qc = useQueryClient();
  const [f, setF] = useState({ name: "", code: "", faculty: "", color: "blue" });

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await addSubject({
        name: f.name,
        code: f.code || null,
        faculty: f.faculty || null,
        color: f.color,
      });
      toast.success("Subject added");
      setF({ name: "", code: "", faculty: "", color: f.color });
      qc.invalidateQueries({ queryKey: ["subjects"] });
    } catch (err: any) {
      toast.error(err.message || "Failed to add subject");
    }
  }

  async function remove(id: string) {
    try {
      await deleteSubject(id);
      toast.success("Subject removed");
      qc.invalidateQueries({ queryKey: ["subjects"] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["calendarEvents"] });
    } catch (err: any) {
      toast.error(err.message || "Failed to delete subject");
    }
  }

  return (
    <div className="min-w-0 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-3xl font-extrabold">Subjects</h1>
          <p className="mt-1 break-words text-sm text-muted-foreground">
            Courses synced from Slack channels and linked with your Google Calendar timetable.
          </p>
        </div>
        <Button variant="outline" size="sm" asChild className="shrink-0">
          <Link to="/app/integrations">Sync Slack Channels</Link>
        </Button>
      </div>

      <form onSubmit={add} className="grid gap-3 rounded-lg border bg-background p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-[2fr_1fr_1.5fr_auto_auto]">
        <Input placeholder="Subject name (e.g. Finance)" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Input placeholder="Code" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />
        <Input placeholder="Faculty" value={f.faculty} onChange={(e) => setF({ ...f, faculty: e.target.value })} />
        <div className="flex flex-wrap items-center gap-1.5">
          {Object.entries(SUBJECT_COLORS).map(([k, c]) => (
            <button
              type="button"
              key={k}
              onClick={() => setF({ ...f, color: k })}
              aria-label={k}
              className={cn("h-7 w-7 shrink-0 rounded-sm", c, f.color === k && "ring-2 ring-ring ring-offset-2")}
            />
          ))}
        </div>
        <Button type="submit" variant="cta" className="sm:col-span-2 lg:col-span-1">Add subject</Button>
      </form>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {subjects.map((s) => {
          const mine = tasks.filter((t) => t.subject_id === s.id);
          const open = mine.filter((t) => t.status !== "done").length;
          const scheduledClasses = events.filter((ev) => ev.subject_id === s.id).length;
          return (
            <div key={s.id} className="group relative min-w-0 overflow-hidden rounded-lg border bg-background p-6">
              <span className={cn("absolute -right-8 -top-8 h-24 w-24 rounded-full opacity-90", SUBJECT_COLORS[s.color] ?? "bg-primary")} />
              <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">{s.code ?? "Subject"}</p>
              <h3 className="mt-1 break-words pr-14 text-xl font-bold">{s.name}</h3>
              {s.faculty && <p className="truncate text-sm text-muted-foreground">{s.faculty}</p>}
              {s.slack_channel_name && (
                <p className="mt-2 inline-flex max-w-full items-center gap-1 overflow-hidden rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-primary">
                  <Hash className="h-3 w-3 shrink-0" />
                  <span className="truncate">{s.slack_channel_name}</span>
                </p>
              )}
              <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 pr-8 text-sm">
                <span>
                  <span className="font-display text-2xl font-extrabold">{open}</span> open · {mine.length - open} done
                </span>
                {scheduledClasses > 0 && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                    <Calendar className="h-3.5 w-3.5 text-primary" /> {scheduledClasses} {scheduledClasses === 1 ? "class" : "classes"}
                  </span>
                )}
              </div>
              <button
                onClick={() => remove(s.id)}
                className="absolute bottom-5 right-5 p-1 text-muted-foreground opacity-60 transition-opacity hover:text-cta focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                aria-label="Delete subject"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          );
        })}
        {!subjects.length && <p className="text-sm text-muted-foreground">No subjects yet.</p>}
      </div>
    </div>
  );
}
