import { Folder, FileCode2, Search, Terminal, Compass, Mail, Settings, Sparkles } from "lucide-react";

const WALLPAPER_URL = "/src/assets/images/macos_dark_wallpaper_1797670394289.jpg";

export function MacDesktopPreview() {
  return (
    <div
      data-testid="macos-preview-desktop"
      className="relative h-full w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#0B0E14] select-none"
    >
      {/* Generated macOS dark glass wallpaper */}
      <img
        src={WALLPAPER_URL}
        alt="Dark macOS desktop wallpaper"
        referrerPolicy="no-referrer"
        className="absolute inset-0 h-full w-full object-cover opacity-90"
      />
      <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-transparent to-black/45" />

      {/* Authentic minimal macOS Menu Bar */}
      <div className="relative z-10 flex h-7 items-center justify-between border-b border-white/[0.08] bg-black/40 px-4 text-[11px] font-medium text-white/85 backdrop-blur-xl">
        <div className="flex items-center gap-4">
          <span className="font-semibold text-white">Finder</span>
          <span className="hidden sm:inline text-white/65">File</span>
          <span className="hidden sm:inline text-white/65">Edit</span>
          <span className="hidden sm:inline text-white/65">View</span>
          <span className="hidden sm:inline text-white/65">Window</span>
        </div>
        <div className="flex items-center gap-3 font-mono text-[10px] text-white/75 tabular-nums">
          <Search className="h-3 w-3 text-white/70" />
          <span>Preview Workspace</span>
        </div>
      </div>

      {/* Simulated macOS Windows Stage */}
      <div className="relative z-10 grid h-[calc(100%-28px-76px)] grid-cols-1 gap-4 p-4 sm:grid-cols-12 sm:p-6">
        {/* Finder Window */}
        <div className="col-span-1 flex flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#141720]/78 shadow-2xl backdrop-blur-2xl sm:col-span-7">
          <div className="flex h-9 items-center justify-between border-b border-white/[0.07] bg-white/[0.03] px-3.5">
            <div className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#FF5F57]/90" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#FEBC2E]/90" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#28C840]/90" />
            </div>
            <span className="text-xs font-medium text-white/75">Macintosh HD — Workspace</span>
            <span className="w-8" />
          </div>

          <div className="flex min-h-0 flex-1">
            <div className="hidden w-32 shrink-0 flex-col gap-1 border-r border-white/[0.06] bg-white/[0.015] p-2.5 text-[11px] text-slate-400 md:flex">
              <span className="px-2 pb-1 text-[10px] font-medium text-slate-500">Favorites</span>
              <span className="rounded-md bg-white/[0.09] px-2 py-1 font-medium text-slate-100">Workspace</span>
              <span className="px-2 py-1">Desktop</span>
              <span className="px-2 py-1">Documents</span>
              <span className="px-2 py-1">Downloads</span>
              <span className="px-2 py-1">Applications</span>
            </div>
            <div className="grid flex-1 grid-cols-2 content-start gap-2.5 p-4 text-xs sm:grid-cols-3">
              {[
                { name: "Launch Deck", meta: "PDF · 14 MB", Icon: Folder, tint: "text-sky-300" },
                { name: "Skydive Bridge", meta: "TypeScript", Icon: FileCode2, tint: "text-indigo-300" },
                { name: "Design Tokens", meta: "JSON · 4 KB", Icon: FileCode2, tint: "text-emerald-300" },
                { name: "Archives", meta: "18 items", Icon: Folder, tint: "text-slate-300" },
                { name: "Exports", meta: "6 items", Icon: Folder, tint: "text-sky-300" },
                { name: "Release Notes", meta: "Markdown", Icon: FileCode2, tint: "text-amber-300" },
              ].map((item) => (
                <div
                  key={item.name}
                  className="flex flex-col items-start rounded-lg border border-white/[0.05] bg-white/[0.03] p-3 transition-colors hover:bg-white/[0.06]"
                >
                  <item.Icon className={`mb-2 h-5 w-5 ${item.tint}`} />
                  <span className="w-full truncate font-medium text-slate-100">{item.name}</span>
                  <span className="mt-0.5 text-[10px] text-slate-400">{item.meta}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Terminal Window */}
        <div className="hidden flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#0D1017]/88 shadow-2xl backdrop-blur-2xl sm:col-span-5 sm:flex">
          <div className="flex h-9 items-center justify-between border-b border-white/[0.07] bg-white/[0.03] px-3.5">
            <div className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#FF5F57]/90" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#FEBC2E]/90" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#28C840]/90" />
            </div>
            <span className="font-mono text-[11px] text-slate-400">zsh — mac-bridge</span>
            <span className="w-8" />
          </div>
          <div className="flex-1 space-y-2 p-4 font-mono text-[11px] leading-relaxed text-slate-300">
            <p className="text-slate-500">Local macOS Bridge (optional)</p>
            <p>
              <span className="text-emerald-400">➜</span>{" "}
              <span className="text-sky-300">~/skydive-bridge</span> python3 daemon.py
            </p>
            <p className="text-slate-400">Listening on ws://localhost:8765</p>
            <p className="text-slate-400">Coordinate space: 0–1000 normalized</p>
            <p className="pt-2 text-slate-500">
              Share your screen below to stream live frames at 1 FPS to Gemini 4 Live.
            </p>
          </div>
        </div>
      </div>

      {/* Minimal Bottom macOS Dock */}
      <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2.5 rounded-2xl border border-white/[0.12] bg-[#161923]/65 px-3 py-2 shadow-2xl backdrop-blur-2xl">
        {[
          { Icon: Compass, bg: "bg-sky-500/20 text-sky-300" },
          { Icon: Folder, bg: "bg-blue-500/20 text-blue-300" },
          { Icon: Mail, bg: "bg-indigo-500/20 text-indigo-300" },
          { Icon: Terminal, bg: "bg-slate-600/35 text-slate-200" },
          { Icon: Sparkles, bg: "bg-cyan-500/20 text-cyan-300" },
          { Icon: Settings, bg: "bg-slate-500/25 text-slate-300" },
        ].map((app, idx) => (
          <div
            key={idx}
            className={`flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] ${app.bg}`}
          >
            <app.Icon className="h-4.5 w-4.5" />
          </div>
        ))}
      </div>
    </div>
  );
}
