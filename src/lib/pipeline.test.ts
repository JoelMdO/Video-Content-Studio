import { describe, expect, it } from "vitest";
import { ASSET_TYPES, ShotSchema, StoryboardSchema, splitDurations } from "./pipeline";

describe("storyboard schema", () => {
  const shot = { visual: "A closed gate", onScreenText: "No entry", durationSec: 5, assetType: "b-roll" };

  it("R3: accepts the five asset types and keeps visual, text, duration and type", () => {
    for (const assetType of ASSET_TYPES) {
      expect(ShotSchema.parse({ ...shot, assetType })).toMatchObject({ visual: "A closed gate", onScreenText: "No entry", durationSec: 5, assetType });
    }
    expect(ASSET_TYPES).toEqual(["generated-image", "stock", "b-roll", "screen-capture", "talking-head"]);
  });

  it("R3: rejects an unknown asset type and durations outside 1 to 120", () => {
    expect(() => ShotSchema.parse({ ...shot, assetType: "drone" })).toThrow();
    expect(() => ShotSchema.parse({ ...shot, durationSec: 0 })).toThrow();
    expect(() => ShotSchema.parse({ ...shot, durationSec: 121 })).toThrow();
    expect(() => StoryboardSchema.parse({ sections: [{ kind: "beat", beatTitle: "x", narrationSeconds: 5, shots: [{ ...shot, durationSec: "5" }] }] })).toThrow();
  });
});

describe("duration split", () => {
  it("R4: shots add up to the section's narration time, each at least 1s", () => {
    for (const [total, count] of [[24, 2], [25, 3], [7, 4], [56, 4], [1, 1], [90, 1]]) {
      const parts = splitDurations(total, count);
      expect(parts).toHaveLength(count);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.min(...parts)).toBeGreaterThanOrEqual(1);
    }
    expect(splitDurations(25, 3)).toEqual([9, 8, 8]);
  });
});
