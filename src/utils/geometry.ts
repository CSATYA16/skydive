import type { ContainedRect } from "../types/skydive";

/**
 * Clamp a normalized coordinate strictly to [0, 1000].
 */
export function clampNormalized(value: number): number {
  if (!Number.isFinite(value)) return 500;
  if (value < 0) return 0;
  if (value > 1000) return 1000;
  return value;
}

/**
 * Compute the exact rendered bounding rectangle of media using CSS `object-contain`
 * inside a container box so SVG/Canvas overlays stay pixel-aligned at any aspect ratio.
 */
export function computeContainedRect(
  containerW: number,
  containerH: number,
  mediaW: number,
  mediaH: number,
): ContainedRect {
  if (containerW <= 0 || containerH <= 0 || mediaW <= 0 || mediaH <= 0) {
    return { x: 0, y: 0, width: Math.max(0, containerW), height: Math.max(0, containerH) };
  }

  const containerAspect = containerW / containerH;
  const mediaAspect = mediaW / mediaH;

  if (mediaAspect > containerAspect) {
    const width = containerW;
    const height = width / mediaAspect;
    const y = (containerH - height) / 2;
    return { x: 0, y, width, height };
  }

  const height = containerH;
  const width = height * mediaAspect;
  const x = (containerW - width) / 2;
  return { x, y: 0, width, height };
}

/**
 * Convert normalized (0..1000) coordinates into CSS pixel coordinates
 * relative to the contained media rectangle.
 */
export function normalizedToPixel(
  normX: number,
  normY: number,
  rect: ContainedRect,
): { x: number; y: number } {
  const cx = clampNormalized(normX);
  const cy = clampNormalized(normY);
  return {
    x: rect.x + (cx / 1000) * rect.width,
    y: rect.y + (cy / 1000) * rect.height,
  };
}

/**
 * Compute target dimensions for downscaling captured screen frames to fit
 * within maxWidth x maxHeight (default 1280x720) while preserving aspect ratio.
 */
export function computeScaledFrameSize(
  sourceW: number,
  sourceH: number,
  maxW = 1280,
  maxH = 720,
): { width: number; height: number } {
  if (sourceW <= 0 || sourceH <= 0) {
    return { width: maxW, height: maxH };
  }
  const scale = Math.min(1, maxW / sourceW, maxH / sourceH);
  return {
    width: Math.max(1, Math.round(sourceW * scale)),
    height: Math.max(1, Math.round(sourceH * scale)),
  };
}

/**
 * Draw a subtle normalized 0–1000 coordinate reference ruler strictly onto the
 * off-screen JPEG frame sent to Gemini (never shown on the user's real screen).
 */
export function drawCoordinateRuler(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  const ticks = [200, 400, 600, 800];
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(56, 189, 248, 0.22)";
  ctx.setLineDash([4, 6]);

  for (const t of ticks) {
    const x = (t / 1000) * width;
    const y = (t / 1000) * height;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  ctx.setLineDash([]);
  const fontSize = Math.max(9, Math.round(Math.min(width, height) * 0.022));
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textBaseline = "top";

  for (const t of ticks) {
    const label = String(t);
    const x = (t / 1000) * width;
    const y = (t / 1000) * height;

    // Top edge X tick pill
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = "rgba(7, 9, 13, 0.62)";
    ctx.fillRect(x - tw / 2 - 2, 2, tw + 4, fontSize + 2);
    ctx.fillStyle = "rgba(186, 230, 253, 0.9)";
    ctx.fillText(label, x - tw / 2, 3);

    // Left edge Y tick pill
    ctx.fillStyle = "rgba(7, 9, 13, 0.62)";
    ctx.fillRect(2, y - fontSize / 2 - 1, tw + 4, fontSize + 2);
    ctx.fillStyle = "rgba(186, 230, 253, 0.9)";
    ctx.fillText(label, 4, y - fontSize / 2);
  }

  ctx.restore();
}
