export type VoiceProfileRole = "owner" | "family" | "guest";
export type GreetingStyle = "concise" | "warm";

export interface VoiceProfile {
  id: string;
  name: string;
  preferredAddress: string;
  altAddress: string;
  role: VoiceProfileRole;
  allowFullControl: boolean;
  greetingStyle: GreetingStyle;
  enrolledSamples: number;
}

const PROFILES_STORAGE_KEY = "skydive_voice_profiles_v1";
const ACTIVE_PROFILE_KEY = "skydive_active_profile_id_v1";
const OWNER_LOCK_KEY = "skydive_owner_only_lock_v1";

export const DEFAULT_VOICE_PROFILES: VoiceProfile[] = [
  {
    id: "owner",
    name: "Owner",
    preferredAddress: "Friend",
    altAddress: "",
    role: "owner",
    allowFullControl: true,
    greetingStyle: "concise",
    enrolledSamples: 0,
  },
];

export function loadVoiceProfiles(): VoiceProfile[] {
  if (typeof window === "undefined") return DEFAULT_VOICE_PROFILES;
  try {
    const raw = window.localStorage.getItem(PROFILES_STORAGE_KEY);
    if (!raw) return DEFAULT_VOICE_PROFILES;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as VoiceProfile[];
    }
  } catch {
    // Fallback cleanly.
  }
  return DEFAULT_VOICE_PROFILES;
}

export function saveVoiceProfiles(profiles: VoiceProfile[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(profiles));
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadActiveProfileId(): string {
  if (typeof window === "undefined") return "owner";
  try {
    return window.localStorage.getItem(ACTIVE_PROFILE_KEY) || "owner";
  } catch {
    return "owner";
  }
}

export function saveActiveProfileId(id: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ACTIVE_PROFILE_KEY, id);
  } catch {
    // Ignore.
  }
}

export function loadOwnerOnlyLock(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(OWNER_LOCK_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

export function saveOwnerOnlyLock(locked: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OWNER_LOCK_KEY, String(locked));
  } catch {
    // Ignore.
  }
}

/**
 * Determine whether the active speaker profile is permitted to execute Full Control
 * mouse/keyboard actions under the Owner-Only Full Control Lock setting.
 */
export function canProfileUseFullControl(
  profile: VoiceProfile | null | undefined,
  ownerOnlyLock: boolean,
): boolean {
  if (!profile) return !ownerOnlyLock;
  if (!profile.allowFullControl) return false;
  if (ownerOnlyLock && profile.role !== "owner") return false;
  return true;
}

/**
 * Render greeting templates like "Right back, {name}." or "Back on desk, {alt}."
 */
export function renderGreetingTemplate(
  template: string,
  profile: VoiceProfile | null | undefined,
): string {
  const name = (profile?.preferredAddress || profile?.name || "there").trim();
  const alt = (profile?.altAddress || name).trim();
  return template.replace(/\{name\}/gi, name).replace(/\{alt\}/gi, alt);
}
