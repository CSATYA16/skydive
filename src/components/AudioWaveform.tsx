import { useEffect, useRef } from "react";
import type { LiveAudioEngine } from "../services/audioEngine";

interface AudioWaveformProps {
  audioEngine: LiveAudioEngine;
  isLive: boolean;
  isMuted: boolean;
}

const BAR_COUNT = 16;

export function AudioWaveform({ audioEngine, isLive, isMuted }: AudioWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const heights = new Float32Array(BAR_COUNT).fill(0.14);
    let rafId = 0;
    let phase = 0;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const cssW = 76;
      const cssH = 26;
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      phase += 0.14;
      const outLevel = audioEngine.outputLevel;
      const inLevel = isMuted ? 0 : audioEngine.inputLevel;
      const isAssistantSpeaking = outLevel > 0.04;
      const activeEnergy = isLive ? Math.max(outLevel, inLevel) : 0;

      const barW = 2.5;
      const gap = (cssW - BAR_COUNT * barW) / (BAR_COUNT - 1);

      for (let i = 0; i < BAR_COUNT; i += 1) {
        const centerDist = Math.abs(i - (BAR_COUNT - 1) / 2) / ((BAR_COUNT - 1) / 2);
        const envelope = 1 - centerDist * 0.55;
        const wave = 0.5 + 0.5 * Math.sin(phase + i * 0.55);

        const target = isLive
          ? Math.max(0.14, Math.min(1, 0.16 + activeEnergy * (0.45 + wave * 0.75) * envelope))
          : 0.14 + Math.sin(phase * 0.35 + i * 0.4) * 0.04;

        heights[i] = heights[i] + (target - heights[i]) * 0.28;

        const h = Math.max(3, heights[i] * (cssH - 4));
        const x = i * (barW + gap);
        const y = (cssH - h) / 2;

        if (!isLive) {
          ctx.fillStyle = "rgba(148, 163, 184, 0.32)";
        } else if (isAssistantSpeaking) {
          ctx.fillStyle = "rgba(56, 189, 248, 0.92)";
        } else if (inLevel > 0.03) {
          ctx.fillStyle = "rgba(52, 211, 153, 0.9)";
        } else {
          ctx.fillStyle = "rgba(226, 232, 240, 0.42)";
        }

        ctx.beginPath();
        ctx.roundRect(x, y, barW, h, 2);
        ctx.fill();
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [audioEngine, isLive, isMuted]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="audio-waveform"
      aria-label={isLive ? "Live audio waveform" : "Audio waveform idle"}
      className="h-[26px] w-[76px] shrink-0"
    />
  );
}
