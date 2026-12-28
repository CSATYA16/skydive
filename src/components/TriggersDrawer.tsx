import { useState } from "react";
import {
  AudioWaveform as SoundIcon,
  Hand,
  MessageSquare,
  Play,
  Plus,
  RotateCcw,
  Shield,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import type { SoundMonitorInfo, SoundTriggerStatus } from "../services/soundTriggerService";
import type { TriggerSettings } from "../services/triggerEngine";
import {
  DEFAULT_TRIGGERS,
  GESTURE_OPTIONS,
  SOUND_OPTIONS,
  formatActionSummary,
  type SkydiveControlAction,
  type TriggerAction,
  type TriggerBinding,
  type TriggerType,
} from "../utils/triggers";
import type { GreetingStyle, VoiceProfile, VoiceProfileRole } from "../utils/voiceProfiles";

type DrawerTab = "triggers" | "profiles";

interface TriggersDrawerProps {
  open: boolean;
  bindings: TriggerBinding[];
  settings: TriggerSettings;
  soundTriggersEnabled: boolean;
  soundStatus: SoundTriggerStatus;
  soundError: string | null;
  soundMonitor: SoundMonitorInfo;
  voiceProfiles: VoiceProfile[];
  activeProfileId: string;
  ownerOnlyLock: boolean;
  onUpdateVoiceProfiles: (next: VoiceProfile[]) => void;
  onSelectActiveProfile: (id: string) => void;
  onToggleOwnerOnlyLock: () => void;
  onClose: () => void;
  onUpdateBindings: (next: TriggerBinding[]) => void;
  onUpdateSettings: (next: TriggerSettings) => void;
  onTestBinding: (binding: TriggerBinding) => void;
  onCalibrate: () => void;
}

type DraftActionType = "open_app" | "open_url" | "press_hotkey" | "send_prompt" | "skydive_control";

function getTypeIcon(type: TriggerType) {
  if (type === "gesture") return Hand;
  if (type === "sound") return SoundIcon;
  return MessageSquare;
}

export function TriggersDrawer({
  open,
  bindings,
  settings,
  soundTriggersEnabled,
  soundStatus,
  soundError,
  soundMonitor,
  voiceProfiles,
  activeProfileId,
  ownerOnlyLock,
  onUpdateVoiceProfiles,
  onSelectActiveProfile,
  onToggleOwnerOnlyLock,
  onClose,
  onUpdateBindings,
  onUpdateSettings,
  onTestBinding,
  onCalibrate,
}: TriggersDrawerProps) {
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("triggers");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingMacroSteps, setEditingMacroSteps] = useState<
    Exclude<TriggerAction, { type: "macro" }>[] | null
  >(null);
  const [showForm, setShowForm] = useState(false);

  const [newProfileName, setNewProfileName] = useState("");
  const [newProfileAddr, setNewProfileAddr] = useState("");
  const [newProfileRole, setNewProfileRole] = useState<VoiceProfileRole>("family");
  const [newProfileStyle, setNewProfileStyle] = useState<GreetingStyle>("concise");

  const [label, setLabel] = useState("");
  const [type, setType] = useState<TriggerType>("gesture");
  const [pattern, setPattern] = useState("swipe_up");
  const [actionType, setActionType] = useState<DraftActionType>("open_app");
  const [actionValue, setActionValue] = useState("Google Chrome");
  const [controlAction, setControlAction] = useState<SkydiveControlAction>("toggle_mic");

  if (!open) return null;

  const openNewForm = () => {
    setEditingId(null);
    setEditingMacroSteps(null);
    setLabel("");
    setType("gesture");
    setPattern("swipe_up");
    setActionType("open_app");
    setActionValue("Google Chrome");
    setControlAction("toggle_mic");
    setShowForm(true);
  };

  const openEditForm = (b: TriggerBinding) => {
    setEditingId(b.id);
    setEditingMacroSteps(b.action.type === "macro" ? b.action.steps : null);
    setLabel(b.label);
    setType(b.type);
    setPattern(b.pattern);
    if (b.action.type === "open_app") {
      setActionType("open_app");
      setActionValue(b.action.app_name);
    } else if (b.action.type === "open_url") {
      setActionType("open_url");
      setActionValue(b.action.url);
    } else if (b.action.type === "press_hotkey") {
      setActionType("press_hotkey");
      setActionValue(b.action.keys.join("+"));
    } else if (b.action.type === "send_prompt") {
      setActionType("send_prompt");
      setActionValue(b.action.text);
    } else if (b.action.type === "skydive_control") {
      setActionType("skydive_control");
      setControlAction(b.action.control);
    } else {
      // Editing macro preserves its steps via save fallback if unchanged.
      setActionType("open_app");
      setActionValue("Visual Studio Code");
    }
    setShowForm(true);
  };

  const handleSave = () => {
    const cleanPattern = pattern.trim();
    if (!cleanPattern) return;

    let action: TriggerAction;
    if (editingMacroSteps && actionType === "open_app" && actionValue === "Visual Studio Code") {
      action = { type: "macro", steps: editingMacroSteps };
    } else if (actionType === "open_app") {
      action = { type: "open_app", app_name: actionValue.trim() || "Google Chrome" };
    } else if (actionType === "open_url") {
      action = { type: "open_url", url: actionValue.trim() || "https://google.com" };
    } else if (actionType === "press_hotkey") {
      const keys = actionValue
        .split(/[+,]/)
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
      action = { type: "press_hotkey", keys: keys.length > 0 ? keys : ["command", "space"] };
    } else if (actionType === "send_prompt") {
      action = { type: "send_prompt", text: actionValue.trim() || "Summarize my screen." };
    } else {
      action = { type: "skydive_control", control: controlAction };
    }

    const finalLabel = label.trim() || `${cleanPattern} → ${formatActionSummary(action)}`;

    if (editingId) {
      onUpdateBindings(
        bindings.map((b) =>
          b.id === editingId ? { ...b, label: finalLabel, type, pattern: cleanPattern, action } : b,
        ),
      );
    } else {
      onUpdateBindings([
        ...bindings,
        {
          id: `trg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          label: finalLabel,
          type,
          pattern: cleanPattern,
          enabled: true,
          action,
        },
      ]);
    }
    setShowForm(false);
    setEditingId(null);
    setEditingMacroSteps(null);
  };

  const handleToggle = (id: string) => {
    onUpdateBindings(bindings.map((b) => (b.id === id ? { ...b, enabled: !b.enabled } : b)));
  };

  const handleDelete = (id: string) => {
    onUpdateBindings(bindings.filter((b) => b.id !== id));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        aria-label="Custom Triggers & Macros"
        className="flex h-full w-full max-w-[420px] flex-col border-l border-white/[0.1] bg-[#0D1017]/95 shadow-2xl backdrop-blur-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-white">Skydive Controls</h2>
            <p className="text-[11px] text-slate-400">
              Triggers &amp; Speaker Profiles (no camera)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Triggers drawer"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-white/[0.08] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Drawer Tabs */}
        <div className="flex items-center gap-1 border-b border-white/[0.08] bg-white/[0.02] px-4 py-2">
          {(
            [
              { id: "triggers", label: "Triggers" },
              { id: "profiles", label: "Profiles" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setDrawerTab(item.id)}
              className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                drawerTab === item.id
                  ? "bg-sky-500/20 text-sky-200 border border-sky-400/30"
                  : "text-slate-400 hover:bg-white/[0.05] hover:text-slate-200 border border-transparent"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {drawerTab === "profiles" && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-xl border border-amber-400/25 bg-amber-500/8 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-amber-300" />
                <div>
                  <p className="font-semibold text-amber-100">Owner-Only Full Control Lock</p>
                  <p className="text-[10px] text-amber-200/70">Non-owner profiles stay in safe Guide Mode</p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={ownerOnlyLock}
                onClick={onToggleOwnerOnlyLock}
                className={`h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors cursor-pointer ${
                  ownerOnlyLock ? "bg-amber-400" : "bg-white/[0.14]"
                }`}
              >
                <span
                  className={`block h-4 w-4 rounded-full bg-white transition-transform ${
                    ownerOnlyLock ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            <div className="space-y-2">
              {voiceProfiles.map((p) => {
                const isActive = p.id === activeProfileId;
                return (
                  <div
                    key={p.id}
                    className={`rounded-xl border p-3 ${
                      isActive
                        ? "border-cyan-400/45 bg-cyan-500/10"
                        : "border-white/[0.08] bg-white/[0.03]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <UserCheck className={`h-4 w-4 shrink-0 ${isActive ? "text-cyan-300" : "text-slate-400"}`} />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-100">
                            {p.name} <span className="font-mono text-[10px] text-slate-400">({p.role})</span>
                          </p>
                          <p className="text-[10px] text-slate-400">
                            Address: {p.preferredAddress}{p.altAddress ? ` / ${p.altAddress}` : ""} ·{" "}
                            {p.allowFullControl ? "Full Control allowed" : "Guide Only"} ·{" "}
                            {p.enrolledSamples} voice samples
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onSelectActiveProfile(p.id)}
                          className={`rounded-md px-2 py-1 text-[10px] font-medium cursor-pointer ${
                            isActive
                              ? "bg-cyan-500 text-slate-950"
                              : "border border-white/[0.1] bg-white/[0.04] text-slate-200 hover:bg-white/[0.1]"
                          }`}
                        >
                          {isActive ? "Active" : "Switch"}
                        </button>
                        {p.role !== "owner" && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateVoiceProfiles(voiceProfiles.filter((item) => item.id !== p.id))
                            }
                            aria-label={`Delete ${p.name}`}
                            className="rounded-md border border-white/[0.08] p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#121722] p-3 space-y-2">
              <p className="text-[11px] font-semibold text-slate-200">Add Speaker Profile</p>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder="Name (e.g. Mom)"
                  className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-slate-100 placeholder:text-slate-500 focus:outline-none"
                />
                <input
                  type="text"
                  value={newProfileAddr}
                  onChange={(e) => setNewProfileAddr(e.target.value)}
                  placeholder="Preferred address"
                  className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-slate-100 placeholder:text-slate-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={newProfileRole}
                  onChange={(e) => setNewProfileRole(e.target.value as VoiceProfileRole)}
                  className="rounded-lg border border-white/[0.1] bg-[#181E2B] px-2 py-1.5 text-slate-100 focus:outline-none"
                >
                  <option value="family">Family (Guide Only)</option>
                  <option value="guest">Guest (Guide Only)</option>
                  <option value="owner">Owner (Full Control)</option>
                </select>
                <select
                  value={newProfileStyle}
                  onChange={(e) => setNewProfileStyle(e.target.value as GreetingStyle)}
                  className="rounded-lg border border-white/[0.1] bg-[#181E2B] px-2 py-1.5 text-slate-100 focus:outline-none"
                >
                  <option value="concise">Concise greetings</option>
                  <option value="warm">Warm greetings</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => {
                  const name = newProfileName.trim();
                  if (!name) return;
                  const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${Date.now()}`;
                  onUpdateVoiceProfiles([
                    ...voiceProfiles,
                    {
                      id,
                      name,
                      preferredAddress: newProfileAddr.trim() || name,
                      altAddress: "",
                      role: newProfileRole,
                      allowFullControl: newProfileRole === "owner",
                      greetingStyle: newProfileStyle,
                      enrolledSamples: 0,
                    },
                  ]);
                  setNewProfileName("");
                  setNewProfileAddr("");
                }}
                className="w-full rounded-lg bg-cyan-500/20 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/30 cursor-pointer"
              >
                + Add Profile
              </button>
            </div>
          </div>
        )}

        {drawerTab === "triggers" && (
        <>

        {/* Sound Engine Settings */}
        <div className="border-b border-white/[0.08] bg-white/[0.02] px-4 py-3 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-200">On-Device Sound Classifier</span>
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                soundStatus === "ready"
                  ? "bg-emerald-500/15 text-emerald-300"
                  : soundStatus === "loading"
                    ? "bg-sky-500/15 text-sky-300"
                    : soundStatus === "error"
                      ? "bg-rose-500/15 text-rose-300"
                      : "bg-white/[0.06] text-slate-400"
              }`}
            >
              {soundStatus}
            </span>
          </div>
          {soundError && <p className="text-[11px] text-rose-300">{soundError}</p>}

          <div className="grid grid-cols-2 gap-3 text-[11px] text-slate-400">
            <label className="space-y-1">
              <div className="flex justify-between">
                <span>Confidence</span>
                <span className="font-mono text-slate-200">
                  {Math.round(settings.soundThreshold * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0.1"
                max="0.9"
                step="0.02"
                value={settings.soundThreshold}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, soundThreshold: Number(e.target.value) })
                }
                className="w-full accent-sky-400"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between">
                <span>Cooldown</span>
                <span className="font-mono text-slate-200">{settings.cooldownMs}ms</span>
              </div>
              <input
                type="range"
                min="500"
                max="4000"
                step="250"
                value={settings.cooldownMs}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, cooldownMs: Number(e.target.value) })
                }
                className="w-full accent-sky-400"
              />
            </label>
          </div>

          {/* Live Sound Monitor (when Sounds are ON) */}
          {soundTriggersEnabled && (
            <div
              data-testid="sound-monitor"
              className="rounded-lg border border-white/[0.08] bg-black/30 p-2.5 space-y-2"
            >
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>Live Mic Level (Raw · NS Off)</span>
                <span className="font-mono text-sky-300 tabular-nums">
                  {Math.round(soundMonitor.rms * 100)}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400 transition-all duration-100"
                  style={{ width: `${Math.min(100, Math.round(soundMonitor.rms * 100))}%` }}
                />
              </div>
              <div className="space-y-1 pt-0.5">
                <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                  Top 3 YAMNet Labels
                </span>
                {soundMonitor.top3.length === 0 ? (
                  <p className="text-[10px] text-slate-500">Listening…</p>
                ) : (
                  soundMonitor.top3.map((item, idx) => (
                    <div
                      key={`${item.name}_${idx}`}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate text-slate-200">{item.name}</span>
                      <span className="font-mono text-[10px] text-sky-300 tabular-nums shrink-0">
                        {Math.round(item.score * 100)}%
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Actions Bar */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.06]">
          <button
            type="button"
            onClick={openNewForm}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Trigger
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onCalibrate}
              className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-sky-300 hover:bg-sky-500/15 cursor-pointer"
            >
              Calibrate
            </button>
            <button
              type="button"
              onClick={() => onUpdateBindings(DEFAULT_TRIGGERS)}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-slate-400 hover:bg-white/[0.06] hover:text-slate-200 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Reset defaults
            </button>
          </div>
        </div>

        {/* Inline Add/Edit Form */}
        {showForm && (
          <div className="border-b border-white/[0.1] bg-[#121722] p-4 space-y-2.5 text-xs">
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Label (optional)"
              className="w-full rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-slate-100 placeholder:text-slate-500 focus:border-sky-400/50 focus:outline-none"
            />

            <div className="grid grid-cols-2 gap-2">
              <select
                value={type}
                onChange={(e) => {
                  const nextType = e.target.value as TriggerType;
                  setType(nextType);
                  if (nextType === "gesture") setPattern("swipe_up");
                  else if (nextType === "sound") setPattern("Double finger snap");
                  else setPattern("work mode, kaam shuru");
                }}
                className="rounded-lg border border-white/[0.1] bg-[#181E2B] px-2 py-1.5 text-slate-100 focus:outline-none"
              >
                <option value="gesture">Gesture (Option+Drag)</option>
                <option value="sound">Sound (Local Mic)</option>
                <option value="phrase">Phrase (Spoken/Typed)</option>
              </select>

              {type === "gesture" ? (
                <select
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  className="rounded-lg border border-white/[0.1] bg-[#181E2B] px-2 py-1.5 text-slate-100 focus:outline-none"
                >
                  {GESTURE_OPTIONS.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
                </select>
              ) : type === "sound" ? (
                <select
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  className="rounded-lg border border-white/[0.1] bg-[#181E2B] px-2 py-1.5 text-slate-100 focus:outline-none"
                >
                  {SOUND_OPTIONS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder="alias1, alias2"
                  className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-slate-100 focus:outline-none"
                />
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                value={actionType}
                onChange={(e) => setActionType(e.target.value as DraftActionType)}
                className="rounded-lg border border-white/[0.1] bg-[#181E2B] px-2 py-1.5 text-slate-100 focus:outline-none"
              >
                <option value="open_app">Open App</option>
                <option value="open_url">Open URL</option>
                <option value="press_hotkey">Press Hotkey</option>
                <option value="send_prompt">Send Gemini Prompt</option>
                <option value="skydive_control">Skydive Control</option>
              </select>

              {actionType === "skydive_control" ? (
                <select
                  value={controlAction}
                  onChange={(e) => setControlAction(e.target.value as SkydiveControlAction)}
                  className="rounded-lg border border-white/[0.1] bg-[#181E2B] px-2 py-1.5 text-slate-100 focus:outline-none"
                >
                  <option value="toggle_mic">Toggle Mic</option>
                  <option value="clear_annotations">Clear Annotations</option>
                  <option value="kill_switch">Kill Switch</option>
                </select>
              ) : (
                <input
                  type="text"
                  value={actionValue}
                  onChange={(e) => setActionValue(e.target.value)}
                  placeholder={
                    actionType === "open_app"
                      ? "Google Chrome"
                      : actionType === "open_url"
                        ? "https://github.com"
                        : actionType === "press_hotkey"
                          ? "command+shift+4"
                          : "Prompt text"
                  }
                  className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-slate-100 focus:outline-none"
                />
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-lg border border-white/[0.1] px-3 py-1.5 text-slate-300 hover:bg-white/[0.06] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="rounded-lg bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-sky-400 cursor-pointer"
              >
                {editingId ? "Update" : "Save"}
              </button>
            </div>
          </div>
        )}

        {/* Bindings List */}
        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          {bindings.map((b) => {
            const Icon = getTypeIcon(b.type);
            return (
              <div
                key={b.id}
                className={`rounded-xl border p-3 transition-colors ${
                  b.enabled
                    ? "border-white/[0.1] bg-white/[0.03]"
                    : "border-white/[0.05] bg-white/[0.015] opacity-60"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <Icon className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                      <span className="truncate text-xs font-semibold text-slate-100">
                        {b.label}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[10px] text-sky-300/85 truncate">
                      {b.type}: {b.pattern}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400 truncate">
                      → {formatActionSummary(b.action)}
                    </p>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={b.enabled}
                    onClick={() => handleToggle(b.id)}
                    className={`h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors cursor-pointer ${
                      b.enabled ? "bg-sky-500" : "bg-white/[0.14]"
                    }`}
                  >
                    <span
                      className={`block h-4 w-4 rounded-full bg-white transition-transform ${
                        b.enabled ? "translate-x-4" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                <div className="mt-2 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => onTestBinding(b)}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/15 cursor-pointer"
                  >
                    <Play className="h-2.5 w-2.5" />
                    Test
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditForm(b)}
                    className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[10px] font-medium text-slate-300 hover:bg-white/[0.1] cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(b.id)}
                    aria-label={`Delete ${b.label}`}
                    className="rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        </>
        )}
      </aside>
    </div>
  );
}
