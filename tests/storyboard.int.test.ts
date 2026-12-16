import { describe, expect, it } from "vitest";
import { GET as getSettings } from "@/app/api/settings/route";
import { history, newProject, projectWithApprovedScript, setSettings, step } from "./helpers";

const mock = { provider: "mock", model: "mock" };
const allMock = { narrative: mock, beats: mock, hooks: mock, script: mock, storyboard: mock };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("storyboard step", () => {
  it("R1: refuses to generate, save or approve while the script is not approved", async () => {
    const id = newProject();
    const gen = await step(id, "storyboard", { action: "generate" });
    const save = await step(id, "storyboard", { action: "save", data: { sections: [] } });
    const approve = await step(id, "storyboard", { action: "approve" });
    for (const r of [gen, save, approve]) {
      expect(r.status).toBe(400);
      expect(r.json.error).toMatch(/script|previous step/i);
    }
    expect(await history(id, "storyboard")).toHaveLength(0);
  });

  it("R2: creates shots for every script section, bookends included, in script order", async () => {
    const id = await projectWithApprovedScript();
    const script = (await history(id, "script"))[0].data.sections as { kind: string; beatTitle: string }[];
    const r = await step(id, "storyboard", { action: "generate" });
    expect(r.status).toBe(200);
    const board = r.json.steps.storyboard.data.sections as { kind: string; beatTitle: string; shots: unknown[] }[];
    expect(script.length).toBeGreaterThanOrEqual(3);
    expect(board.map((s) => [s.kind, s.beatTitle])).toEqual(script.map((s) => [s.kind, s.beatTitle]));
    expect(board[0].kind).toBe("bookend-open");
    expect(board.at(-1)!.kind).toBe("bookend-close");
    for (const s of board) expect(s.shots.length).toBeGreaterThanOrEqual(1);
  });

  it("R3: stores each shot with visual, on-screen text, duration and a valid asset type", async () => {
    const id = await projectWithApprovedScript();
    const r = await step(id, "storyboard", { action: "generate" });
    const board = r.json.steps.storyboard.data.sections as { narrationSeconds: number; shots: Record<string, unknown>[] }[];
    for (const sec of board) {
      for (const shot of sec.shots) {
        expect(typeof shot.visual).toBe("string");
        expect(typeof shot.onScreenText).toBe("string");
        expect(shot.durationSec).toBeGreaterThanOrEqual(1);
        expect(["generated-image", "stock", "b-roll", "screen-capture", "talking-head"]).toContain(shot.assetType);
      }
      // R4 end to end: shots add up to the narration time
      expect(sec.shots.reduce((a, s) => a + (s.durationSec as number), 0)).toBe(sec.narrationSeconds);
    }
    const bad = structuredClone(r.json.steps.storyboard.data);
    bad.sections[0].shots[0].assetType = "drone";
    const rejected = await step(id, "storyboard", { action: "save", data: bad });
    expect(rejected.status).toBe(400);
    expect(await history(id, "storyboard")).toHaveLength(1);
  });

  it("R5: saving edits stores a new version and keeps the earlier ones", async () => {
    const id = await projectWithApprovedScript();
    const gen = await step(id, "storyboard", { action: "generate" });
    const edited = structuredClone(gen.json.steps.storyboard.data);
    edited.sections[0].shots[0].visual = "Edited by Joel";
    const save = await step(id, "storyboard", { action: "save", data: edited });
    expect(save.status).toBe(200);
    const h = await history(id, "storyboard");
    expect(h.map((v) => [v.version, v.source])).toEqual([[2, "edit"], [1, "ai"]]);
    expect(h[0].data.sections[0].shots[0].visual).toBe("Edited by Joel");
    expect(h[1].data.sections[0].shots[0].visual).not.toBe("Edited by Joel");
  });

  it("R6: refuses to approve while a section has no shot and names that section", async () => {
    const id = await projectWithApprovedScript();
    const gen = await step(id, "storyboard", { action: "generate" });
    const edited = structuredClone(gen.json.steps.storyboard.data);
    edited.sections[2].shots = [];
    await step(id, "storyboard", { action: "save", data: edited });
    const r = await step(id, "storyboard", { action: "approve" });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain(`"${edited.sections[2].beatTitle}"`);
    expect(r.json.error).toContain("section 3");
    edited.sections[2].shots = gen.json.steps.storyboard.data.sections[2].shots;
    await step(id, "storyboard", { action: "save", data: edited });
    expect((await step(id, "storyboard", { action: "approve" })).status).toBe(200);
  });

  it("R7: marks the storyboard out of date when the script is approved again", async () => {
    const id = await projectWithApprovedScript();
    await step(id, "storyboard", { action: "generate" });
    const ok = await step(id, "storyboard", { action: "approve" });
    expect(ok.json.steps.storyboard.stale).toBe(false);
    await sleep(5);
    await step(id, "script", { action: "unapprove" });
    const re = await step(id, "script", { action: "approve" });
    expect(re.json.steps.storyboard.stale).toBe(true);
  });

  it("R8: a failing model keeps the last saved storyboard and returns a clear error", async () => {
    const id = await projectWithApprovedScript();
    await step(id, "storyboard", { action: "generate" });
    const before = await history(id, "storyboard");
    await setSettings({ ...allMock, storyboard: { provider: "ollama", model: "qwen3.5:4b" } });
    try {
      const r = await step(id, "storyboard", { action: "generate" });
      expect(r.status).toBe(400);
      expect(r.json.error).toMatch(/Ollama|model/i);
    } finally {
      await setSettings(allMock);
    }
    expect(await history(id, "storyboard")).toEqual(before);
    expect((await step(id, "storyboard", { action: "generate" })).status).toBe(200); // retry works
  });

  it("R9: the storyboard model and instructions are saved in Settings like the other steps", async () => {
    const before = await (await getSettings()).json();
    expect(before.settings.models.storyboard).toBeDefined();
    expect(typeof before.defaults.storyboard).toBe("string");
    const custom = { provider: "mock", model: "mock-custom" };
    const r = await setSettings({ ...allMock, storyboard: custom }, { storyboard: "My storyboard rules" });
    expect(r.status).toBe(200);
    const after = await (await getSettings()).json();
    expect(after.settings.models.storyboard).toEqual(custom);
    expect(after.settings.prompts.storyboard).toBe("My storyboard rules");
    await setSettings(allMock);
  });
});
