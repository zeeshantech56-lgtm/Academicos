import { doc, getDoc, setDoc } from "firebase/firestore";
import { GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { auth, db } from "@/lib/firebase";

export interface GoogleCalendarListItem {
  id: string;
  summary: string;
  primary?: boolean;
  backgroundColor?: string;
  accessRole?: string;
}

export interface IntegrationConfig {
  slackBotToken?: string;
  slackConnected?: boolean;
  slackLastSyncAt?: string;
  slackChannelsTotal?: number;
  slackChannelsReadable?: number;
  slackUnjoinedChannels?: string[];

  googleConnected?: boolean;
  googleEmail?: string;
  googleAccessToken?: string | undefined;
  googleTokenExpiresAt?: number;
  googleLastSyncAt?: string;
  googleCalendars?: GoogleCalendarListItem[];
  googleSelectedCalendarIds?: string[];

  aiEnabled?: boolean;
}

const STORAGE_KEY = "academic_os_integrations";

export const DEFAULT_INTEGRATION_CONFIG: IntegrationConfig = {
  slackBotToken: "",
  slackConnected: false,
  googleConnected: false,
  googleEmail: "",
  googleAccessToken: "",
  googleTokenExpiresAt: 0,
  googleCalendars: [],
  googleSelectedCalendarIds: [],
  aiEnabled: true,
};

export function getLocalIntegrationConfig(uid: string): IntegrationConfig {
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY}_${uid}`);
    if (raw) {
      return { ...DEFAULT_INTEGRATION_CONFIG, ...JSON.parse(raw) };
    }
  } catch (e) {
    console.error("Failed to read local integration config:", e);
  }
  return { ...DEFAULT_INTEGRATION_CONFIG };
}

export function setLocalIntegrationConfig(uid: string, config: IntegrationConfig) {
  try {
    localStorage.setItem(`${STORAGE_KEY}_${uid}`, JSON.stringify(config));
  } catch (e) {
    console.error("Failed to write local integration config:", e);
  }
}

export async function loadIntegrationConfig(uid: string): Promise<IntegrationConfig> {
  const cached = getLocalIntegrationConfig(uid);
  try {
    const snap = await getDoc(doc(db, "integrations", uid));
    if (snap.exists()) {
      const remote = snap.data() as IntegrationConfig;
      // Keep fresher local token if remote is older or empty
      const merged: IntegrationConfig = {
        ...cached,
        ...remote,
        googleAccessToken:
          (cached.googleTokenExpiresAt || 0) >= (remote.googleTokenExpiresAt || 0)
            ? cached.googleAccessToken || remote.googleAccessToken
            : remote.googleAccessToken || cached.googleAccessToken,
        googleTokenExpiresAt: Math.max(cached.googleTokenExpiresAt || 0, remote.googleTokenExpiresAt || 0),
      };
      setLocalIntegrationConfig(uid, merged);
      return merged;
    }
  } catch (e) {
    console.warn("Firestore integrations read fallback to local cache:", e);
  }
  return cached;
}

export async function saveIntegrationConfig(
  uid: string,
  current: IntegrationConfig,
  updates: Partial<IntegrationConfig>
): Promise<IntegrationConfig> {
  const next = { ...current, ...updates };
  setLocalIntegrationConfig(uid, next);
  try {
    await setDoc(doc(db, "integrations", uid), next, { merge: true });
  } catch (e) {
    console.warn("Firestore integrations write fallback to local cache:", e);
  }
  return next;
}

export function isGoogleTokenValid(config: IntegrationConfig): boolean {
  if (!config.googleAccessToken) return false;
  if (!config.googleTokenExpiresAt) return true; // legacy token without timestamp, let API verify
  // Consider expired 2 minutes before actual expiry
  return Date.now() < config.googleTokenExpiresAt - 2 * 60 * 1000;
}

export async function requestFreshGoogleCalendarToken(loginHint?: string): Promise<{
  accessToken: string;
  email: string;
  expiresAt: number;
}> {
  const provider = new GoogleAuthProvider();
  provider.addScope("https://www.googleapis.com/auth/calendar.events.readonly");
  provider.addScope("https://www.googleapis.com/auth/calendar.readonly");
  if (loginHint) {
    provider.setCustomParameters({ login_hint: loginHint, prompt: "select_account" });
  } else {
    provider.setCustomParameters({ prompt: "select_account" });
  }

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken || "";
  if (!accessToken) {
    throw new Error("Google did not return a Calendar access token. Please allow calendar permissions when prompted.");
  }
  const email = result.user.email || loginHint || "";
  // Google OAuth access tokens typically expire in 3600s; track 55 mins safely
  const expiresAt = Date.now() + 55 * 60 * 1000;
  return { accessToken, email, expiresAt };
}
