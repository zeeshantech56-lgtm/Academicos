import { auth, db } from "@/lib/firebase";
import { collection, getDocs, query, where, addDoc, updateDoc, doc, deleteDoc } from "firebase/firestore";
import { decodeDisplayText } from "@/lib/data";
import type { GoogleCalendarListItem } from "@/lib/integrationsConfig";

export interface SlackSyncReport {
  subjects: number;
  tasks: number;
  channelsTotal: number;
  channelsReadable: number;
  unjoinedChannels: string[];
}

export interface CalendarSyncReport {
  events: number;
  updatedEvents: number;
  tasks: number;
  calendarsSynced: GoogleCalendarListItem[];
}

// Channels to exclude from academic subjects (noise / social / cohort-wide)
const NON_SUBJECT_CHANNELS = new Set([
  "social",
  "request-time-off",
  "new-channel",
  "clubs-at-crucible",
  "daadi-maa-ke-nuske",
  "library-ledger",
  "all-crucible",
  "crucible-neo-batch",
  "teaching-assistants",
  "quant-me-in",
  "quant-querors",
  "quant-tastics",
  "general",
  "random",
  "pg",
  "pg-neo",
]);

// General announcement channels to scan for tasks/readings even though they aren't a single Subject
const ANNOUNCEMENT_SCAN_CHANNELS = new Set([
  "all-crucible",
  "crucible-neo-batch",
  "teaching-assistants",
]);

const MOCK_SUBJECT_NAMES = new Set([
  "Corporate Finance",
  "Marketing Management",
  "Operations & Supply Chain",
  "Business Analytics",
]);

const MOCK_EVENT_TITLES = new Set([
  "Corporate Finance: Capital Structure",
  "Corporate Finance: Valuation Lab",
  "Marketing Mgmt: Customer Lifetime Value",
  "Marketing Mgmt: Digital Campaigns",
  "Operations: Process Flow & Inventory",
  "Analytics: Machine Learning in Business",
]);

// Remove leftover mock/demo subjects, tasks, and calendar events created by the old sample generator
export async function clearMockAndDemoData(): Promise<{ tasks: number; subjects: number; events: number }> {
  const user = auth.currentUser;
  if (!user) return { tasks: 0, subjects: 0, events: 0 };

  let tasksRemoved = 0;
  let subjectsRemoved = 0;
  let eventsRemoved = 0;

  const [taskSnap, subjSnap, evSnap] = await Promise.all([
    getDocs(query(collection(db, "tasks"), where("user_id", "==", user.uid))),
    getDocs(query(collection(db, "subjects"), where("user_id", "==", user.uid))),
    getDocs(query(collection(db, "calendar_events"), where("user_id", "==", user.uid))),
  ]);

  for (const d of taskSnap.docs) {
    const data = d.data();
    if (data["source"] === "automated_sync") {
      await deleteDoc(doc(db, "tasks", d.id));
      tasksRemoved++;
    }
  }

  for (const d of subjSnap.docs) {
    const data = d.data();
    if (!data["slack_channel_id"] && MOCK_SUBJECT_NAMES.has(data["name"] as string)) {
      await deleteDoc(doc(db, "subjects", d.id));
      subjectsRemoved++;
    }
  }

  for (const d of evSnap.docs) {
    const data = d.data();
    if (!data["google_event_id"] && !data["calendar_id"] && MOCK_EVENT_TITLES.has(data["title"] as string)) {
      await deleteDoc(doc(db, "calendar_events", d.id));
      eventsRemoved++;
    }
  }

  return { tasks: tasksRemoved, subjects: subjectsRemoved, events: eventsRemoved };
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "into", "intro", "introduction", "to", "of",
  "in", "at", "on", "basics", "foundation", "foundations", "management",
  "reading", "book", "hour", "neo", "lunch", "break", "demo", "day", "session",
]);

// Map Slack channel name to clean academic Subject Name & Code (strips batch suffixes -neo, -n, -all)
export function cleanSubjectName(channelName: string): { name: string; code: string } {
  const rawWords = channelName.split(/[-_]/).filter(Boolean);
  const last = rawWords[rawWords.length - 1]?.toLowerCase();
  const words =
    rawWords.length > 1 && (last === "neo" || last === "n" || last === "all")
      ? rawWords.slice(0, -1)
      : rawWords;

  const formatted = words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");

  const code =
    words
      .map((w) => w.charAt(0).toUpperCase())
      .join("")
      .slice(0, 4) + "-101";

  return { name: formatted, code };
}

/**
 * Matches a calendar event or message text to the best academic Subject.
 * Normalizes common abbreviations/typos (dt -> design thinking, gtm -> go to market, bussiness -> business).
 */
export function matchSubjectForText(
  text: string,
  subjects: { id: string; name: string; slack_channel_name?: string | null }[]
): string | null {
  const normalized = text
    .toLowerCase()
    .replace(/\bbussiness\b/g, "business")
    .replace(/\bdt\b/g, "design thinking")
    .replace(/\bgtm\b/g, "go to market")
    .replace(/\bmebs\b/g, "managerial economics business strategy");

  const lower = normalized.replace(/[^a-z0-9\s]/g, " ");
  const textWords = new Set(lower.split(/\s+/).filter((w) => w.length >= 3 && !STOP_WORDS.has(w)));

  let bestId: string | null = null;
  let bestScore = 0;

  for (const s of subjects) {
    const subjLower = s.name.toLowerCase();
    const chanLower = (s.slack_channel_name || "").replace(/[-_]/g, " ").toLowerCase();

    if (lower.includes(subjLower) || (chanLower && lower.includes(chanLower))) {
      return s.id;
    }

    const subjTokens = subjLower
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));

    if (subjTokens.length === 0) continue;

    let matches = 0;
    for (const token of subjTokens) {
      if (textWords.has(token)) {
        matches++;
      }
    }

    if (matches > 0) {
      const score = matches / subjTokens.length + matches * 0.1;
      if (score > bestScore) {
        bestScore = score;
        bestId = s.id;
      }
    }
  }

  return bestId;
}

// Clean Slack mrkdwn syntax (<#C|name>, <url|label>, <@U>) and decode entities/shortcodes into readable text
export function cleanSlackText(raw: string): string {
  const cleaned = raw
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:\/\/[^>]+)>/g, "$1")
    .replace(/<@[A-Z0-9]+>/g, "@member")
    .replace(/<!channel>|<!here>|<!everyone>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return decodeDisplayText(cleaned);
}

// Extract readable text + attached file titles from a Slack message object
export function extractSlackMessageContent(msg: any): string {
  const parts: string[] = [];
  if (msg.text) parts.push(msg.text);
  if (Array.isArray(msg.attachments)) {
    for (const att of msg.attachments) {
      if (att.title) parts.push(att.title);
      if (att.text) parts.push(att.text);
    }
  }
  if (Array.isArray(msg.files)) {
    for (const f of msg.files) {
      if (f.title || f.name) {
        parts.push(`${f.title || f.name}`);
        if (f.permalink) parts.push(f.permalink);
      }
    }
  }
  return parts.join("\n").trim();
}

// AI parser for academic keywords in Slack messages anchored to the message timestamp
export function parseAcademicMessage(
  rawText: string,
  slackTs?: string
): {
  kind: "assignment" | "pre_read" | "post_read" | "announcement";
  title: string;
  notes: string;
  due_at: string | null;
  priority: "high" | "medium" | "low";
} {
  const text = cleanSlackText(rawText);
  const lower = text.toLowerCase();

  let kind: "assignment" | "pre_read" | "post_read" | "announcement" = "assignment";
  if (
    lower.includes("pre-read") ||
    lower.includes("pre read") ||
    lower.includes("preread") ||
    lower.includes("reading for class") ||
    lower.includes("reading hour") ||
    lower.includes("before class") ||
    lower.includes("read chapter") ||
    lower.includes("reading material") ||
    lower.includes("case study") ||
    lower.includes("hbr") ||
    lower.includes("read this article") ||
    lower.includes("read any news article")
  ) {
    kind = "pre_read";
  } else if (
    lower.includes("post-read") ||
    lower.includes("post read") ||
    lower.includes("postread") ||
    lower.includes("recap sheet") ||
    lower.includes("recap") ||
    lower.includes("post class") ||
    lower.includes("supplementary") ||
    lower.includes("session presentations") ||
    lower.includes("session ppt") ||
    lower.includes(".pptx")
  ) {
    kind = "post_read";
  } else if (lower.includes("announcement") || lower.includes("reminder") || lower.includes("note:") || lower.includes("fyi")) {
    kind = "announcement";
  }

  let priority: "high" | "medium" | "low" = "medium";
  if (
    lower.includes("urgent") ||
    lower.includes("exam") ||
    lower.includes("quiz") ||
    lower.includes("graded") ||
    lower.includes("final submission") ||
    lower.includes("submission deadline") ||
    lower.includes("asap") ||
    lower.includes("deadline") ||
    lower.includes("non-negotiable")
  ) {
    priority = "high";
  } else if (lower.includes("optional") || lower.includes("extra") || lower.includes("fyi") || kind === "post_read") {
    priority = "low";
  }

  const baseDate = slackTs ? new Date(parseFloat(slackTs) * 1000) : new Date();
  let due_at: string | null = null;

  // Check for explicit Crucible DOT deadline e.g. "Submission deadline: *21 Dec, 9:00 PM*"
  const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const dotMatch = text.match(/Submission deadline:\s*\*?(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?:,\s*(\d{1,2}):(\d{2})\s*(AM|PM))?/i);
  const dateMatch1 = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
  const dateMatch2 = lower.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/);

  if (dotMatch) {
    const day = parseInt(dotMatch[1]!, 10);
    const month = monthNames.indexOf(dotMatch[2]!.toLowerCase());
    let hour = dotMatch[3] ? parseInt(dotMatch[3], 10) : 23;
    const min = dotMatch[4] ? parseInt(dotMatch[4], 10) : 59;
    const ampm = dotMatch[5]?.toUpperCase();
    if (ampm === "PM" && hour < 12) hour += 12;
    if (ampm === "AM" && hour === 12) hour = 0;
    const d = new Date(baseDate.getFullYear(), month, day, hour, min, 0, 0);
    due_at = d.toISOString();
  } else if (dateMatch1) {
    const day = parseInt(dateMatch1[1]!, 10);
    const month = monthNames.indexOf(dateMatch1[2]!);
    const d = new Date(baseDate.getFullYear(), month, day, kind === "pre_read" ? 9 : 23, 59, 0, 0);
    due_at = d.toISOString();
  } else if (dateMatch2) {
    const month = monthNames.indexOf(dateMatch2[1]!);
    const day = parseInt(dateMatch2[2]!, 10);
    const d = new Date(baseDate.getFullYear(), month, day, kind === "pre_read" ? 9 : 23, 59, 0, 0);
    due_at = d.toISOString();
  } else if (lower.includes("tomorrow")) {
    const d = new Date(baseDate);
    d.setDate(d.getDate() + 1);
    d.setHours(kind === "pre_read" ? 9 : 23, 59, 0, 0);
    due_at = d.toISOString();
  } else if (lower.includes("tonight") || lower.includes("today") || lower.includes("eod")) {
    const d = new Date(baseDate);
    d.setHours(23, 59, 0, 0);
    due_at = d.toISOString();
  } else {
    const daysMap: Record<string, number> = {
      sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
    };
    let matchedWeekday = false;
    for (const [dayName, dayNum] of Object.entries(daysMap)) {
      if (new RegExp(`\\b${dayName}\\b`).test(lower)) {
        const d = new Date(baseDate);
        const diff = (dayNum + 7 - d.getDay()) % 7 || 7;
        d.setDate(d.getDate() + diff);
        d.setHours(kind === "pre_read" ? 9 : 23, 59, 0, 0);
        due_at = d.toISOString();
        matchedWeekday = true;
        break;
      }
    }
    if (!matchedWeekday) {
      const d = new Date(baseDate);
      d.setDate(d.getDate() + (kind === "pre_read" ? 1 : 2));
      d.setHours(kind === "pre_read" ? 9 : 23, 59, 0, 0);
      due_at = d.toISOString();
    }
  }

  // Extract clean title for DOT assessment posts or meaningful first line (skipping greetings)
  const dotTitleMatch = rawText.match(/\*(?:New assessment posted|Reminder — assessment open|Closing in ~?\d+ hours):\*\s*\*([^*]+)\*/i);
  const greetingPattern = /^(?:hello|hi|hey|good morning|good afternoon|good evening)(?:\s+(?:everyone|all|people|guys|neos|folks|team|students))?[,!.:]*$/i;
  const lines = rawText
    .split("\n")
    .map((l) => cleanSlackText(l).replace(/\*+/g, "").replace(/^:[a-z0-9_+-]+:\s*/gi, "").trim())
    .filter((l) => l.length > 0 && !greetingPattern.test(l));

  let title = dotTitleMatch?.[1]?.replace(/\*+/g, "").trim() || lines[0] || text.replace(/\*+/g, "").substring(0, 85);
  // If first line still begins with "Hello Everyone, ...", strip the greeting prefix
  title = title.replace(/^(?:hello|hi|hey|good morning|good afternoon|good evening)\s+(?:everyone|all|people|guys|neos|folks)[,!.:]*\s*/i, "").trim();
  if (!title) title = text.replace(/\*+/g, "").substring(0, 85);
  if (title.length > 90) {
    title = title.substring(0, 87) + "...";
  }

  return {
    kind,
    title,
    notes: text,
    due_at,
    priority,
  };
}

// Call Slack API through the serverless proxy
async function callSlackApi(endpoint: string, token: string, params: Record<string, any> = {}) {
  const res = await fetch("/api/slack-proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint, token, params }),
  });
  if (!res.ok) {
    const url = new URL(`https://slack.com/api/${endpoint}`);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") url.searchParams.append(k, String(v));
    });
    const direct = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });
    return await direct.json();
  }
  return await res.json();
}

// Re-link any unlinked calendar events and tasks to matching Slack subjects
export async function relinkCalendarEventsToSubjects(): Promise<number> {
  const user = auth.currentUser;
  if (!user) return 0;

  const [subjSnap, eventSnap] = await Promise.all([
    getDocs(query(collection(db, "subjects"), where("user_id", "==", user.uid))),
    getDocs(query(collection(db, "calendar_events"), where("user_id", "==", user.uid))),
  ]);

  const subjects = subjSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      name: (data["name"] as string) || "",
      slack_channel_name: (data["slack_channel_name"] as string) || null,
    };
  });

  let relinked = 0;
  for (const evDoc of eventSnap.docs) {
    const data = evDoc.data();
    const matched = matchSubjectForText(`${data["title"] || ""} ${data["description"] || ""}`, subjects);
    if (matched && matched !== data["subject_id"]) {
      await updateDoc(doc(db, "calendar_events", evDoc.id), { subject_id: matched });
      relinked++;
    }
  }
  return relinked;
}

// 1. REAL SLACK SYNC (supports xoxb- Bot tokens & xoxp- User tokens, with pagination & diagnostics)
export async function syncRealSlack(token: string): Promise<SlackSyncReport> {
  const user = auth.currentUser;
  if (!user) throw new Error("Please log in first");
  if (!token || (!token.startsWith("xoxb-") && !token.startsWith("xoxp-"))) {
    throw new Error("Invalid Slack Token. Must start with 'xoxb-' (Bot) or 'xoxp-' (User).");
  }

  const allChannels: any[] = [];
  let cursor = "";
  const listEndpoint = token.startsWith("xoxp-") ? "users.conversations" : "conversations.list";
  for (let page = 0; page < 5; page++) {
    const listData = await callSlackApi(listEndpoint, token, {
      types: "public_channel,private_channel",
      exclude_archived: "true",
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });

    if (!listData.ok) {
      throw new Error(`Slack API error: ${listData.error || "Unable to list channels"}`);
    }

    if (Array.isArray(listData.channels)) {
      allChannels.push(...listData.channels);
    }
    cursor = listData.response_metadata?.next_cursor || "";
    if (!cursor) break;
  }

  // Automatically clean up any leftover old mock/demo items before syncing real Slack data
  await clearMockAndDemoData();

  const academicChannels = allChannels.filter(
    (ch) => !ch.is_archived && !NON_SUBJECT_CHANNELS.has(ch.name.toLowerCase())
  );
  const memberChannelIds = new Set(academicChannels.map((c) => c.id));

  const existingSubjSnap = await getDocs(query(collection(db, "subjects"), where("user_id", "==", user.uid)));
  const subjectMap = new Map<string, { id: string; slack_channel_name?: string | null }>();
  const subjectByChannelId = new Map<string, { id: string; name: string; slack_channel_name?: string | null }>();
  for (const d of existingSubjSnap.docs) {
    const data = d.data();
    const sChanId = data["slack_channel_id"] as string | undefined;
    const sChanName = ((data["slack_channel_name"] as string) || "").toLowerCase();
    const subjName = (data["name"] as string) || "";

    // When using xoxp- (users.conversations), prune stale/non-subject/duplicate subjects
    if (
      token.startsWith("xoxp-") &&
      ((sChanId && !memberChannelIds.has(sChanId)) ||
        (sChanName && NON_SUBJECT_CHANNELS.has(sChanName)) ||
        (sChanId && subjectByChannelId.has(sChanId)) ||
        (!sChanId && subjectMap.has(subjName.toLowerCase())))
    ) {
      await deleteDoc(doc(db, "subjects", d.id));
      continue;
    }
    const info = {
      id: d.id,
      name: subjName,
      slack_channel_name: (data["slack_channel_name"] as string) || null,
    };
    subjectMap.set(subjName.toLowerCase(), info);
    if (sChanId) subjectByChannelId.set(sChanId, info);
  }

  const existingTaskSnap = await getDocs(query(collection(db, "tasks"), where("user_id", "==", user.uid)));
  const existingTasks = new Set<string>();
  for (const d of existingTaskSnap.docs) {
    const data = d.data();
    const src = (data["source"] as string) || "";
    // Refresh open Slack-synced tasks cleanly so old noisy/pre-parser items are replaced accurately
    if (token.startsWith("xoxp-") && src.startsWith("Slack (") && data["status"] !== "done") {
      await deleteDoc(doc(db, "tasks", d.id));
      continue;
    }
    existingTasks.add(data["title"] as string);
  }

  const colors = ["blue", "red", "lavender", "periwinkle", "navy"];
  let colorIndex = subjectMap.size;

  let createdSubjects = 0;
  let createdTasks = 0;
  let channelsReadable = 0;
  const unjoinedChannels: string[] = [];

  // First ensure all academic channels exist as Subjects
  const channelsToScan: { ch: any; subjectId: string | null }[] = [];

  for (const ch of academicChannels) {
    const { name: subjectName, code: subjectCode } = cleanSubjectName(ch.name);
    const existing = subjectByChannelId.get(ch.id) || subjectMap.get(subjectName.toLowerCase());
    let subjectId = existing?.id;

    if (!subjectId) {
      const docRef = await addDoc(collection(db, "subjects"), {
        user_id: user.uid,
        name: subjectName,
        code: subjectCode,
        faculty: null,
        color: colors[colorIndex % colors.length],
        slack_channel_id: ch.id,
        slack_channel_name: ch.name,
        created_at: new Date().toISOString(),
      });
      subjectId = docRef.id;
      subjectMap.set(subjectName.toLowerCase(), { id: subjectId, slack_channel_name: ch.name });
      createdSubjects++;
      colorIndex++;
    } else if (!existing?.slack_channel_name || (existing as any).name !== subjectName) {
      await updateDoc(doc(db, "subjects", subjectId), {
        name: subjectName,
        code: subjectCode,
        slack_channel_id: ch.id,
        slack_channel_name: ch.name,
      });
      subjectMap.set(subjectName.toLowerCase(), { id: subjectId, slack_channel_name: ch.name });
    }
    channelsToScan.push({ ch, subjectId });
  }

  // Also scan cohort-wide announcement channels (all-crucible, teaching-assistants) and match to subjects
  for (const ch of allChannels) {
    if (!ch.is_archived && ANNOUNCEMENT_SCAN_CHANNELS.has(ch.name.toLowerCase())) {
      channelsToScan.push({ ch, subjectId: null });
    }
  }

  const subjectsForMatch = Array.from(subjectMap.entries()).map(([name, info]) => ({
    id: info.id,
    name,
    slack_channel_name: info.slack_channel_name || null,
  }));

  // Determine which Subjects are actually present on the user's Google Calendar
  const calEventsSnap = await getDocs(query(collection(db, "calendar_events"), where("user_id", "==", user.uid)));
  const calendarSubjectIds = new Set<string>();
  for (const evDoc of calEventsSnap.docs) {
    const ev = evDoc.data();
    const matched = matchSubjectForText(`${ev["title"] || ""} ${ev["description"] || ""}`, subjectsForMatch);
    if (matched) {
      calendarSubjectIds.add(matched);
      if (matched !== ev["subject_id"]) {
        await updateDoc(doc(db, "calendar_events", evDoc.id), { subject_id: matched });
      }
    } else if (ev["subject_id"]) {
      calendarSubjectIds.add(ev["subject_id"] as string);
    }
  }

  const cutoffMs = Date.now() - 21 * 24 * 60 * 60 * 1000;

  for (const { ch, subjectId } of channelsToScan) {
    // Only extract tasks from Slack channels belonging to Subjects on the Calendar (plus announcement channels matched to Calendar subjects)
    if (calendarSubjectIds.size > 0 && subjectId && !calendarSubjectIds.has(subjectId)) {
      continue;
    }

    try {
      if (token.startsWith("xoxb-") && !ch.is_member && !ch.is_private) {
        await callSlackApi("conversations.join", token, { channel: ch.id }).catch(() => {});
      }

      const histData = await callSlackApi("conversations.history", token, {
        channel: ch.id,
        limit: 50,
      });

      if (!histData.ok) {
        if (histData.error === "not_in_channel" || histData.error === "missing_scope") {
          unjoinedChannels.push(`#${ch.name}`);
        }
        continue;
      }

      channelsReadable++;
      if (Array.isArray(histData.messages)) {
        for (const msg of histData.messages) {
          if (msg.subtype && msg.subtype !== "file_share") continue;
          const content = extractSlackMessageContent(msg);
          if (!content) continue;

          const msgMs = msg.ts ? parseFloat(msg.ts) * 1000 : Date.now();
          const lower = content.toLowerCase();

          // Skip chatter, results, feedback forms, and random class photos
          if (
            lower.includes("results are out") ||
            lower.includes("feedback is now open") ||
            lower.includes("thank you for a great") ||
            lower.includes("send the group pictures") ||
            lower.includes("mindblown") ||
            lower.includes("amazing poem") ||
            lower.includes("ignore the above") ||
            lower.startsWith("just going through")
          ) {
            continue;
          }

          const hasAcademicFile =
            Array.isArray(msg.files) &&
            msg.files.some((f: any) => {
              const fname = ((f.title || f.name || "") as string).toLowerCase();
              return (
                fname.endsWith(".pdf") ||
                fname.endsWith(".ppt") ||
                fname.endsWith(".pptx") ||
                fname.endsWith(".doc") ||
                fname.endsWith(".docx") ||
                fname.endsWith(".xls") ||
                fname.endsWith(".xlsx") ||
                fname.endsWith(".csv") ||
                fname.includes("grps") ||
                fname.includes("sheet")
              );
            });

          const isAcademic =
            lower.includes("pre-read") ||
            lower.includes("pre read") ||
            lower.includes("preread") ||
            lower.includes("post-read") ||
            lower.includes("post read") ||
            lower.includes("postread") ||
            lower.includes("recap sheet") ||
            lower.includes("new assessment posted") ||
            lower.includes("reminder — assessment open") ||
            lower.includes("assignment") ||
            lower.includes("submission") ||
            lower.includes("submit") ||
            lower.includes("upload your portfolio") ||
            lower.includes("update this sheet") ||
            lower.includes("update your team") ||
            lower.includes("fill in their group") ||
            lower.includes("retake quiz") ||
            lower.includes("deadline") ||
            lower.includes("homework") ||
            lower.includes("problem set") ||
            lower.includes("case study") ||
            lower.includes("presentation") ||
            lower.includes("syllabus") ||
            hasAcademicFile;

          if (!isAcademic) continue;

          const parsed = parseAcademicMessage(content, msg.ts);
          // Skip old messages from previous months whose due date has already passed (> 7 days ago)
          const dueMs = parsed.due_at ? new Date(parsed.due_at).getTime() : msgMs;
          if (msgMs < cutoffMs && dueMs < Date.now() - 7 * 24 * 60 * 60 * 1000) continue;

          const resolvedSubjectId = subjectId || matchSubjectForText(content, subjectsForMatch);
          if (!resolvedSubjectId) continue;
          if (calendarSubjectIds.size > 0 && !calendarSubjectIds.has(resolvedSubjectId)) continue;

          if (!existingTasks.has(parsed.title)) {
            await addDoc(collection(db, "tasks"), {
              user_id: user.uid,
              subject_id: resolvedSubjectId,
              title: parsed.title,
              notes: parsed.notes,
              kind: parsed.kind,
              priority: parsed.priority,
              status: "todo",
              source: `Slack (#${ch.name})`,
              due_at: parsed.due_at,
              created_at: new Date().toISOString(),
            });
            existingTasks.add(parsed.title);
            createdTasks++;
          }
        }
      }
    } catch (e) {
      console.warn(`Could not read messages from #${ch.name}:`, e);
    }
  }

  // Re-link any calendar events to newly imported Slack subjects
  await relinkCalendarEventsToSubjects();

  return {
    subjects: createdSubjects,
    tasks: createdTasks,
    channelsTotal: academicChannels.length,
    channelsReadable,
    unjoinedChannels,
  };
}

// Fetch the list of the user's Google Calendars (primary + secondary/shared calendars)
export async function fetchGoogleCalendarList(accessToken: string): Promise<GoogleCalendarListItem[]> {
  const res = await fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const errObj = new Error(err?.error?.message || `Google Calendar API error ${res.status}`) as any;
    errObj.status = res.status;
    throw errObj;
  }

  const data = await res.json();
  const items: any[] = data.items || [];

  return items
    .filter((c) => {
      const id = (c.id || "").toLowerCase();
      // Exclude system birthday/holiday noise by default unless primary
      if (!c.primary && (id.includes("#contacts@group.v.calendar.google.com") || id.includes("#holiday@group.v.calendar.google.com"))) {
        return false;
      }
      return true;
    })
    .map((c) => ({
      id: c.id,
      summary: c.summaryOverride || c.summary || "Calendar",
      primary: Boolean(c.primary),
      backgroundColor: c.backgroundColor,
      accessRole: c.accessRole,
    }));
}

// 2. REAL GOOGLE CALENDAR SYNC across ALL active calendars (primary + shared/secondary)
export async function syncRealGoogleCalendar(
  accessToken: string,
  selectedCalendarIds?: string[]
): Promise<CalendarSyncReport> {
  const user = auth.currentUser;
  if (!user) throw new Error("User not authenticated");
  if (!accessToken) {
    const e = new Error("Google access token missing. Please reconnect Google Calendar.") as any;
    e.status = 401;
    throw e;
  }

  // 1. Discover all user calendars (primary + secondary/shared)
  let calendars = await fetchGoogleCalendarList(accessToken);
  if (calendars.length === 0) {
    calendars = [{ id: "primary", summary: "Primary Calendar", primary: true }];
  }

  const targetCalendars =
    selectedCalendarIds && selectedCalendarIds.length > 0
      ? calendars.filter((c) => selectedCalendarIds.includes(c.id))
      : calendars;

  const calendarsToSync = targetCalendars.length > 0 ? targetCalendars : calendars;

  // Fetch past 14 days through next 90 days so full current week + upcoming semester are loaded
  const timeMin = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const timeMax = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

  // Load existing subjects so we can link calendar events and tasks directly to Slack subjects
  const existingSubjSnap = await getDocs(query(collection(db, "subjects"), where("user_id", "==", user.uid)));
  const subjectsList = existingSubjSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      name: (data["name"] as string) || "",
      slack_channel_name: (data["slack_channel_name"] as string) || null,
    };
  });

  // Existing calendar events in Firestore for deduplication & linking updates
  const existingEventSnap = await getDocs(query(collection(db, "calendar_events"), where("user_id", "==", user.uid)));
  const existingByKey = new Map<string, { docId: string; data: any }>();
  existingEventSnap.docs.forEach((d) => {
    const data = d.data();
    if (data["google_event_id"]) {
      existingByKey.set(`gid:${data["google_event_id"]}`, { docId: d.id, data });
    }
    existingByKey.set(`ts:${data["title"]}_${data["start_at"]}`, { docId: d.id, data });
  });

  // Existing tasks for deduplication
  const existingTaskSnap = await getDocs(query(collection(db, "tasks"), where("user_id", "==", user.uid)));
  const existingTasks = new Set(existingTaskSnap.docs.map((d) => d.data()["title"] as string));

  let addedEvents = 0;
  let updatedEvents = 0;
  let addedTasks = 0;

  for (const cal of calendarsToSync) {
    let pageToken = "";
    for (let page = 0; page < 4; page++) {
      const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
        cal.id
      )}/events?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(
        timeMax
      )}&singleEvents=true&orderBy=startTime&maxResults=250${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;

      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!res.ok) {
        if (res.status === 401) {
          const errObj = new Error("Google Calendar session expired (401). Re-authenticating...") as any;
          errObj.status = 401;
          throw errObj;
        }
        console.warn(`Calendar ${cal.summary} returned ${res.status}`);
        break;
      }

      const data = await res.json();
      const items: any[] = data.items || [];

      for (const item of items) {
        if (item.status === "cancelled") continue;

        const summary = item.summary?.trim() || "Scheduled Event";
        const start = item.start?.dateTime || item.start?.date || new Date().toISOString();
        const end = item.end?.dateTime || item.end?.date || start;
        const location = item.location || item.hangoutLink || null;
        const description = item.description || null;
        const googleEventId = item.id ? `${cal.id}_${item.id}` : null;
        const htmlLink = item.htmlLink || null;

        const lower = summary.toLowerCase();
        let type: "class" | "exam" | "deadline" | "meeting" = "class";
        if (lower.includes("exam") || lower.includes("quiz") || lower.includes("test") || lower.includes("midterm") || lower.includes("final")) {
          type = "exam";
        } else if (lower.includes("due") || lower.includes("submission") || lower.includes("deadline") || lower.includes("assignment")) {
          type = "deadline";
        } else if (lower.includes("meeting") || lower.includes("sync") || lower.includes("break") || lower.includes("lunch")) {
          type = "meeting";
        }

        const matchedSubjectId = matchSubjectForText(`${summary} ${description || ""}`, subjectsList);

        const existingMatch =
          (googleEventId ? existingByKey.get(`gid:${googleEventId}`) : undefined) ||
          existingByKey.get(`ts:${summary}_${start}`);

        if (existingMatch) {
          // Update metadata or subject link if missing/changed (only if docId is valid)
          const cur = existingMatch.data;
          if (
            existingMatch.docId &&
            ((!cur["subject_id"] && matchedSubjectId) ||
              !cur["calendar_name"] ||
              cur["end_at"] !== end ||
              cur["location"] !== location)
          ) {
            const updates = {
              subject_id: cur["subject_id"] || matchedSubjectId,
              calendar_id: cal.id,
              calendar_name: cal.summary,
              google_event_id: googleEventId,
              end_at: end,
              location,
              description,
              html_link: htmlLink,
            };
            await updateDoc(doc(db, "calendar_events", existingMatch.docId), updates);
            Object.assign(existingMatch.data, updates);
            updatedEvents++;
          }
        } else {
          const newEventData = {
            user_id: user.uid,
            subject_id: matchedSubjectId,
            title: summary,
            start_at: start,
            end_at: end,
            location,
            description,
            html_link: htmlLink,
            google_event_id: googleEventId,
            calendar_id: cal.id,
            calendar_name: cal.summary,
            type,
          };
          const createdRef = await addDoc(collection(db, "calendar_events"), newEventData);
          const entry = { docId: createdRef.id, data: newEventData };
          if (googleEventId) existingByKey.set(`gid:${googleEventId}`, entry);
          existingByKey.set(`ts:${summary}_${start}`, entry);
          addedEvents++;
        }

        // Convert Reading, Submission, or Exam blocks into Dashboard & Readings tasks (skip past events older than 1 day)
        const isUpcoming = new Date(start).getTime() >= Date.now() - 24 * 60 * 60 * 1000;
        const isBookReading = lower.includes("reading") || lower.includes("book reading") || lower.includes("pre-read");
        const isSubmission = type === "deadline" || lower.includes("submission") || lower.includes("due");
        const isExam = type === "exam";

        const taskTitle = `${summary} (${new Date(start).toLocaleDateString(undefined, { month: "short", day: "numeric" })})`;
        if (isUpcoming && (isBookReading || isSubmission || isExam) && !existingTasks.has(summary) && !existingTasks.has(taskTitle)) {
          await addDoc(collection(db, "tasks"), {
            user_id: user.uid,
            subject_id: matchedSubjectId,
            title: taskTitle,
            notes: description || `Synced from Google Calendar (${cal.summary})`,
            kind: isBookReading ? "pre_read" : "assignment",
            priority: isExam || isSubmission ? "high" : "medium",
            status: "todo",
            source: "Google Calendar",
            due_at: start,
            created_at: new Date().toISOString(),
          });
          existingTasks.add(taskTitle);
          addedTasks++;
        }
      }

      pageToken = data.nextPageToken || "";
      if (!pageToken) break;
    }
  }

  return {
    events: addedEvents,
    updatedEvents,
    tasks: addedTasks,
    calendarsSynced: calendars,
  };
}

// Clear all Google-synced calendar events if user wants a clean re-sync
export async function clearSyncedCalendarEvents(): Promise<number> {
  const user = auth.currentUser;
  if (!user) return 0;
  const snap = await getDocs(query(collection(db, "calendar_events"), where("user_id", "==", user.uid)));
  let removed = 0;
  for (const d of snap.docs) {
    const data = d.data();
    if (data["google_event_id"] || data["calendar_id"]) {
      await deleteDoc(doc(db, "calendar_events", d.id));
      removed++;
    }
  }
  return removed;
}
