export interface RoutineStep {
  id: string;
  type: "app" | "url";
  target: string;
  label: string;
  browser?: string;
}

export interface SkydiveRoutine {
  id: string;
  name: string;
  description: string;
  icon: "film" | "book" | "sparkles" | "code" | "music" | "compass";
  accentColor: string;
  steps: RoutineStep[];
  builtIn?: boolean;
}

export interface SafeRoutinePack {
  format: "skydive-routine-pack";
  version: 1;
  exportedAt: string;
  routines: SkydiveRoutine[];
}

export const ROUTINES_STORAGE_KEY = "skydive_routines_v1";

export const DEFAULT_ROUTINES: SkydiveRoutine[] = [
  {
    id: "editing-mode",
    name: "Editing Mode",
    description: "Launch Premiere Pro and After Effects for video production.",
    icon: "film",
    accentColor: "#38bdf8",
    builtIn: true,
    steps: [
      { id: "edit_1", type: "app", target: "Adobe Premiere Pro 2026", label: "Adobe Premiere Pro" },
      { id: "edit_2", type: "app", target: "Adobe After Effects 2026", label: "After Effects" },
    ],
  },
  {
    id: "study-mode",
    name: "Study Mode",
    description: "Open Google Chrome and Notes side-by-side for focused research.",
    icon: "book",
    accentColor: "#34d399",
    builtIn: true,
    steps: [
      { id: "study_1", type: "app", target: "Google Chrome", label: "Google Chrome" },
      { id: "study_2", type: "app", target: "Notes", label: "Notes" },
    ],
  },
];

function normalizeRoutineName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function findRoutineByName(
  routines: SkydiveRoutine[],
  spokenName: string,
): SkydiveRoutine | null {
  const q = normalizeRoutineName(spokenName);
  if (!q) return null;

  const exact = routines.find((r) => normalizeRoutineName(r.name) === q);
  if (exact) return exact;

  const stripped = q.replace(/\b(mode|routine|start|run|launch|open|turn on|activate)\b/g, "").trim();
  for (const r of routines) {
    const rn = normalizeRoutineName(r.name);
    if (rn.includes(q) || q.includes(rn)) return r;
    if (stripped && (rn.includes(stripped) || stripped.includes(rn.replace(/\bmode\b/g, "").trim()))) {
      return r;
    }
  }
  return null;
}

export function loadRoutines(): SkydiveRoutine[] {
  try {
    const raw = window.localStorage.getItem(ROUTINES_STORAGE_KEY);
    if (!raw) return DEFAULT_ROUTINES;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_ROUTINES;
    return parsed.filter(
      (item): item is SkydiveRoutine =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as SkydiveRoutine).id === "string" &&
        typeof (item as SkydiveRoutine).name === "string" &&
        Array.isArray((item as SkydiveRoutine).steps),
    );
  } catch {
    return DEFAULT_ROUTINES;
  }
}

export function saveRoutines(routines: SkydiveRoutine[]): void {
  try {
    window.localStorage.setItem(ROUTINES_STORAGE_KEY, JSON.stringify(routines));
  } catch {
    // Ignore storage quota errors.
  }
}

const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|secret|token|password|credential|authorization|cookie|voiceprint|session[_-]?key|supabase)/i;

/**
 * Recursively strip any sensitive fields (API keys, auth tokens, secrets, voiceprints)
 * so exported Routine Packs are strictly safe to share with friends.
 */
export function stripSensitiveFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveFields(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) continue;
      if (typeof v === "string" && /\b(AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{15,}\.)/.test(v)) {
        continue;
      }
      out[k] = stripSensitiveFields(v);
    }
    return out as T;
  }
  return value;
}

export function buildSafeRoutinePack(
  routines: SkydiveRoutine[],
  nowIso = new Date().toISOString(),
): SafeRoutinePack {
  const sanitizedRoutines: SkydiveRoutine[] = routines.map((r) => {
    const clean = stripSensitiveFields({
      id: r.id,
      name: r.name,
      description: r.description,
      icon: r.icon,
      accentColor: r.accentColor,
      builtIn: r.builtIn,
      steps: r.steps.map((s) =>
        stripSensitiveFields({
          id: s.id,
          type: (s.type === "url" ? "url" : "app") as "app" | "url",
          target: s.target,
          label: s.label,
          ...(s.browser ? { browser: s.browser } : {}),
        }),
      ),
    });
    return clean;
  });

  return {
    format: "skydive-routine-pack",
    version: 1,
    exportedAt: nowIso,
    routines: sanitizedRoutines,
  };
}

export function exportSafeRoutinePackJson(routines: SkydiveRoutine[]): string {
  return JSON.stringify(buildSafeRoutinePack(routines), null, 2);
}

export function downloadSafeRoutinePack(routines: SkydiveRoutine[]): void {
  const json = exportSafeRoutinePackJson(routines);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "skydive-routines.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
