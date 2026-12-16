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

  it("R1: refuses everything again once an approved script is reopened, and writes nothing", async () => {
    const id = await projectWithApprovedScript();
    await step(id, "storyboard", { action: "generate" });
    const before = await history(id, "storyboard");
    await step(id, "script", { action: "unapprove" });
    const gen = await step(id, "storyboard", { action: "generate" });
    const save = await step(id, "storyboard", { action: "save", data: before[0].data });
    const approve = await step(id, "storyboard", { action: "approve" });
    expect(gen.status).toBe(400);
    expect(gen.json.error).toBe("Approve the previous step first.");
    for (const r of [save, approve]) {
      expect(r.status).toBe(400);
      expect(r.json.error).toContain("Approve the script first");
    }
    expect(await history(id, "storyboard")).toEqual(before);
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
    const scriptSections = (await history(id, "script"))[0].data.sections as { beatTitle: string; narration: string }[];
    const scriptByTitle = new Map(scriptSections.map((x) => [x.beatTitle, x.narration]));
    const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
    const board = r.json.steps.storyboard.data.sections as { beatTitle: string; narrationSeconds: number; shots: Record<string, unknown>[] }[];
    for (const sec of board) {
      for (const shot of sec.shots) {
        expect(typeof shot.visual).toBe("string");
        expect(typeof shot.onScreenText).toBe("string");
        expect(shot.durationSec).toBeGreaterThanOrEqual(1);
        expect(["generated-image", "stock", "b-roll", "screen-capture", "talking-head"]).toContain(shot.assetType);
      }
      // R4: narration time is words at 150 words per minute
      expect(sec.narrationSeconds).toBe(Math.max(1, Math.round((words(scriptByTitle.get(sec.beatTitle)!) / 150) * 60)));
      // R4 end to end: shots add up to the narration time
      expect(sec.shots.reduce((a, s) => a + (s.durationSec as number), 0)).toBe(sec.narrationSeconds);
    }
    const bad = structuredClone(r.json.steps.storyboard.data);
    bad.sections[0].shots[0].assetType = "drone";
    const rejected = await step(id, "storyboard", { action: "save", data: bad });
    expect(rejected.status).toBe(400);
    const huge = structuredClone(r.json.steps.storyboard.data);
    huge.sections[0].shots[0].visual = "x".repeat(1001);
    expect((await step(id, "storyboard", { action: "save", data: huge })).status).toBe(400);
    const many = structuredClone(r.json.steps.storyboard.data);
    many.sections[0].shots = Array.from({ length: 21 }, () => many.sections[0].shots[0]);
    expect((await step(id, "storyboard", { action: "save", data: many })).status).toBe(400);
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

  it("R6: refuses to approve a storyboard with no sections or a missing section", async () => {
    const id = await projectWithApprovedScript();
    const gen = await step(id, "storyboard", { action: "generate" });
    await step(id, "storyboard", { action: "save", data: { sections: [] } });
    const none = await step(id, "storyboard", { action: "approve" });
    expect(none.status).toBe(400);
    expect(none.json.error).toContain("section 1");
    const dropped = structuredClone(gen.json.steps.storyboard.data);
    const [gone] = dropped.sections.splice(3, 1);
    await step(id, "storyboard", { action: "save", data: dropped });
    const r = await step(id, "storyboard", { action: "approve" });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("section 4");
    expect(r.json.error).toContain(`"${gone.beatTitle}"`);
  });

  it("R6: refuses to approve when the script changed and a section no longer matches", async () => {
    const id = await projectWithApprovedScript();
    const gen = await step(id, "storyboard", { action: "generate" });
    const script = structuredClone((await history(id, "script"))[0].data);
    script.sections[1].beatTitle = "Renamed beat";
    await step(id, "script", { action: "unapprove" });
    await step(id, "script", { action: "save", data: script });
    await step(id, "script", { action: "approve" });
    const r = await step(id, "storyboard", { action: "approve" });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain('section 2 "Renamed beat" does not match the script');
    expect(gen.status).toBe(200);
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
      expect(r.json.error).toContain("Ollama (qwen3.5:4b) failed");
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
