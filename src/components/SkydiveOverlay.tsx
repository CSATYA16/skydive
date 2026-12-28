import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Command, Keyboard, MousePointer2 } from "lucide-react";
import type { ContainedRect, OverlayAnnotation, VirtualCursorEvent } from "../types/skydive";
import { normalizedToPixel } from "../utils/geometry";

interface SkydiveOverlayProps {
  rect: ContainedRect;
  annotations: OverlayAnnotation[];
  cursorEvents: VirtualCursorEvent[];
}

export function SkydiveOverlay({ rect, annotations, cursorEvents }: SkydiveOverlayProps) {
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }

  return (
    <div
      data-testid="skydive-overlay"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      {/* Synchronized SVG vector guidance layer aligned precisely to media bounds */}
      <svg
        className="absolute"
        style={{
          left: `${rect.x}px`,
          top: `${rect.y}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        }}
        viewBox={`0 0 ${rect.width} ${rect.height}`}
      >
        <defs>
          <filter id="skydive-glow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {annotations.map((ann) => {
          const pos = {
            x: (ann.x / 1000) * rect.width,
            y: (ann.y / 1000) * rect.height,
          };

          if (ann.shape === "box") {
            const w = Math.max(92, rect.width * 0.14);
            const h = Math.max(54, rect.height * 0.09);
            const x = pos.x - w / 2;
            const y = pos.y - h / 2;
            const corner = 12;

            return (
              <g key={ann.id} filter="url(#skydive-glow)">
                <rect
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  rx={10}
                  fill="rgba(56, 189, 248, 0.08)"
                  stroke="rgba(56, 189, 248, 0.9)"
                  strokeWidth={2}
                />
                <path
                  d={`M ${x} ${y + corner} L ${x} ${y} L ${x + corner} ${y}
                      M ${x + w - corner} ${y} L ${x + w} ${y} L ${x + w} ${y + corner}
                      M ${x + w} ${y + h - corner} L ${x + w} ${y + h} L ${x + w - corner} ${y + h}
                      M ${x + corner} ${y + h} L ${x} ${y + h} L ${x} ${y + h - corner}`}
                  fill="none"
                  stroke="#e0f2fe"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                />
              </g>
            );
          }

          if (ann.shape === "arrow") {
            // Arrow starts upper-left of the target point and points directly at (pos.x, pos.y).
            const offsetX = pos.x > rect.width * 0.72 ? 64 : -64;
            const offsetY = pos.y < rect.height * 0.22 ? 62 : -62;
            const startX = pos.x + offsetX;
            const startY = pos.y + offsetY;
            const angle = Math.atan2(pos.y - startY, pos.x - startX);
            const headLen = 14;
            const hx1 = pos.x - headLen * Math.cos(angle - Math.PI / 6);
            const hy1 = pos.y - headLen * Math.sin(angle - Math.PI / 6);
            const hx2 = pos.x - headLen * Math.cos(angle + Math.PI / 6);
            const hy2 = pos.y - headLen * Math.sin(angle + Math.PI / 6);

            return (
              <g key={ann.id} filter="url(#skydive-glow)">
                <line
                  x1={startX}
                  y1={startY}
                  x2={pos.x}
                  y2={pos.y}
                  stroke="#38bdf8"
                  strokeWidth={3.2}
                  strokeLinecap="round"
                />
                <path
                  d={`M ${hx1} ${hy1} L ${pos.x} ${pos.y} L ${hx2} ${hy2}`}
                  fill="none"
                  stroke="#e0f2fe"
                  strokeWidth={3.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx={pos.x} cy={pos.y} r={5} fill="#e0f2fe" />
              </g>
            );
          }

          return null;
        })}
      </svg>

      {/* HTML/CSS animated target rings, floating callout labels, and virtual cursor pulses */}
      {annotations.map((ann) => {
        const pt = normalizedToPixel(ann.x, ann.y, rect);
        const labelAbove = ann.y > 760;
        const alignRight = ann.x > 740;

        return (
          <div key={ann.id}>
            {ann.shape === "circle" && (
              <div
                className="skydive-ring-enter absolute"
                style={{ left: `${pt.x}px`, top: `${pt.y}px` }}
              >
                <div className="skydive-ripple-anim absolute left-0 top-0 h-14 w-14 rounded-full border border-sky-400/70" />
                <div className="absolute left-0 top-0 h-12 w-12 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sky-300 bg-sky-400/10 shadow-[0_0_24px_rgba(56,189,248,0.55)]" />
                <div className="absolute left-0 top-0 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-sky-100 shadow-[0_0_12px_rgba(224,242,254,0.95)]" />
              </div>
            )}

            <div
              className="skydive-float-in absolute max-w-[220px] rounded-lg border border-sky-300/40 bg-[#0C1320]/90 px-2.5 py-1.5 text-xs font-medium text-sky-50 shadow-[0_8px_28px_rgba(2,6,23,0.7)] backdrop-blur-xl"
              style={{
                left: alignRight
                  ? `${Math.max(rect.x + 12, pt.x - 210)}px`
                  : `${Math.min(rect.x + rect.width - 210, Math.max(rect.x + 12, pt.x + 28))}px`,
                top: `${
                  labelAbove
                    ? Math.max(rect.y + 12, pt.y - 54)
                    : Math.min(rect.y + rect.height - 54, pt.y + 22)
                }px`,
              }}
            >
              <span className="block leading-snug">{ann.label}</span>
              <span className="mt-0.5 block font-mono text-[10px] text-sky-300/85 tabular-nums">
                ({Math.round(ann.x)}, {Math.round(ann.y)})
              </span>
            </div>
          </div>
        );
      })}

      {/* Simulated cursor & action feedback markers */}
      {cursorEvents.map((evt) => {
        const pt = normalizedToPixel(evt.x, evt.y, rect);

        if (evt.kind === "hotkey") {
          return (
            <div
              key={evt.id}
              className="skydive-float-in absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-xl border border-white/15 bg-[#0F141D]/90 px-4 py-2 text-sm font-semibold text-white shadow-2xl backdrop-blur-2xl"
              style={{ left: `${pt.x}px`, top: `${pt.y}px` }}
            >
              <Command className="h-4 w-4 text-sky-300" />
              <span className="font-mono tracking-tight">{evt.label}</span>
            </div>
          );
        }

        if (evt.kind === "type") {
          return (
            <div
              key={evt.id}
              className="skydive-float-in absolute flex max-w-[340px] -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-xl border border-sky-400/30 bg-[#0F141D]/92 px-3.5 py-2 text-xs font-medium text-sky-50 shadow-2xl backdrop-blur-2xl"
              style={{ left: `${pt.x}px`, top: `${pt.y}px` }}
            >
              <Keyboard className="h-4 w-4 shrink-0 text-sky-300" />
              <span className="truncate font-mono">{evt.label}</span>
            </div>
          );
        }

        if (evt.kind === "scroll") {
          const dx = evt.dx ?? 0;
          const dy = evt.dy ?? 0;
          const Icon =
            Math.abs(dy) >= Math.abs(dx)
              ? dy >= 0
                ? ArrowDown
                : ArrowUp
              : dx >= 0
                ? ArrowRight
                : ArrowLeft;

          return (
            <div
              key={evt.id}
              className="skydive-cursor-enter absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-full border border-sky-300/40 bg-[#0E1726]/90 px-3 py-1.5 text-xs font-medium text-sky-100 shadow-lg backdrop-blur-xl"
              style={{ left: `${pt.x}px`, top: `${pt.y}px` }}
            >
              <Icon className="h-3.5 w-3.5 text-sky-300" />
              <span className="font-mono tabular-nums">{evt.label || `scroll ${dy}px`}</span>
            </div>
          );
        }

        const isDouble = evt.kind === "double_click";
        const isRight = evt.kind === "right_click";

        return (
          <div
            key={evt.id}
            className="absolute"
            style={{ left: `${pt.x}px`, top: `${pt.y}px` }}
          >
            <div
              className={`skydive-click-ripple absolute left-0 top-0 h-14 w-14 rounded-full border-2 ${
                isRight ? "border-amber-300" : "border-sky-300"
              }`}
            />
            {isDouble && (
              <div
                className="skydive-click-ripple absolute left-0 top-0 h-10 w-10 rounded-full border border-sky-100"
                style={{ animationDelay: "120ms" }}
              />
            )}
            <div className="skydive-cursor-enter relative -ml-1 -mt-1 flex items-start gap-1.5">
              <MousePointer2
                className={`h-5 w-5 drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)] ${
                  isRight ? "fill-amber-300 text-slate-950" : "fill-sky-300 text-slate-950"
                }`}
              />
              {evt.label && (
                <span className="max-w-[180px] truncate rounded-md border border-white/15 bg-[#0C111B]/90 px-2 py-0.5 text-[11px] font-medium text-slate-100 shadow-lg backdrop-blur-md">
                  {evt.label}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
