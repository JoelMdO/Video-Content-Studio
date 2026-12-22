import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { assets, history, projectWithAssets } from "./helpers";

describe("animated template render", () => {
  it("R8: renders a 1 s ProRes 4444 clip with alpha from the shot's text (real Remotion render, checked with ffprobe)", async () => {
    const id = await projectWithAssets((board) => {
      Object.assign(board.sections[0].shots[0], { assetType: "animated-template", durationSec: 1, onScreenText: "70% booked" });
    });
    const started = Date.now();
    const r = await assets(id, { action: "render", code: "S01-01", template: { name: "stat", fields: { value: "70%", label: "of slots are booked" } } });
    const seconds = (Date.now() - started) / 1000;
    expect(r.json.error).toBeUndefined();
    expect(seconds).toBeLessThan(250);
    expect(r.status).toBe(200);
    expect(r.json.checklist).not.toContain("S01-01");

    const shot = (await history(id, "assets"))[0].data.shots[0];
    expect(shot.renderId).toBeTruthy();
    expect(shot.template).toEqual({ name: "stat", fields: { value: "70%", label: "of slots are booked" } });
    const row = db.select().from(schema.media).all().find((m) => m.id === shot.renderId)!;
    expect(row).toMatchObject({ role: "render", kind: "video", source: "render", ref: "S01-01", model: "remotion:stat" });

    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,profile,pix_fmt,width,height,r_frame_rate,nb_frames:format=duration", "-of", "json", path.join(projectDir(id), row.path)], { env: { ...process.env, PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` } }).toString());
    const v = probe.streams[0];
    expect(v.codec_name).toBe("prores");
    expect(v.profile).toMatch(/4444/);
    expect(v.pix_fmt).toMatch(/^yuva/);
    expect([v.width, v.height]).toEqual([1920, 1080]);
    expect(Number(probe.format.duration)).toBeGreaterThan(0.9);
    expect(Number(probe.format.duration)).toBeLessThan(1.15);

    // real transparency: in a frame of the clip the corner is see-through and the panel in the middle is not
    const env = { ...process.env, PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` };
    const rgba = execFileSync("ffmpeg", ["-v", "error", "-ss", "0.7", "-i", path.join(projectDir(id), row.path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { env, maxBuffer: 64 * 1024 * 1024 });
    expect(rgba.length).toBe(1920 * 1080 * 4);
    expect(rgba[3]).toBe(0); // top-left corner: alpha 0
    expect(rgba[(540 * 1920 + 960) * 4 + 3]).toBeGreaterThan(200); // centre: the panel is opaque

    // a bad template or a non-template shot is refused and the earlier render stays
    expect((await assets(id, { action: "render", code: "S01-01", template: { name: "stat", fields: { value: "" } } })).status).toBe(400);
    expect((await assets(id, { action: "render", code: "S01-02", template: { name: "stat", fields: { value: "1", label: "x" } } })).json.error).toMatch(/not an animated template/);
    expect((await history(id, "assets"))[0].data.shots[0].renderId).toBe(shot.renderId);
  }, 300_000);
});
