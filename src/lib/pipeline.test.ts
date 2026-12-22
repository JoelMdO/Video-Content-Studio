import { describe, expect, it } from "vitest";
import { ASSET_TYPES, ASSET_TYPE_LABELS, ShotSchema, StoryboardSchema, narrationSeconds, splitDurations, shotCode, codeFromFileName, buildAssets, missingCodes } from "./pipeline";
import { buildSectionShots } from "./ai/generate";

describe("storyboard schema", () => {
  const shot = { visual: "A closed gate", onScreenText: "No entry", durationSec: 5, assetType: "b-roll" };

  it("R3: accepts the five asset types and keeps visual, text, duration and type", () => {
    for (const assetType of ASSET_TYPES) {
      expect(ShotSchema.parse({ ...shot, assetType })).toMatchObject({ visual: "A closed gate", onScreenText: "No entry", durationSec: 5, assetType });
    }
    expect(ASSET_TYPES).toEqual(["generated-image", "stock", "b-roll", "screen-capture", "talking-head", "3d", "design", "animated-template"]);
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

describe("narration pace and long sections", () => {
  it("R4: 150 words take 60 seconds at 150 words per minute", () => {
    expect(narrationSeconds(Array(150).fill("word").join(" "))).toBe(60);
    expect(narrationSeconds("")).toBe(1);
  });

  it("R4: splitDurations refuses a total that cannot fit under the 120s cap", () => {
    expect(() => splitDurations(300, 1)).toThrow();
    expect(splitDurations(300, 3)).toEqual([100, 100, 100]);
  });

  it("R4: a 300s section with one model shot still adds up exactly", () => {
    const section = { kind: "beat" as const, beatTitle: "Long", narration: "n", onScreenText: "t" };
    const shots = buildSectionShots(section, [{ visual: "A long take", onScreenText: "", assetType: "stock" as const }], 300);
    expect(shots.length).toBeGreaterThanOrEqual(3);
    expect(shots.reduce((a, s) => a + s.durationSec, 0)).toBe(300);
    expect(Math.max(...shots.map((s) => s.durationSec))).toBeLessThanOrEqual(120);
    expect(shots.slice(1).every((s) => s.continuation && !s.fallback)).toBe(true);
    expect(shots[0].continuation).toBeUndefined();
  });

  it("R2: an empty model answer gives one flagged fallback shot from the script", () => {
    const section = { kind: "beat" as const, beatTitle: "T", narration: "First sentence here. Second one.", onScreenText: "Shown" };
    const shots = buildSectionShots(section, [{ visual: "  ", onScreenText: "", assetType: "stock" as const }], 12);
    expect(shots).toEqual([{ visual: "First sentence here.", onScreenText: "Shown", assetType: "b-roll", fallback: true, durationSec: 12 }]);
  });
});

describe("long model answers", () => {
  it("R8: a 1500-character visual is trimmed to 1000 and still passes the schema", () => {
    const section = { kind: "beat" as const, beatTitle: "T", narration: "n", onScreenText: "" };
    const shots = buildSectionShots(section, [{ visual: "v".repeat(1500), onScreenText: "o".repeat(300), assetType: "stock" as const }], 6);
    expect(shots[0].visual).toHaveLength(1000);
    expect(shots[0].onScreenText).toHaveLength(200);
    expect(() => StoryboardSchema.parse({ sections: [{ kind: "beat", beatTitle: "T", narrationSeconds: 6, shots }] })).not.toThrow();
  });
});

describe("asset types and shot codes", () => {
  it("R2: offers 3D, design and animated template next to the old types, and old storyboards stay valid", () => {
    expect(ASSET_TYPES).toEqual(expect.arrayContaining(["generated-image", "stock", "b-roll", "screen-capture", "talking-head", "3d", "design", "animated-template"]));
    for (const t of ASSET_TYPES) expect(ASSET_TYPE_LABELS[t]).toBeTruthy();
    const old = { sections: [{ kind: "beat", beatTitle: "A", narrationSeconds: 5, shots: [{ visual: "v", onScreenText: "", durationSec: 5, assetType: "stock" }] }] };
    expect(StoryboardSchema.safeParse(old).success).toBe(true);
    expect(ShotSchema.safeParse({ ...old.sections[0].shots[0], assetType: "animated-template" }).success).toBe(true);
    expect(ShotSchema.safeParse({ ...old.sections[0].shots[0], assetType: "hologram" }).success).toBe(false);
  });

  it("R3: codes are section and shot number, 1-based, two digits", () => {
    expect(shotCode(0, 0)).toBe("S01-01");
    expect(shotCode(2, 1)).toBe("S03-02");
    expect(shotCode(11, 9)).toBe("S12-10");
    const board = StoryboardSchema.parse({
      sections: [
        { kind: "beat", beatTitle: "A", narrationSeconds: 5, shots: [{ visual: "one", durationSec: 3, assetType: "b-roll" }, { visual: "two", durationSec: 2, assetType: "3d" }] },
        { kind: "beat", beatTitle: "B", narrationSeconds: 5, shots: [{ visual: "three", durationSec: 5, assetType: "animated-template" }] },
      ],
    });
    const a = buildAssets(board);
    expect(a.shots.map((s) => s.code)).toEqual(["S01-01", "S01-02", "S02-01"]);
    expect(missingCodes(a)).toEqual(["S01-01", "S01-02", "S02-01"]);
    // restarting keeps the work on shots whose code and visual did not change
    const done = { shots: a.shots.map((s) => (s.code === "S01-02" ? { ...s, brief: "kept", finalId: "m1" } : { ...s, brief: "old" })) };
    const edited = StoryboardSchema.parse({ sections: [{ ...board.sections[0], shots: [{ ...board.sections[0].shots[0], visual: "changed" }, board.sections[0].shots[1]] }, board.sections[1]] });
    const again = buildAssets(edited, done);
    expect(again.shots.map((s) => [s.code, s.brief, s.finalId])).toEqual([["S01-01", "", undefined], ["S01-02", "kept", "m1"], ["S02-01", "old", undefined]]);
    expect(missingCodes(again)).toEqual(["S01-01", "S02-01"]);
  });

  it("R6: a file name matches only when it starts with a shot code", () => {
    expect(codeFromFileName("S03-02.png")).toBe("S03-02");
    expect(codeFromFileName("s03-02_title card.mov")).toBe("S03-02");
    expect(codeFromFileName("S03-02-final.mp4")).toBe("S03-02");
    expect(codeFromFileName("final S03-02.png")).toBeNull();
    expect(codeFromFileName("S3-2.png")).toBeNull();
    expect(codeFromFileName("notes.txt")).toBeNull();
  });
});
