import { describe, expect, it } from "vitest";
import { DEPTH_PRESETS, MOTION_INTENSITIES, MOTION_PRESETS, clampFocus, covers, isAiMotion, moveAt, needsDepth } from "./motion";

const FOCI = [{ x: 0.5, y: 0.5 }, { x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.2, y: 0.8 }, { x: 0.9, y: 0.1 }];
const TIMES = Array.from({ length: 21 }, (_, i) => i / 20);

describe("006 R3: camera-move presets", () => {
  it("offers the ten moves and AI motion (007) with three intensities; parallax, orbit and dolly zoom need depth", () => {
    expect(MOTION_PRESETS).toEqual(["none", "push-in", "pull-out", "pan-left", "pan-right", "tilt-up", "tilt-down", "parallax", "orbit", "dolly-zoom", "ai"]);
    expect(MOTION_PRESETS.filter(isAiMotion)).toEqual(["ai"]);
    expect(MOTION_INTENSITIES).toEqual(["subtle", "medium", "strong"]);
    expect(DEPTH_PRESETS).toEqual(["parallax", "orbit", "dolly-zoom"]);
    for (const p of MOTION_PRESETS) expect(!!moveAt(p, "subtle", FOCI[0], 0.5).fg).toBe(needsDepth(p));
  });

  it("every layer covers the whole frame at every moment, for every move, intensity and focus point (no edge ever shows)", () => {
    for (const p of MOTION_PRESETS) for (const i of MOTION_INTENSITIES) for (const f of FOCI) for (const t of TIMES) {
      const m = moveAt(p, i, f, t);
      expect(covers(m.bg, m.origin), `${p} ${i} ${JSON.stringify(f)} t=${t} bg`).toBe(true);
      if (m.fg) expect(covers(m.fg, m.origin), `${p} ${i} ${JSON.stringify(f)} t=${t} fg`).toBe(true);
    }
  });

  it("'none' and AI motion keep the still exactly in these maths; every camera move changes between the first and last frame, more when stronger", () => {
    expect(moveAt("none", "strong", FOCI[0], 0.7)).toEqual({ origin: { x: 0.5, y: 0.5 }, bg: { scale: 1, x: 0, y: 0 }, fg: null });
    expect(moveAt("ai", "strong", FOCI[0], 0.7)).toEqual({ origin: { x: 0.5, y: 0.5 }, bg: { scale: 1, x: 0, y: 0 }, fg: null });
    const travel = (p: (typeof MOTION_PRESETS)[number], i: (typeof MOTION_INTENSITIES)[number]) => {
      const a = moveAt(p, i, FOCI[0], 0);
      const b = moveAt(p, i, FOCI[0], 1);
      const d = (x: { scale: number; x: number; y: number } | null, y: typeof x) => (x && y ? Math.abs(x.scale - y.scale) + Math.abs(x.x - y.x) + Math.abs(x.y - y.y) : 0);
      return d(a.bg, b.bg) + d(a.fg, b.fg);
    };
    for (const p of MOTION_PRESETS.filter((x) => x !== "none" && !isAiMotion(x))) {
      expect(travel(p, "subtle"), p).toBeGreaterThan(0.005);
      expect(travel(p, "strong"), p).toBeGreaterThan(travel(p, "subtle"));
    }
  });

  it("moves start and end gently (eased) and push in grows towards the focus point", () => {
    const a = moveAt("push-in", "medium", { x: 0.3, y: 0.4 }, 0);
    const b = moveAt("push-in", "medium", { x: 0.3, y: 0.4 }, 0.02);
    const mid1 = moveAt("push-in", "medium", { x: 0.3, y: 0.4 }, 0.5);
    const mid2 = moveAt("push-in", "medium", { x: 0.3, y: 0.4 }, 0.52);
    expect(b.bg.scale - a.bg.scale).toBeLessThan((mid2.bg.scale - mid1.bg.scale) / 4);
    expect(moveAt("push-in", "medium", { x: 0.3, y: 0.4 }, 1).bg.scale).toBeGreaterThan(a.bg.scale);
    expect(a.origin).toEqual({ x: 0.3, y: 0.4 });
    expect(clampFocus({ x: 0, y: 1 })).toEqual({ x: 0.15, y: 0.85 });
  });
});
