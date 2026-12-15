import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { KIND_LABEL, SUBJECT_COLORS, formatTaskDisplay, subjectsQuery, updateTask, deleteTask, type Task } from "@/lib/data";
import { cn } from "@/lib/utils";

export function formatDue(d: string | null) {
  if (!d) return "No due date";
  const date = new Date(d);
  return date.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function TaskList({ tasks, empty }: { tasks: Task[]; empty: string }) {
  const { data: subjects = [] } = useQuery(subjectsQuery);
  const qc = useQueryClient();
  const byId = Object.fromEntries(subjects.map((s) => [s.id, s]));

  async function toggle(t: Task) {
    const done = t.status !== "done";
    try {
      await updateTask(t.id, {
        status: done ? "done" : "todo",
        completed_at: done ? new Date().toISOString() : null,
      });
      qc.invalidateQueries({ queryKey: ["tasks"] });
    } catch (err: any) {
      toast.error(err.message || "Failed to update item");
    }
  }

  async function remove(t: Task) {
    try {
      await deleteTask(t.id);
      qc.invalidateQueries({ queryKey: ["tasks"] });
      toast.success("Item deleted");
    } catch (err: any) {
      toast.error(err.message || "Failed to delete item");
    }
  }

  if (!tasks.length) return <p className="rounded-lg border border-dashed bg-background p-8 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y overflow-hidden rounded-lg border bg-background">
      {tasks.map((t) => {
        const s = t.subject_id ? byId[t.subject_id] : null;
        const overdue = t.due_at && t.status !== "done" && new Date(t.due_at) < new Date();
        const { title: displayTitle, url } = formatTaskDisplay(t.title, t.notes);
        return (
          <li key={t.id} className="group flex min-w-0 items-start gap-3 p-3.5 sm:items-center sm:gap-4 sm:p-4">
            <Checkbox checked={t.status === "done"} onCheckedChange={() => toggle(t)} aria-label="Mark done" className="mt-1 shrink-0 sm:mt-0" />
            <span className={cn("mt-2 h-2.5 w-2.5 shrink-0 rounded-full sm:mt-0", t.priority === "high" ? "bg-cta" : t.priority === "medium" ? "bg-primary" : "bg-periwinkle")} title={`${t.priority} priority`} />
            <div className="min-w-0 flex-1">
              <div className="flex items-start gap-1.5">
                <p className={cn("min-w-0 flex-1 break-words font-medium leading-snug sm:truncate", t.status === "done" && "text-muted-foreground line-through")}>
                  {displayTitle}
                </p>
                {url && (
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    title="Open attached link in Slack"
                    className="mt-0.5 shrink-0 text-primary hover:opacity-80"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                {s && (
                  <span className="inline-flex max-w-full items-center gap-1.5">
                    <span className={cn("h-2 w-2 shrink-0 rounded-sm", SUBJECT_COLORS[s.color] ?? "bg-primary")} />
                    <span className="truncate font-medium text-foreground/80">{s.name}</span>
                    <span>·</span>
                  </span>
                )}
                <span className="shrink-0">{KIND_LABEL[t.kind] || t.kind}</span>
                {t.source && t.source !== "manual" && (
                  <span className="inline-block max-w-[210px] truncate rounded bg-surface px-1.5 py-0.5 text-[10px] font-medium text-primary">
                    {t.source}
                  </span>
                )}
                <span className={cn("sm:hidden", overdue ? "font-semibold text-cta" : "text-muted-foreground")}>
                  · {overdue ? "Overdue · " : ""}{formatDue(t.due_at)}
                </span>
              </div>
            </div>
            <span className={cn("hidden shrink-0 whitespace-nowrap text-sm sm:block", overdue ? "font-semibold text-cta" : "text-muted-foreground")}>
              {overdue ? "Overdue · " : ""}{formatDue(t.due_at)}
            </span>
            <button
              onClick={() => remove(t)}
              className="shrink-0 p-1 text-muted-foreground opacity-60 transition-opacity hover:text-cta focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
              aria-label="Delete"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
