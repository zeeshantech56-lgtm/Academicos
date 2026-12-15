import { queryOptions } from "@tanstack/react-query";
import { 
  collection, 
  query, 
  where, 
  getDocs, 
  doc, 
  getDoc,
  addDoc,
  updateDoc,
  deleteDoc
} from "firebase/firestore";
import { auth, db } from "@/lib/firebase";

export interface Subject {
  id: string;
  user_id: string;
  name: string;
  code: string | null;
  faculty: string | null;
  color: string;
  slack_channel_id?: string | null;
  slack_channel_name?: string | null;
  created_at: string;
}

export interface Task {
  id: string;
  user_id: string;
  subject_id: string | null;
  kind: "assignment" | "pre_read" | "post_read" | "announcement";
  title: string;
  notes: string | null;
  due_at: string | null;
  priority: "high" | "medium" | "low";
  status: "todo" | "in_progress" | "done";
  source: string;
  created_at: string;
  completed_at?: string | null;
}

export interface CalendarEvent {
  id: string;
  user_id: string;
  title: string;
  subject_id?: string | null;
  start_at: string;
  end_at: string;
  location?: string | null;
  type: "class" | "exam" | "deadline" | "meeting";
  google_event_id?: string | null;
  calendar_id?: string | null;
  calendar_name?: string | null;
  description?: string | null;
  html_link?: string | null;
}

export const SUBJECT_COLORS: Record<string, string> = {
  blue: "bg-primary",
  red: "bg-cta",
  lavender: "bg-muted-foreground",
  periwinkle: "bg-periwinkle",
  navy: "bg-foreground",
};

export const KIND_LABEL: Record<string, string> = {
  assignment: "Assignment",
  pre_read: "Pre-read",
  post_read: "Post-read",
  announcement: "Announcement",
};

const SLACK_EMOJI_MAP: Record<string, string> = {
  blush: "😊",
  smile: "😄",
  grin: "😁",
  cherry_blossom: "🌸",
  sparkles: "✨",
  wave: "👋",
  tada: "🎉",
  books: "📚",
  book: "📖",
  memo: "📝",
  calendar: "📅",
  pushpin: "📌",
  bulb: "💡",
  warning: "⚠️",
  bell: "🔔",
  rocket: "🚀",
  fire: "🔥",
  thumbsup: "👍",
  "+1": "👍",
  clap: "👏",
  pray: "🙏",
  point_right: "👉",
  white_check_mark: "✅",
};

export function decodeDisplayText(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/&amp;apos;|&#39;|&apos;/gi, "'")
    .replace(/&amp;quot;|&quot;/gi, '"')
    .replace(/&amp;amp;|&amp;/gi, "&")
    .replace(/&amp;lt;|&lt;/gi, "<")
    .replace(/&amp;gt;|&gt;/gi, ">")
    .replace(/:([a-z0-9_+-]+):/gi, (_, name: string) => {
      const key = name.toLowerCase();
      return SLACK_EMOJI_MAP[key] ?? "";
    })
    .replace(/\s+/g, " ")
    .trim();
}

export function formatTaskDisplay(title: string, notes?: string | null): { title: string; url: string | null } {
  const raw = decodeDisplayText(title || "");
  const parenUrlMatch = raw.match(/\((https?:\/\/[^\s)]+)\)/i);
  const inlineUrlMatch = raw.match(/https?:\/\/\S+/i);
  const notesUrlMatch = (notes || "").match(/https?:\/\/[^\s)>]+/i);
  const url = parenUrlMatch?.[1] || inlineUrlMatch?.[0] || notesUrlMatch?.[0] || null;

  let clean = raw
    .replace(/\s*\(https?:\/\/[^\s)]+\)/gi, "")
    .replace(/\s*https?:\/\/\S+/gi, "")
    .replace(/\(\s*$/, "")
    .replace(/^File:\s*/i, "")
    .trim();

  if (!clean) clean = raw;
  return { title: clean, url };
}

export const subjectsQuery = queryOptions({
  queryKey: ["subjects"],
  queryFn: async (): Promise<Subject[]> => {
    const user = auth.currentUser;
    if (!user) return [];
    try {
      const q = query(collection(db, "subjects"), where("user_id", "==", user.uid));
      const snap = await getDocs(q);
      const list: Subject[] = [];
      snap.forEach((d) => {
        list.push({ id: d.id, ...d.data() } as Subject);
      });
      return list.sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      console.error("subjectsQuery error:", e);
      return [];
    }
  },
});

export const tasksQuery = queryOptions({
  queryKey: ["tasks"],
  queryFn: async (): Promise<Task[]> => {
    const user = auth.currentUser;
    if (!user) return [];
    try {
      const q = query(collection(db, "tasks"), where("user_id", "==", user.uid));
      const snap = await getDocs(q);
      const list: Task[] = [];
      snap.forEach((d) => {
        list.push({ id: d.id, ...d.data() } as Task);
      });
      return list.sort((a, b) => {
        if (!a.due_at) return 1;
        if (!b.due_at) return -1;
        return new Date(a.due_at).getTime() - new Date(b.due_at).getTime();
      });
    } catch (e) {
      console.error("tasksQuery error:", e);
      return [];
    }
  },
});

export const calendarEventsQuery = queryOptions({
  queryKey: ["calendarEvents"],
  queryFn: async (): Promise<CalendarEvent[]> => {
    const user = auth.currentUser;
    if (!user) return [];
    try {
      const q = query(collection(db, "calendar_events"), where("user_id", "==", user.uid));
      const snap = await getDocs(q);
      const list: CalendarEvent[] = [];
      snap.forEach((d) => {
        list.push({ id: d.id, ...d.data() } as CalendarEvent);
      });
      return list.sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime());
    } catch (e) {
      console.error("calendarEventsQuery error:", e);
      return [];
    }
  },
});

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async () => {
    const user = auth.currentUser;
    if (!user) return null;
    try {
      const snap = await getDoc(doc(db, "profiles", user.uid));
      const profile = snap.exists() ? snap.data() : null;
      const role = (profile as any)?.role || "user";
      return {
        user: {
          id: user.uid,
          email: user.email,
          displayName: user.displayName,
        },
        profile,
        roles: [role],
        isAdmin: role === "super_admin" || role === "admin",
      };
    } catch (e) {
      console.error("meQuery error:", e);
      return {
        user: {
          id: user.uid,
          email: user.email,
          displayName: user.displayName,
        },
        profile: null,
        roles: ["user"],
        isAdmin: false,
      };
    }
  },
});

export async function addSubject(data: Omit<Subject, "id" | "user_id" | "created_at">) {
  const user = auth.currentUser;
  if (!user) throw new Error("Not logged in");
  const docRef = await addDoc(collection(db, "subjects"), {
    ...data,
    user_id: user.uid,
    created_at: new Date().toISOString(),
  });
  return docRef.id;
}

export async function deleteSubject(id: string) {
  await deleteDoc(doc(db, "subjects", id));
}

export async function addTask(data: Omit<Task, "id" | "user_id" | "created_at">) {
  const user = auth.currentUser;
  if (!user) throw new Error("Not logged in");
  const docRef = await addDoc(collection(db, "tasks"), {
    ...data,
    user_id: user.uid,
    created_at: new Date().toISOString(),
  });
  return docRef.id;
}

export async function updateTask(id: string, updates: Partial<Task>) {
  await updateDoc(doc(db, "tasks", id), updates);
}

export async function deleteTask(id: string) {
  await deleteDoc(doc(db, "tasks", id));
}

export async function addCalendarEvent(data: Omit<CalendarEvent, "id" | "user_id">) {
  const user = auth.currentUser;
  if (!user) throw new Error("Not logged in");
  const docRef = await addDoc(collection(db, "calendar_events"), {
    ...data,
    user_id: user.uid,
  });
  return docRef.id;
}

export async function updateCalendarEvent(id: string, updates: Partial<CalendarEvent>) {
  await updateDoc(doc(db, "calendar_events", id), updates);
}

export async function deleteCalendarEvent(id: string) {
  await deleteDoc(doc(db, "calendar_events", id));
}
