import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { CONFIRM_SKETCH_FINAL } from "@/lib/assets/messages";
import { animate, assets, exportAction, history, projectWithAssets, uploadRaw, voiceover } from "./helpers";

const ENV_PATH = `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin`;
const size = (file: string) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { env: { ...process.env, PATH: ENV_PATH } }).toString().trim();
const mediaRow = (id: string) => db.select().from(schema.media).all().find((m) => m.id === id)!;
const shotOf = async (id: string, code: string) => (await history(id, "assets"))[0].data.shots.find((s: { code: string }) => s.code === code);
const png = { name: "final.png", type: "image/png", body: Buffer.from("89504e470d0a1a0a", "hex") };

/** A project whose first `n` shots have a (mock) sketch; S01-02 is an animated template when asked. */
async function withSketches(n: number, template = false) {
  const id = await projectWithAssets(template ? (board) => { board.sections[0].shots[1].assetType = "animated-template"; } : undefined);
  const codes = (await assets(id, { action: "scan" })).json.checklist as string[];
  const drawable = codes.filter((c) => !(template && c === "S01-02")).slice(0, n);
  for (const c of drawable) {
    const r = await assets(id, { action: "sketch", code: c });
    expect(r.status, r.json.error).toBe(200);
  }
  return { id, codes, drawable };
}

describe("008 Use sketch as final", () => {
  it("R1, R5: saves the sketch as the shot's final, a 1920x1080 PNG of its own; a new sketch later leaves the final as it is", async () => {
    const { id } = await withSketches(1);
    const before = await shotOf(id, "S01-01");
    const r = await assets(id, { action: "sketch-final", code: "S01-01" });
    expect(r.status, r.json.error).toBe(200);
    const shot = await shotOf(id, "S01-01");
    expect(shot.finalId).toBeTruthy();
    expect(shot.finalId).not.toBe(shot.sketchId);
    const row = mediaRow(shot.finalId);
    expect(row).toMatchObject({ role: "final", source: "sketch", kind: "image", mime: "image/png", ref: "S01-01" });
    expect(size(path.join(projectDir(id), row.path))).toBe("1920,1080");
    expect(r.json.checklist).not.toContain("S01-01");
    expect(r.json.media[shot.finalId].source).toBe("sketch");
    expect(shot.finalLinkedAt).toBe(before.finalLinkedAt); // a real final dropped later still wins

    await assets(id, { action: "sketch", code: "S01-01" }); // redraw the sketch
    const after = await shotOf(id, "S01-01");
    expect(after.sketchId).not.toBe(shot.sketchId);
    expect(after.finalId).toBe(shot.finalId);
    expect(fs.existsSync(path.join(projectDir(id), row.path))).toBe(true);
  });

  it("R2: replacing an uploaded final needs a confirmation; with it, the sketch replaces the final", async () => {
    const { id } = await withSketches(1);
    expect((await uploadRaw(id, png, "S01-01")).status).toBe(200);
    const uploaded = (await shotOf(id, "S01-01")).finalId;
    const refused = await assets(id, { action: "sketch-final", code: "S01-01" });
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe(CONFIRM_SKETCH_FINAL);
    expect((await shotOf(id, "S01-01")).finalId).toBe(uploaded);
    const ok = await assets(id, { action: "sketch-final", code: "S01-01", replace: true });
    expect(ok.status, ok.json.error).toBe(200);
    expect(mediaRow((await shotOf(id, "S01-01")).finalId).source).toBe("sketch");
  });

  it("R3, R4: all missing finals: shots with a sketch get it, shots with a final are kept, shots without a sketch are named", async () => {
    const { id, codes } = await withSketches(3);
    expect((await uploadRaw(id, png, "S01-02")).status).toBe(200); // has a sketch and a final: kept
    const uploaded = (await shotOf(id, "S01-02")).finalId;
    const r = await assets(id, { action: "sketch-finals" });
    expect(r.status, r.json.error).toBe(200);
    expect(r.json.sketchFinals.done).toEqual([codes[0], codes[2]]);
    expect(r.json.sketchFinals.skipped).toEqual(codes.slice(3));
    expect(r.json.sketchFinals.failed).toEqual([]);
    expect((await shotOf(id, "S01-02")).finalId).toBe(uploaded);
    expect(r.json.checklist).toEqual(codes.slice(3));
  });

  it("R8: an animated template is not given its sketch", async () => {
    const { id } = await withSketches(2, true);
    expect((await assets(id, { action: "sketch-final", code: "S01-02" })).json.error).toContain("animated template");
    const r = await assets(id, { action: "sketch-finals" });
    expect(r.json.sketchFinals.done).not.toContain("S01-02");
    expect(r.json.sketchFinals.skipped).not.toContain("S01-02");
  });

  it("R9: refused while the visual assets are approved", async () => {
    const { id, codes } = await withSketches(1);
    for (const c of codes) if (c !== "S01-01") expect((await uploadRaw(id, png, c)).status).toBe(200);
    await assets(id, { action: "sketch-final", code: "S01-01" });
    expect((await assets(id, { action: "approve" })).status).toBe(200);
    for (const body of [{ action: "sketch-final", code: "S01-01", replace: true }, { action: "sketch-finals" }]) {
      expect((await assets(id, body)).json.error).toContain("reopen them to change a final");
    }
  });

  it("R7 (review F107): the package report names the shots whose final is the sketch, also when an Animate clip of it is used", async () => {
    const { id, codes } = await withSketches(2);
    await assets(id, { action: "sketch-finals" });
    for (const c of codes.slice(2)) expect((await uploadRaw(id, png, c)).status).toBe(200);
    expect((await assets(id, { action: "approve" })).status).toBe(200);
    const started = await voiceover(id, { action: "start" });
    for (const s of started.json.steps.voiceover.data.sections as { index: number }[]) await voiceover(id, { action: "generate", section: s.index });
    expect((await voiceover(id, { action: "approve" })).status).toBe(200);
    // the first sketch shot gets a camera move: the package places its clip, but its final is still the sketch
    await animate(id, { action: "start" });
    await animate(id, { action: "save", edits: [{ code: codes[0], preset: "push-in" }] });
    const r = await animate(id, { action: "render", code: codes[0] });
    expect(r.status, r.json.error).toBe(200);
    expect((await animate(id, { action: "approve" })).status).toBe(200);
    const ex = await exportAction(id, "export");
    expect(ex.status, ex.json.error).toBe(200);
    expect(fs.readdirSync(path.join(ex.json.folder, "media"))).toContain(`${codes[0]}.mov`);
    const line = (ex.json.report as string[]).find((l) => l.includes("pencil sketch"));
    expect(line).toBe(`${codes[0]}, ${codes[1]}: the final is the pencil sketch; replace it with a real final where you want one.`);
    expect(fs.readFileSync(path.join(ex.json.folder, "report.txt"), "utf8")).toContain("the final is the pencil sketch");
  }, 300_000);

  it("review F109, F111: a sketch whose file is missing is named and the rest are filled, in one new version", async () => {
    const { id, codes } = await withSketches(3);
    const broken = await shotOf(id, codes[1]);
    fs.rmSync(path.join(projectDir(id), mediaRow(broken.sketchId).path));
    const versions = (await history(id, "assets")).length;
    const r = await assets(id, { action: "sketch-finals" });
    expect(r.status, r.json.error).toBe(200);
    expect(r.json.sketchFinals.done).toEqual([codes[0], codes[2]]);
    expect(r.json.sketchFinals.failed).toEqual([{ code: codes[1], reason: `The sketch of ${codes[1]} is missing: draw it again.` }]);
    expect((await history(id, "assets")).length).toBe(versions + 1);
  });

  it("review F110: refused from another site", async () => {
    const { id } = await withSketches(1);
    const { POST } = await import("@/app/api/projects/[id]/assets/route");
    for (const body of [{ action: "sketch-final", code: "S01-01", replace: true }, { action: "sketch-finals" }]) {
      const res = await POST(new Request("http://localhost:3000/api", { method: "POST", headers: { origin: "https://evil.example", host: "localhost:3000" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) } as never);
      expect(res.status, body.action).toBe(403);
    }
    expect((await shotOf(id, "S01-01")).finalId).toBeUndefined();
  });

  it("CA1: Back to sketch removes only a sketch final (and its file); a real final is refused", async () => {
    const { id } = await withSketches(2);
    await assets(id, { action: "sketch-final", code: "S01-01" });
    const final = (await shotOf(id, "S01-01")).finalId;
    const file = path.join(projectDir(id), mediaRow(final).path);
    const r = await assets(id, { action: "sketch-final-undo", code: "S01-01" });
    expect(r.status, r.json.error).toBe(200);
    expect((await shotOf(id, "S01-01")).finalId).toBeUndefined();
    expect(r.json.checklist).toContain("S01-01");
    expect(fs.existsSync(file)).toBe(false);
    expect((await uploadRaw(id, png, "S01-02")).status).toBe(200);
    expect((await assets(id, { action: "sketch-final-undo", code: "S01-02" })).json.error).toContain("is not its sketch");
  });
});
