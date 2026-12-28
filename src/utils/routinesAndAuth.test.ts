import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_ROUTINES,
  buildSafeRoutinePack,
  exportSafeRoutinePackJson,
  findRoutineByName,
  stripSensitiveFields,
  type SkydiveRoutine,
} from "./routines";
import { getAuthModeStatus, isSupabaseConfigured } from "../services/authService";

describe("Safe Routine Pack Export & Matching", () => {
  it("strips any API keys, tokens, secrets, or voiceprints recursively", () => {
    const dirtyRoutine = {
      ...DEFAULT_ROUTINES[0],
      apiKey: "AIzaSyFakeLeakyKey1234567890",
      auth_token: "super-secret-token",
      voiceprint: [0.1, 0.2, 0.3],
      steps: [
        {
          id: "s1",
          type: "app" as const,
          target: "Adobe Premiere Pro 2026",
          label: "Premiere Pro",
          supabaseSecret: "shh",
        },
      ],
    } as unknown as SkydiveRoutine;

    const json = exportSafeRoutinePackJson([dirtyRoutine]);
    assert.equal(json.includes("AIzaSyFakeLeakyKey"), false);
    assert.equal(json.includes("super-secret-token"), false);
    assert.equal(json.includes("voiceprint"), false);
    assert.equal(json.includes("supabaseSecret"), false);

    const parsed = JSON.parse(json) as ReturnType<typeof buildSafeRoutinePack>;
    assert.equal(parsed.format, "skydive-routine-pack");
    assert.equal(parsed.version, 1);
    assert.equal(parsed.routines.length, 1);
    assert.equal(parsed.routines[0].steps[0].label, "Premiere Pro");
  });

  it("strips values resembling Google API keys or JWTs even under benign keys", () => {
    const cleaned = stripSensitiveFields({
      note: "AIzaSyFakeGoogleKeyValue1234567890ABC",
      jwt: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
      safeLabel: "Editing Mode",
    });
    assert.equal("note" in cleaned, false);
    assert.equal("jwt" in cleaned, false);
    assert.equal(cleaned.safeLabel, "Editing Mode");
  });

  it("matches routines by natural spoken phrase", () => {
    assert.equal(findRoutineByName(DEFAULT_ROUTINES, "Editing Mode")?.id, "editing-mode");
    assert.equal(findRoutineByName(DEFAULT_ROUTINES, "start editing")?.id, "editing-mode");
    assert.equal(findRoutineByName(DEFAULT_ROUTINES, "turn on study mode")?.id, "study-mode");
    assert.equal(findRoutineByName(DEFAULT_ROUTINES, "nonexistent routine"), null);
  });
});

describe("Auth Fallback Mode", () => {
  it("enters Local Dev Mode gracefully when Supabase env vars are missing", () => {
    assert.equal(isSupabaseConfigured("", ""), false);
    assert.deepEqual(getAuthModeStatus("", ""), {
      configured: false,
      isLocalDev: true,
      badgeLabel: "Local Dev Mode",
    });
  });

  it("reports Cloud Sync when valid Supabase URL and anon key are provided", () => {
    assert.equal(isSupabaseConfigured("https://xyz.supabase.co", "anon-key"), true);
    assert.deepEqual(getAuthModeStatus("https://xyz.supabase.co", "anon-key"), {
      configured: true,
      isLocalDev: false,
      badgeLabel: "Cloud Sync",
    });
  });
});
