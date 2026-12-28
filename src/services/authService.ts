import { createClient, type Session, type SupabaseClient, type User } from "@supabase/supabase-js";
import type { SkydiveRoutine } from "../utils/routines";

export interface SkydiveUserProfile {
  id: string;
  email: string;
  display_name: string;
  avatar_color: string;
  language_pref: string;
  routines?: SkydiveRoutine[];
  onboarding_completed?: boolean;
}

export interface AuthStateSnapshot {
  isLocalDev: boolean;
  configured: boolean;
  loading: boolean;
  user: User | null;
  session: Session | null;
  profile: SkydiveUserProfile | null;
}

const LOCAL_PROFILE_STORAGE_KEY = "skydive_local_account_profile_v1";

export function isSupabaseConfigured(
  url?: string,
  anonKey?: string,
): boolean {
  const u = (url ?? import.meta.env?.VITE_SUPABASE_URL ?? "").trim();
  const k = (anonKey ?? import.meta.env?.VITE_SUPABASE_ANON_KEY ?? "").trim();
  return Boolean(u && k && /^https?:\/\//i.test(u));
}

export function getAuthModeStatus(
  url?: string,
  anonKey?: string,
): { configured: boolean; isLocalDev: boolean; badgeLabel: string } {
  const configured = isSupabaseConfigured(url, anonKey);
  return configured
    ? { configured: true, isLocalDev: false, badgeLabel: "Cloud Sync" }
    : { configured: false, isLocalDev: true, badgeLabel: "Local Dev Mode" };
}

export function createLocalFallbackProfile(
  overrides?: Partial<SkydiveUserProfile>,
): SkydiveUserProfile {
  return {
    id: "local",
    email: "local@skydive.mac",
    display_name: overrides?.display_name || "Friend",
    avatar_color: overrides?.avatar_color || "#38bdf8",
    language_pref: overrides?.language_pref || "en-IN",
    routines: overrides?.routines,
    onboarding_completed: overrides?.onboarding_completed ?? false,
  };
}

export function loadLocalAccountProfile(): SkydiveUserProfile {
  try {
    const raw = window.localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY);
    if (!raw) return createLocalFallbackProfile();
    const parsed = JSON.parse(raw) as Partial<SkydiveUserProfile>;
    return createLocalFallbackProfile(parsed);
  } catch {
    return createLocalFallbackProfile();
  }
}

export function saveLocalAccountProfile(profile: SkydiveUserProfile): void {
  try {
    // Strictly never store API keys, auth tokens, or voiceprints here.
    const safe: SkydiveUserProfile = {
      id: profile.id,
      email: profile.email,
      display_name: profile.display_name,
      avatar_color: profile.avatar_color,
      language_pref: profile.language_pref,
      onboarding_completed: Boolean(profile.onboarding_completed),
    };
    window.localStorage.setItem(LOCAL_PROFILE_STORAGE_KEY, JSON.stringify(safe));
  } catch {
    // Ignore storage errors.
  }
}

let cachedClient: SupabaseClient | null | undefined;

export function getSupabaseClient(): SupabaseClient | null {
  if (cachedClient !== undefined) return cachedClient;
  if (!isSupabaseConfigured()) {
    cachedClient = null;
    return null;
  }
  const url = String(import.meta.env.VITE_SUPABASE_URL).trim();
  const anonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY).trim();
  cachedClient = createClient(url, anonKey, {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: true,
      persistSession: true,
      autoRefreshToken: true,
    },
  });
  return cachedClient;
}

export async function signInWithEmail(
  email: string,
  password: string,
): Promise<{ error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { error: "Supabase is not configured — using Local Dev Mode." };
  }
  const { error } = await client.auth.signInWithPassword({ email, password });
  return { error: error ? error.message : null };
}

export async function signUpWithEmail(
  email: string,
  password: string,
  displayName?: string,
): Promise<{ error: string | null; needsConfirmation?: boolean }> {
  const client = getSupabaseClient();
  if (!client) {
    return { error: "Supabase is not configured — using Local Dev Mode." };
  }
  const { data, error } = await client.auth.signUp({
    email,
    password,
    options: {
      data: displayName ? { display_name: displayName } : undefined,
    },
  });
  if (error) return { error: error.message };
  return {
    error: null,
    needsConfirmation: Boolean(data.user && !data.session),
  };
}

export async function signInWithGoogle(): Promise<{ error: string | null }> {
  const client = getSupabaseClient();
  if (!client) {
    return { error: "Supabase is not configured — using Local Dev Mode." };
  }
  const { error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: window.location.origin,
      queryParams: {
        prompt: "select_account",
      },
    },
  });
  return { error: error ? error.message : null };
}

export async function signOutAccount(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  await client.auth.signOut();
}

export async function fetchSkydiveProfile(
  user: User,
): Promise<SkydiveUserProfile | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data, error } = await client
    .from("skydive_profiles")
    .select("id, display_name, avatar_color, language_pref, routines")
    .eq("id", user.id)
    .maybeSingle();

  if (error || !data) return null;
  return {
    id: String(data.id),
    email: user.email ?? "",
    display_name: String(
      data.display_name || user.user_metadata?.full_name || user.email?.split("@")[0] || "Friend",
    ),
    avatar_color: String(data.avatar_color || "#38bdf8"),
    language_pref: String(data.language_pref || "en-IN"),
    routines: Array.isArray(data.routines) ? (data.routines as SkydiveRoutine[]) : undefined,
    onboarding_completed: true,
  };
}

/**
 * Sync strictly non-sensitive profile metadata & routines to Supabase `skydive_profiles`.
 * Never stores Gemini API keys, OAuth tokens, or voiceprints in the cloud.
 */
export async function upsertSkydiveProfile(profile: {
  id: string;
  display_name: string;
  avatar_color: string;
  language_pref: string;
  routines?: SkydiveRoutine[];
}): Promise<{ error: string | null }> {
  const client = getSupabaseClient();
  if (!client || profile.id === "local") return { error: null };

  const payload = {
    id: profile.id,
    display_name: profile.display_name,
    avatar_color: profile.avatar_color,
    language_pref: profile.language_pref,
    ...(profile.routines ? { routines: profile.routines } : {}),
    updated_at: new Date().toISOString(),
  };

  const { error } = await client.from("skydive_profiles").upsert(payload, {
    onConflict: "id",
  });
  return { error: error ? error.message : null };
}
