/**
 * 006 Animate: camera moves over a still. Pure maths shared by the browser preview and the Remotion render, so what
 * Joel previews is what renders. A move has a background layer (the whole still) and, for depth moves, a foreground
 * layer (the same still masked by its depth map) that moves differently, which gives the 2.5D parallax.
 */

export const MOTION_PRESETS = [
  "none", "push-in", "pull-out", "pan-left", "pan-right", "tilt-up", "tilt-down", "parallax", "orbit", "dolly-zoom",
] as const;
export type MotionPreset = (typeof MOTION_PRESETS)[number];

export const MOTION_INTENSITIES = ["subtle", "medium", "strong"] as const;
export type MotionIntensity = (typeof MOTION_INTENSITIES)[number];

export const MOTION_LABELS: Record<MotionPreset, string> = {
  none: "None (keep the still)",
  "push-in": "Push in",
  "pull-out": "Pull out",
  "pan-left": "Pan left",
  "pan-right": "Pan right",
  "tilt-up": "Tilt up",
  "tilt-down": "Tilt down",
  parallax: "Parallax drift (depth)",
  orbit: "Orbit (depth)",
  "dolly-zoom": "Dolly zoom (depth)",
};

/** Moves that need a depth map of the still. */
export const DEPTH_PRESETS: readonly MotionPreset[] = ["parallax", "orbit", "dolly-zoom"];
export const needsDepth = (p: MotionPreset) => DEPTH_PRESETS.includes(p);

/** Extra time rendered after the shot's fitted length, so the editor can trim or slip the clip in DaVinci. */
export const HANDLE_SEC = 1;

const STRENGTH: Record<MotionIntensity, number> = { subtle: 1, medium: 1.75, strong: 2.5 };

/** Where a layer is: scaled about the focus point, then shifted by x, y (fractions of the frame's width and height). */
export type Layer = { scale: number; x: number; y: number };
export type Move = { origin: { x: number; y: number }; bg: Layer; fg: Layer | null };
export type Focus = { x: number; y: number };

/** The focus point stays away from the very edge: a move about an edge point could never keep the frame covered. */
export const clampFocus = (f: Focus): Focus => ({ x: Math.min(0.85, Math.max(0.15, f.x)), y: Math.min(0.85, Math.max(0.15, f.y)) });

const ease = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/** The preset's own layers at time t (0 to 1), before the cover correction. */
function raw(preset: MotionPreset, k: number, t: number): { bg: Layer; fg: Layer | null } {
  const e = ease(t);
  const s = e * 2 - 1; // -1 to 1
  const still = { scale: 1, x: 0, y: 0 };
  const pan = 0.03 * k;
  switch (preset) {
    case "none": return { bg: still, fg: null };
    case "push-in": return { bg: { scale: 1 + 0.06 * k * e, x: 0, y: 0 }, fg: null };
    case "pull-out": return { bg: { scale: 1 + 0.06 * k * (1 - e), x: 0, y: 0 }, fg: null };
    // the camera pans left, so the picture slides right
    case "pan-left": return { bg: { scale: 1, x: pan * s, y: 0 }, fg: null };
    case "pan-right": return { bg: { scale: 1, x: -pan * s, y: 0 }, fg: null };
    case "tilt-up": return { bg: { scale: 1, x: 0, y: pan * s * 0.8 }, fg: null };
    case "tilt-down": return { bg: { scale: 1, x: 0, y: -pan * s * 0.8 }, fg: null };
    // the camera drifts right: far things slide a little, near things more
    case "parallax": return { bg: { scale: 1, x: -0.008 * k * s, y: 0 }, fg: { scale: 1, x: -0.022 * k * s, y: 0 } };
    // the camera circles the subject: near and far slide in opposite directions, with a slow push
    case "orbit": return { bg: { scale: 1 + 0.03 * k * e, x: 0.01 * k * s, y: 0 }, fg: { scale: 1 + 0.03 * k * e, x: -0.012 * k * s, y: 0 } };
    // the subject grows while the background shrinks
    case "dolly-zoom": return { bg: { scale: 1 + 0.05 * k * (1 - e), x: 0, y: 0 }, fg: { scale: 1 + 0.05 * k * e, x: 0, y: 0 } };
  }
}

/** The smallest scale at which a layer shifted by x, y about the origin still covers the whole frame. */
function coverScale(l: Layer, o: Focus) {
  return 1 + Math.max(0, l.x / o.x, -l.x / (1 - o.x), l.y / o.y, -l.y / (1 - o.y));
}

const SAMPLES = [0, 0.25, 0.5, 0.75, 1];
const MARGIN = 0.002; // a hair more, so rounding never shows an edge

/** How much each layer is scaled up for the whole move (a constant, so the correction never wobbles). */
function extraScale(preset: MotionPreset, k: number, o: Focus, layer: "bg" | "fg") {
  let extra = 0;
  for (const t of SAMPLES) {
    const l = raw(preset, k, t)[layer];
    if (l) extra = Math.max(extra, coverScale(l, o) - l.scale);
  }
  return extra > 0 ? extra + MARGIN : 0;
}

/** The move at time t (0 at the first frame, 1 at the last). The still always covers the frame. */
export function moveAt(preset: MotionPreset, intensity: MotionIntensity, focus: Focus, t: number): Move {
  const k = STRENGTH[intensity];
  const origin = clampFocus(focus);
  const { bg, fg } = raw(preset, k, t);
  const bgExtra = extraScale(preset, k, origin, "bg");
  const fgExtra = fg ? extraScale(preset, k, origin, "fg") : 0;
  return {
    origin,
    bg: { ...bg, scale: bg.scale + bgExtra },
    fg: fg ? { ...fg, scale: fg.scale + fgExtra } : null,
  };
}

/** True when a layer covers the frame [0,1] x [0,1] (used by the tests). */
export function covers(l: Layer, o: Focus) {
  const left = o.x * (1 - l.scale) + l.x;
  const right = o.x + (1 - o.x) * l.scale + l.x;
  const top = o.y * (1 - l.scale) + l.y;
  const bottom = o.y + (1 - o.y) * l.scale + l.y;
  return left <= 1e-9 && top <= 1e-9 && right >= 1 - 1e-9 && bottom >= 1 - 1e-9;
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006 Animate R3: camera-move presets with intensity and focus point, as pure maths.
// Impact     : New module, used by the Animate board preview (MoveFrame) and the Remotion "Move" composition.
