import { describe, expect, it } from "vitest";
import { runGenerateAll, shotsMissingPrompt, shotsToDraw } from "@/components/useGenerateAll";
import type { AssetShot } from "@/lib/pipeline";
import { db, schema } from "@/lib/db";
import { assets, history, projectWithAssets, setSettings, uploadRaw } from "./helpers";

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const mock = { provider: "mock", model: "mock" };
const allMock = { narrative: mock, beats: mock, hooks: mock, script: mock, storyboard: mock, brief: mock };
const shotsOf = async (id: string): Promise<AssetShot[]> => (await history(id, "assets"))[0].data.shots;

describe("005 Draw remaining sketches", () => {
  it("R1 + R2 + R7: draws, in board order, only the shots with a prompt and no sketch, final or clip; names the shots without a prompt", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets((board) => { board.sections[0].shots[1].assetType = "animated-template"; });
    const codes = (await shotsOf(id)).map((s) => s.code);
    expect(codes.length).toBeGreaterThanOrEqual(6);
    const [sketched, template, uploaded, noPrompt, ...rest] = codes;
    // one already sketched, one template, one with an uploaded final, one without a prompt, the rest with a prompt
    for (const code of [sketched, uploaded, ...rest]) {
      expect((await assets(id, { action: "save", edits: [{ code, sketchPrompt: `a pilot hand on the throttle, ${code}` }] })).status).toBe(200);
    }
    expect((await assets(id, { action: "sketch", code: sketched })).status).toBe(200);
    expect((await uploadRaw(id, { name: "final.png", type: "image/png", body: PNG }, uploaded)).status).toBe(200);
    const before = await shotsOf(id);
    const sketchBefore = before.find((s) => s.code === sketched)!.sketchId;

    const todo = shotsToDraw(before);
    expect(todo).toEqual(rest);
    expect(shotsMissingPrompt(before)).toEqual([noPrompt]);
    expect(todo).not.toContain(template);

    const order: string[] = [];
    const result = await runGenerateAll(todo, {
      generate: async (code) => {
        const r = await assets(id, { action: "sketch", code });
        if (r.status !== 200) throw new Error(r.json.error);
      },
      shouldStop: () => false,
      onStart: (code) => order.push(code),
    });
    expect(result).toEqual({ done: rest.length, failed: [], stoppedEarly: false });
    expect(order).toEqual(rest);

    const after = await shotsOf(id);
    for (const code of rest) {
      const shot = after.find((s) => s.code === code)!;
      expect(shot.sketchId).toBeTruthy();
      // R7: drawn from the saved prompt
      const row = db.select().from(schema.media).all().find((m) => m.id === shot.sketchId)!;
      expect(row.prompt).toContain(`a pilot hand on the throttle, ${code}`);
    }
    expect(after.find((s) => s.code === sketched)!.sketchId).toBe(sketchBefore); // never redrawn
    expect(after.find((s) => s.code === noPrompt)!.sketchId).toBeUndefined();
    expect(after.find((s) => s.code === template)!.sketchId).toBeUndefined();
    expect(after.find((s) => s.code === uploaded)!.sketchId).toBeUndefined();
    expect(shotsToDraw(after)).toEqual([]); // nothing left: the button says so
  });
});

// R4 (Stop) and R5 (two failures in a row) use the shared runner, tested in src/components/useGenerateAll.test.ts;
// the board wiring (card Stop ends the run) is checked in e2e/assets.spec.ts.
