import { describe, expect, it } from "vitest";
import type { AssetShot } from "@/lib/pipeline";
import { MAX_FAILS_IN_A_ROW, generateActionFor, runGenerateAll, shotsToGenerate } from "./useGenerateAll";

const shot = (code: string, extra: Partial<AssetShot> = {}): AssetShot => ({
  code, sectionIndex: 0, shotIndex: 0, sectionTitle: "", visual: "v", onScreenText: "", durationSec: 3,
  assetType: "generated-image", brief: "", sketchPrompt: "", sketchPromptEdited: false, ...extra,
});

describe("Generate all", () => {
  it("R19: picks only the shots that still need a brief or a sketch prompt, in board order", () => {
    const shots = [
      shot("S01-01"), // nothing yet
      shot("S01-02", { brief: "b", sketchPrompt: "p" }), // brief and sketch prompt: skip (drawing is separate)
      shot("S01-03", { brief: "b", sketchId: "m1" }), // brief and an old sketch, no prompt yet
      shot("S02-01", { assetType: "animated-template", brief: "b" }), // template with a brief: needs no sketch
      shot("S02-02", { assetType: "animated-template" }), // template without a brief
      shot("S02-03", { finalId: "f1" }), // finished: skip
      shot("S02-04", { renderId: "r1" }), // finished: skip
    ];
    expect(shotsToGenerate(shots)).toEqual(["S01-01", "S01-03", "S02-02"]);
  });

  it("R20: keeps going after one failure and stops after failures in a row", async () => {
    const tried: string[] = [];
    const fails = new Set(["B", "D", "E"]);
    const result = await runGenerateAll(["A", "B", "C", "D", "E", "F"], {
      generate: async (c) => { tried.push(c); if (fails.has(c)) throw new Error(`ComfyUI failed on ${c}`); },
      shouldStop: () => false,
    });
    expect(tried).toEqual(["A", "B", "C", "D", "E"]); // B alone is skipped over; D and E in a row stop the run
    expect(result.stoppedEarly).toBe(true);
    expect(result.failed.map((f) => f.code)).toEqual(["B", "D", "E"]);
    expect(MAX_FAILS_IN_A_ROW).toBe(2);
  });

  it("R19: stops before the next shot when Stop is pressed", async () => {
    let stop = false;
    const tried: string[] = [];
    const result = await runGenerateAll(["A", "B", "C"], {
      generate: async (c) => { tried.push(c); if (c === "A") stop = true; },
      shouldStop: () => stop,
    });
    expect(tried).toEqual(["A"]);
    expect(result).toMatchObject({ done: 1, stoppedEarly: false });
  });

  it("R15: Stop during a shot cancels it without counting a failure and starts no other shot", async () => {
    let stop = false;
    const tried: string[] = [];
    const result = await runGenerateAll(["A", "B", "C"], {
      generate: async (c) => { tried.push(c); if (c === "B") { stop = true; throw new Error("Stopped: the sketch was cancelled."); } },
      shouldStop: () => stop,
    });
    expect(tried).toEqual(["A", "B"]);
    expect(result).toMatchObject({ done: 1, failed: [], stoppedEarly: false });
  });

  it("R19: a shot that already has a brief only gets its sketch prompt, so Joel's brief is kept", () => {
    expect(generateActionFor(shot("A", { brief: "my edited brief", sketchId: "m1" }))).toBe("prompt");
    expect(generateActionFor(shot("B"))).toBe("generate");
    expect(generateActionFor(shot("C", { brief: "b", assetType: "animated-template" }))).toBe("generate");
    expect(generateActionFor(undefined)).toBe("generate");
  });
});
