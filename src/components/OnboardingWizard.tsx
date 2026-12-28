import { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  Mic,
  Monitor,
  RefreshCw,
  ShieldCheck,
  User,
  X,
} from "lucide-react";
import type { MacPermissionHealth, VaultKeyStatus } from "../services/actionBridge";
import type { LanguagePreference } from "../utils/language";

const ACCENT_OPTIONS = [
  { label: "Cyan", value: "#38bdf8" },
  { label: "Indigo", value: "#818cf8" },
  { label: "Emerald", value: "#34d399" },
  { label: "Violet", value: "#a78bfa" },
  { label: "Amber", value: "#fbbf24" },
];

interface OnboardingWizardProps {
  open: boolean;
  initialDisplayName: string;
  initialAccentColor: string;
  initialLanguage: LanguagePreference;
  keyStatus: VaultKeyStatus | null;
  serverEnvConfigured: boolean;
  permissions: MacPermissionHealth | null;
  macBridgeConnected: boolean;
  onClose: () => void;
  onSaveProfile: (profile: {
    displayName: string;
    accentColor: string;
    languagePref: LanguagePreference;
  }) => Promise<void> | void;
  onSaveKeyToKeychain: (apiKey: string) => Promise<VaultKeyStatus>;
  onRefreshPermissions: () => Promise<void>;
  onOpenPermissionSettings: (pane: "accessibility" | "microphone" | "screen_recording") => void;
}

export function OnboardingWizard({
  open,
  initialDisplayName,
  initialAccentColor,
  initialLanguage,
  keyStatus,
  serverEnvConfigured,
  permissions,
  macBridgeConnected,
  onClose,
  onSaveProfile,
  onSaveKeyToKeychain,
  onRefreshPermissions,
  onOpenPermissionSettings,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [displayName, setDisplayName] = useState(initialDisplayName || "Friend");
  const [accentColor, setAccentColor] = useState(initialAccentColor || "#38bdf8");
  const [languagePref, setLanguagePref] = useState<LanguagePreference>(initialLanguage || "en-IN");

  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [keyTesting, setKeyTesting] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keySavedBadge, setKeySavedBadge] = useState(Boolean(keyStatus?.configured));
  const [checkingPerms, setCheckingPerms] = useState(false);

  if (!open) return null;

  const handleStep1Next = async () => {
    await onSaveProfile({
      displayName: displayName.trim() || "Friend",
      accentColor,
      languagePref,
    });
    setStep(2);
  };

  const handleTestAndSaveKey = async () => {
    setKeyError(null);
    const trimmed = apiKeyDraft.trim();
    if (trimmed.length < 10) {
      setKeyError("Please paste your Gemini API key from Google AI Studio.");
      return;
    }

    setKeyTesting(true);
    try {
      const resp = await fetch("/api/test-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: trimmed }),
      });
      const json = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !json.ok) {
        setKeyError(json.error || "API key validation failed.");
        return;
      }
      await onSaveKeyToKeychain(trimmed);
      setApiKeyDraft("");
      setKeySavedBadge(true);
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : "Could not validate or save key.");
    } finally {
      setKeyTesting(false);
    }
  };

  const handleRecheck = async () => {
    setCheckingPerms(true);
    try {
      await onRefreshPermissions();
    } finally {
      setCheckingPerms(false);
    }
  };

  const permRows: Array<{
    key: "microphone" | "accessibility" | "screen_recording";
    title: string;
    desc: string;
    icon: typeof Mic;
    ok: boolean;
  }> = [
    {
      key: "microphone",
      title: "Microphone",
      desc: "Voice commands & native wake word.",
      icon: Mic,
      ok: Boolean(permissions?.microphone),
    },
    {
      key: "accessibility",
      title: "Accessibility",
      desc: "Exact Dock, Menu Bar, & AX clicking.",
      icon: ShieldCheck,
      ok: Boolean(permissions?.accessibility),
    },
    {
      key: "screen_recording",
      title: "Screen Recording",
      desc: "Live screen vision & Vision OCR snapping.",
      icon: Monitor,
      ok: Boolean(permissions?.screen_recording),
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-[#04060c]/82 backdrop-blur-xl"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Skydive Setup Wizard"
        data-testid="onboarding-wizard"
        className="liquid-glass skydive-float-in relative z-10 w-full max-w-[500px] rounded-[28px] p-7 text-slate-100"
      >
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  n === step
                    ? "w-7 bg-cyan-300 shadow-[0_0_10px_rgba(56,189,248,0.65)]"
                    : n < step
                      ? "w-4 bg-emerald-400/75"
                      : "w-4 bg-white/[0.12]"
                }`}
              />
            ))}
            <span className="ml-2 text-[11px] font-medium text-slate-400">
              Step {step} of 3
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close setup wizard"
            className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-white/[0.08] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {step === 1 && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-cyan-400/15 text-cyan-200">
                <User className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-white">
                  Your Profile
                </h2>
                <p className="text-xs text-slate-400">
                  Personalizes your notch orb greeting &amp; voice language.
                </p>
              </div>
            </div>

            <div className="space-y-3.5">
              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-slate-300">
                  Display Name
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your name"
                  className="h-10 w-full rounded-xl border border-white/[0.11] bg-white/[0.04] px-3.5 text-sm text-white focus:border-cyan-400/55 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Notch orb will say: “Listening, {displayName.trim() || "Friend"}…”
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-slate-300">
                  Accent Glow
                </label>
                <div className="flex items-center gap-2.5">
                  {ACCENT_OPTIONS.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => setAccentColor(c.value)}
                      title={c.label}
                      className={`h-8 w-8 rounded-full transition-transform cursor-pointer ${
                        accentColor === c.value
                          ? "scale-110 ring-2 ring-white ring-offset-2 ring-offset-[#0d121d]"
                          : "opacity-75 hover:opacity-100"
                      }`}
                      style={{ backgroundColor: c.value }}
                    />
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-slate-300">
                  Default Language
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { value: "en-IN", label: "en-IN" },
                      { value: "en-US", label: "en-US" },
                      { value: "auto", label: "Auto" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setLanguagePref(opt.value)}
                      className={`h-9 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                        languagePref === opt.value
                          ? "border-cyan-400/45 bg-cyan-500/18 text-cyan-100"
                          : "border-white/[0.09] bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={handleStep1Next}
                className="h-10 rounded-full bg-gradient-to-b from-sky-300 to-cyan-400 px-6 text-[13px] font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.28)] hover:brightness-105 cursor-pointer"
              >
                Continue
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-400/15 text-emerald-200">
                <KeyRound className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-white">
                  Gemini API Key
                </h2>
                <p className="text-xs text-slate-400">
                  Private to your Mac — never uploaded to the cloud.
                </p>
              </div>
            </div>

            {(keySavedBadge || keyStatus?.configured) && (
              <div className="flex items-center gap-2 rounded-2xl border border-emerald-400/30 bg-emerald-500/12 px-4 py-2.5 text-xs font-medium text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  Stored in macOS Keychain
                  {keyStatus?.masked ? ` (${keyStatus.masked})` : ""}
                </span>
              </div>
            )}

            <div className="space-y-2.5">
              <label className="block text-[11px] font-medium text-slate-300">
                Paste your Gemini API Key
              </label>
              <input
                type="password"
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
                placeholder="AIza…"
                autoComplete="off"
                className="h-10 w-full rounded-xl border border-white/[0.11] bg-white/[0.04] px-3.5 font-mono text-xs text-white placeholder:text-slate-500 focus:border-cyan-400/55 focus:outline-none"
              />
              {!macBridgeConnected && (
                <p className="text-[11px] text-amber-300/90">
                  Start Mac Bridge to save keys directly into macOS Keychain.
                </p>
              )}
              {keyError && (
                <p className="rounded-xl border border-rose-400/30 bg-rose-500/12 px-3 py-2 text-[11px] text-rose-200">
                  {keyError}
                </p>
              )}
            </div>

            <button
              type="button"
              disabled={keyTesting || !macBridgeConnected || !apiKeyDraft.trim()}
              onClick={handleTestAndSaveKey}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-full bg-emerald-400/90 text-[13px] font-semibold text-slate-950 transition-colors hover:bg-emerald-300 disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed"
            >
              {keyTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Test &amp; Save to Keychain</span>
            </button>

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="h-9 rounded-full px-4 text-xs font-medium text-slate-400 hover:bg-white/[0.06] hover:text-white cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                onClick={() => setStep(3)}
                className="h-9 rounded-full bg-white/[0.1] px-5 text-xs font-medium text-white hover:bg-white/[0.16] cursor-pointer"
              >
                {serverEnvConfigured && !keySavedBadge ? "Skip (use .env)" : "Continue"}
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-400/15 text-indigo-200">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-white">
                    macOS Permissions
                  </h2>
                  <p className="text-xs text-slate-400">
                    Live health check for native control &amp; vision.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={!macBridgeConnected || checkingPerms}
                onClick={handleRecheck}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.05] px-3 text-[11px] font-medium text-slate-200 hover:bg-white/[0.1] disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${checkingPerms ? "animate-spin" : ""}`} />
                Re-check
              </button>
            </div>

            <div className="space-y-2.5">
              {permRows.map((row) => {
                const Icon = row.icon;
                return (
                  <div
                    key={row.key}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                          row.ok
                            ? "bg-emerald-500/18 text-emerald-300"
                            : "bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-white">{row.title}</span>
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              row.ok ? "bg-emerald-400" : "bg-amber-400"
                            }`}
                          />
                        </div>
                        <p className="truncate text-[11px] text-slate-400">{row.desc}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!macBridgeConnected}
                      onClick={() => onOpenPermissionSettings(row.key)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.05] px-2.5 text-[11px] font-medium text-slate-200 hover:bg-white/[0.11] disabled:opacity-40 cursor-pointer"
                    >
                      <span>Open</span>
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="h-9 rounded-full px-4 text-xs font-medium text-slate-400 hover:bg-white/[0.06] hover:text-white cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                onClick={onClose}
                className="h-10 rounded-full bg-gradient-to-b from-sky-300 to-cyan-400 px-6 text-[13px] font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.28)] hover:brightness-105 cursor-pointer"
              >
                Launch Skydive
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
