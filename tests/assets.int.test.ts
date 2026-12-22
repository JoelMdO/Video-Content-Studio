import { describe, expect, it } from "vitest";
import { POST as assetsPost } from "@/app/api/projects/[id]/assets/route";
import { history, projectWithApprovedScript, step } from "./helpers";

export async function assets(id: string, body: unknown) {
  const res = await assetsPost(new Request("http://test/api", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

describe("assets step", () => {
  it("R1: refuses every asset action while the storyboard is not approved", async () => {
    const id = await projectWithApprovedScript();
    await step(id, "storyboard", { action: "generate" }); // generated but not approved
    for (const body of [{ action: "start" }, { action: "approve" }, { action: "unapprove" }]) {
      const r = await assets(id, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error).toContain("Approve the storyboard first");
    }
    const viaSteps = await step(id, "assets", { action: "approve" });
    expect(viaSteps.status).toBe(400);
    expect(await history(id, "assets")).toHaveLength(0);
    // approved, then reopened: refused again
    await step(id, "storyboard", { action: "approve" });
    expect((await assets(id, { action: "start" })).status).toBe(200);
    await step(id, "storyboard", { action: "unapprove" });
    const again = await assets(id, { action: "start" });
    expect(again.status).toBe(400);
    expect(await history(id, "assets")).toHaveLength(1);
  });

  it("R3: gives every shot of the approved storyboard a code from its section and shot number", async () => {
    const id = await projectWithApprovedScript();
    await step(id, "storyboard", { action: "generate" });
    await step(id, "storyboard", { action: "approve" });
    const r = await assets(id, { action: "start" });
    expect(r.status).toBe(200);
    const board = (await history(id, "storyboard"))[0].data.sections as { shots: { visual: string; assetType: string }[] }[];
    const shots = r.json.steps.assets.data.shots as { code: string; sectionIndex: number; shotIndex: number; assetType: string; visual: string }[];
    expect(shots).toHaveLength(board.reduce((n, s) => n + s.shots.length, 0));
    expect(shots[0]).toMatchObject({ code: "S01-01", sectionIndex: 0, shotIndex: 0, assetType: board[0].shots[0].assetType, visual: board[0].shots[0].visual });
    expect(shots[1].code).toBe("S01-02");
    expect(shots[2].code).toBe("S02-01");
    expect(new Set(shots.map((s) => s.code)).size).toBe(shots.length);
    expect(r.json.steps.assets.status).toBe("draft");
  });
});
