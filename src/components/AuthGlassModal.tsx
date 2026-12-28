import { useState, type FormEvent } from "react";
import { Loader2, Lock, Mail, Sparkles, X } from "lucide-react";
import {
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from "../services/authService";

interface AuthGlassModalProps {
  open: boolean;
  isLocalDev: boolean;
  onClose: () => void;
  onContinueLocal: () => void;
}

export function AuthGlassModal({
  open,
  isLocalDev,
  onClose,
  onContinueLocal,
}: AuthGlassModalProps) {
  const [tab, setTab] = useState<"signin" | "signup">("signin");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (!email.trim() || !password.trim()) {
      setError("Enter both your email address and password.");
      return;
    }

    setLoading(true);
    try {
      if (tab === "signin") {
        const res = await signInWithEmail(email.trim(), password);
        if (res.error) setError(res.error);
        else onClose();
      } else {
        const res = await signUpWithEmail(email.trim(), password, displayName.trim());
        if (res.error) setError(res.error);
        else if (res.needsConfirmation) {
          setInfo("Check your inbox to confirm your email, then sign in.");
        } else {
          onClose();
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const res = await signInWithGoogle();
      if (res.error) setError(res.error);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Deep obsidian ambient mesh backdrop */}
      <div
        className="absolute inset-0 bg-[#04060c]/82 backdrop-blur-xl"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_25%_20%,rgba(34,211,238,0.16),transparent_42%),radial-gradient(circle_at_75%_80%,rgba(99,102,241,0.16),transparent_45%)]"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Skydive Account"
        data-testid="auth-glass-modal"
        className="liquid-glass skydive-float-in relative z-10 w-full max-w-[420px] rounded-[28px] p-7 text-slate-100"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close sign in dialog"
          className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-white/[0.08] hover:text-white cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Animated Skydive crest */}
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="relative mb-3 flex h-14 w-14 items-center justify-center">
            <div className="hero-orb-bloom !inset-[-8px] !opacity-55" aria-hidden="true" />
            <img
              src="/skydive-logo.png"
              alt="Skydive"
              className="relative z-10 h-14 w-14 rounded-full object-cover shadow-[0_10px_30px_rgba(0,0,0,0.65)]"
            />
          </div>
          <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-white">
            Welcome to Skydive
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Sync your profile &amp; routines. Your Gemini key stays private in macOS Keychain.
          </p>
          {isLocalDev && (
            <span
              data-testid="local-dev-badge"
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-500/12 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-200"
            >
              <Sparkles className="h-3 w-3" />
              Local Dev Mode
            </span>
          )}
        </div>

        {isLocalDev ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 text-xs leading-relaxed text-slate-300">
              <p className="font-medium text-white">Supabase Cloud Sync isn’t configured yet.</p>
              <p className="mt-1.5 text-slate-400">
                Add <code className="font-mono text-[11px] text-cyan-200">VITE_SUPABASE_URL</code> and{" "}
                <code className="font-mono text-[11px] text-cyan-200">VITE_SUPABASE_ANON_KEY</code> to{" "}
                <code className="font-mono text-[11px] text-slate-200">.env</code> to enable Email &amp; Google Sign-In.
              </p>
            </div>
            <button
              type="button"
              onClick={onContinueLocal}
              className="flex h-11 w-full items-center justify-center rounded-full bg-gradient-to-b from-sky-300 to-cyan-400 text-[13px] font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.28)] transition-all hover:brightness-105 cursor-pointer"
            >
              Continue in Local Dev Mode
            </button>
          </div>
        ) : (
          <>
            {/* Segmented Sign In / Create Account tabs */}
            <div
              role="tablist"
              className="mb-5 grid grid-cols-2 gap-1 rounded-full bg-white/[0.045] p-1 ring-1 ring-inset ring-white/[0.08]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "signin"}
                onClick={() => {
                  setTab("signin");
                  setError(null);
                  setInfo(null);
                }}
                className={`h-8 rounded-full text-xs font-medium transition-all cursor-pointer ${
                  tab === "signin"
                    ? "bg-white/[0.14] text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "signup"}
                onClick={() => {
                  setTab("signup");
                  setError(null);
                  setInfo(null);
                }}
                className={`h-8 rounded-full text-xs font-medium transition-all cursor-pointer ${
                  tab === "signup"
                    ? "bg-white/[0.14] text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Create Account
              </button>
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={handleGoogle}
              className="mb-4 flex h-10 w-full items-center justify-center gap-2.5 rounded-full border border-white/[0.14] bg-white/[0.06] text-[13px] font-medium text-white transition-colors hover:bg-white/[0.11] disabled:opacity-50 cursor-pointer"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                />
              </svg>
              Continue with Google
            </button>

            <div className="mb-4 flex items-center gap-3 text-[10px] uppercase tracking-widest text-slate-500">
              <div className="h-px flex-1 bg-white/[0.08]" />
              <span>or</span>
              <div className="h-px flex-1 bg-white/[0.08]" />
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              {tab === "signup" && (
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Display name"
                  className="h-10 w-full rounded-xl border border-white/[0.1] bg-white/[0.04] px-3.5 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
                />
              )}

              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email address"
                  autoComplete="email"
                  className="h-10 w-full rounded-xl border border-white/[0.1] bg-white/[0.04] pl-9 pr-3.5 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
                />
              </div>

              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  autoComplete={tab === "signin" ? "current-password" : "new-password"}
                  className="h-10 w-full rounded-xl border border-white/[0.1] bg-white/[0.04] pl-9 pr-3.5 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
                />
              </div>

              {error && (
                <p className="rounded-xl border border-rose-400/30 bg-rose-500/12 px-3 py-2 text-[11px] text-rose-200">
                  {error}
                </p>
              )}
              {info && (
                <p className="rounded-xl border border-emerald-400/30 bg-emerald-500/12 px-3 py-2 text-[11px] text-emerald-200">
                  {info}
                </p>
              )}

              <button
                type="submit"
                disabled={loading}
                className="flex h-10 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-b from-sky-300 to-cyan-400 text-[13px] font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.28)] transition-all hover:brightness-105 disabled:opacity-60 cursor-pointer"
              >
                {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{tab === "signin" ? "Sign In" : "Create Account"}</span>
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
