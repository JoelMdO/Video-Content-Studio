import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { DEPTH_NODE } from "@/lib/assets/comfy";
import { buildAnimate, clipKeyOf, entryStates } from "@/lib/animate/rules";
import type { AssetShot } from "@/lib/pipeline";
import { animate, exportAction, history, projectWithApprovedAssets, projectWithApprovedVoiceover, uploadRaw, voiceover } from "./helpers";

const ENV_PATH = `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "animate-test-"));

/** A real image (or video) made with ffmpeg's test source. */
function fixture(name: string, filter = "testsrc=size=320x180:rate=30:duration=1") {
  const out = path.join(tmp, name);
  const one = name.endsWith(".png") ? ["-frames:v", "1"] : ["-pix_fmt", "yuv420p"];
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", filter, ...one, out], { env: { ...process.env, PATH: ENV_PATH } });
  return out;
}
const png = (name: string) => ({ name, type: "image/png", body: fs.readFileSync(fixture(name)) });
const probe = (file: string) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,profile,pix_fmt,width,height,r_frame_rate,nb_frames:format=duration", "-of", "json", file], { env: { ...process.env, PATH: ENV_PATH } }).toString());
/** Mean brightness (0-255) of one frame of a clip: a clip that lost its still would be black. */
const brightness = (file: string, at = 0.5) => {
  const rgb = execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=64:36", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { env: { ...process.env, PATH: ENV_PATH } });
  return rgb.reduce((t, x) => t + x, 0) / rgb.length;
};
const mediaRow = (id: string) => db.select().from(schema.media).all().find((m) => m.id === id)!;
const latest = async (id: string) => (await history(id, "animate"))[0];

const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ["AI_PROVIDER", "COMFYUI_URL"]) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
});

/** A fake ComfyUI that knows (or not) the depth node and returns a grey depth map. Records what it was sent. */
async function fakeComfy({ depthNode = true, depth = "color=c=gray:size=320x180" } = {}) {
  const depthPng = fs.readFileSync(fixture(`depth-${depth.replace(/\W+/g, "-")}.png`, depth));
  const seen: { uploads: number; workflow?: Record<string, { class_type: string; inputs: Record<string, unknown> }> } = { uploads: 0 };
  const server = http.createServer((req, res) => {
    const url = req.url ?? "";
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const json = (o: unknown) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
      if (url === `/object_info/${DEPTH_NODE}`) return json(depthNode ? { [DEPTH_NODE]: { input: {} } } : {});
      if (url === "/upload/image") { seen.uploads++; return json({ name: "studio-upload.png", subfolder: "", type: "input" }); }
      if (url === "/prompt") { seen.workflow = JSON.parse(body).prompt; return json({ prompt_id: "job-1" }); }
      if (url === "/history/job-1") return json({ "job-1": { status: { status_str: "success", completed: true }, outputs: { "4": { images: [{ filename: "d.png", subfolder: "", type: "output" }] } } } });
      if (url.startsWith("/view")) { res.writeHead(200, { "Content-Type": "image/png", "Content-Length": depthPng.length }); return res.end(depthPng); }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.AI_PROVIDER = "ollama"; // images are not mocked: the fake ComfyUI is called
  process.env.COMFYUI_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const restore = () => {
    for (const k of ["AI_PROVIDER", "COMFYUI_URL"]) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
  };
  return { seen, close: () => new Promise((r) => { restore(); server.close(r); }) };
}

describe("006 Animate gates and entries", () => {
  it("R1: refuses every Animate action until the voiceover is approved, naming the step", async () => {
    const id = await projectWithApprovedAssets();
    for (const body of [{ action: "start" }, { action: "save", edits: [] }, { action: "depth", code: "S01-01" }, { action: "render", code: "S01-01" }, { action: "approve" }]) {
      const r = await animate(id, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error).toContain("Approve the voiceover first");
    }
  });

  it("R1: refuses Animate while the visual assets are reopened", async () => {
    const id = await projectWithApprovedVoiceover();
    expect((await animate(id, { action: "start" })).status).toBe(200);
    const { POST } = await import("@/app/api/projects/[id]/assets/route");
    await POST(new Request("http://test/api", { method: "POST", body: JSON.stringify({ action: "unapprove" }) }), { params: Promise.resolve({ id }) } as never);
    for (const body of [{ action: "start" }, { action: "render", code: "S01-01" }, { action: "approve" }]) {
      expect((await animate(id, body)).json.error, JSON.stringify(body)).toContain("Approve the visual assets first");
    }
  });

  it("depth maps and renders are refused from another site (they keep the Mac busy)", async () => {
    const id = await projectWithApprovedVoiceover();
    await animate(id, { action: "start" });
    const { POST } = await import("@/app/api/projects/[id]/animate/route");
    const res = await POST(new Request("http://localhost:3000/api", { method: "POST", headers: { origin: "https://evil.example", host: "localhost:3000" }, body: JSON.stringify({ action: "render", code: "S01-01" }) }), { params: Promise.resolve({ id }) } as never);
    expect(res.status).toBe(403);
  });

  it("R2: one entry per still shot, all on 'none'; a video final is listed as already moving", async () => {
    const clip = { name: "clip.mp4", type: "video/mp4", body: fs.readFileSync(fixture("clip.mp4")) };
    const id = await projectWithApprovedVoiceover({ "S01-02": clip });
    const r = await animate(id, { action: "start" });
    expect(r.status, r.json.error).toBe(200);
    const data = r.json.steps.animate.data;
    expect(data.moving).toEqual(["S01-02"]);
    expect(data.shots.map((e: { code: string }) => e.code)).not.toContain("S01-02");
    expect(data.shots.length).toBeGreaterThanOrEqual(5);
    for (const e of data.shots) expect(e).toMatchObject({ preset: "none", intensity: "subtle", focus: { x: 0.5, y: 0.5 } });
    expect(r.json.steps.animate.stale).toBe(false);
  });

  it("R8 (rules): a clip is stale when its still, its length or its move changed; settings and depth of unchanged shots are kept", () => {
    const shot = { code: "S01-01", durationSec: 4, finalId: "still-1", sectionIndex: 0, shotIndex: 0 } as AssetShot;
    const media = { "still-1": { createdAt: 1, kind: "image" }, "still-2": { createdAt: 2, kind: "image" } };
    const first = buildAnimate([shot], media);
    const e = { ...first.shots[0], preset: "push-in" as const, depthId: "d", depthFor: "still-1", clipId: "c", clipKey: "" };
    e.clipKey = clipKeyOf(e, 150);
    const anim = { shots: [e], moving: [] };
    expect(entryStates(anim, [shot], media, { "S01-01": 4 })["S01-01"]).toEqual({ frames: 150, slotFrames: 120, clipFresh: true, hasDepth: true, stillChanged: false });
    expect(entryStates(anim, [shot], media, { "S01-01": 4.5 })["S01-01"].clipFresh).toBe(false); // the voiceover refit it
    expect(entryStates({ ...anim, shots: [{ ...e, intensity: "strong" }] }, [shot], media, { "S01-01": 4 })["S01-01"].clipFresh).toBe(false);
    const replaced = { ...shot, finalId: "still-2" };
    expect(entryStates(anim, [replaced], media, { "S01-01": 4 })["S01-01"].stillChanged).toBe(true);
    const rebuilt = buildAnimate([replaced], media, anim).shots[0];
    expect(rebuilt).toMatchObject({ stillId: "still-2", preset: "push-in", clipId: "c" });
    expect(rebuilt.depthId).toBeUndefined(); // a depth map of the old still is not reused
    expect(entryStates({ shots: [rebuilt], moving: [] }, [replaced], media, { "S01-01": 4 })["S01-01"].clipFresh).toBe(false);
  });

  it("R9: approval names the shots with a move and no clip; a shot on 'none' needs nothing; approved moves cannot be changed", async () => {
    const id = await projectWithApprovedVoiceover();
    await animate(id, { action: "start" });
    expect((await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "pan-left" }, { code: "S02-01", preset: "orbit", intensity: "medium", focus: { x: 0.2, y: 0.7 } }] })).status).toBe(200);
    const refused = await animate(id, { action: "approve" });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toContain("2 shots have a move but no up-to-date clip: S01-01, S02-01");
    const saved = (await latest(id)).data.shots.find((e: { code: string }) => e.code === "S02-01");
    expect(saved).toMatchObject({ preset: "orbit", intensity: "medium", focus: { x: 0.2, y: 0.7 } });
    expect((await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "none" }, { code: "S02-01", preset: "none" }] })).status).toBe(200);
    const ok = await animate(id, { action: "approve" });
    expect(ok.status, ok.json.error).toBe(200);
    expect(ok.json.steps.animate.status).toBe("approved");
    expect((await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "push-in" }] })).json.error).toContain("reopen it");
    expect((await animate(id, { action: "save", edits: [{ code: "S99-01", preset: "push-in" }] })).status).toBe(400);
  });
});

describe("006 depth maps", () => {
  it("R4: makes the depth map of the still with ComfyUI (Depth Anything V2) and stores it as a mask with alpha", async () => {
    const id = await projectWithApprovedVoiceover({ "S01-01": png("still.png") });
    await animate(id, { action: "start" });
    await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "parallax" }] });
    const comfy = await fakeComfy();
    try {
      const r = await animate(id, { action: "depth", code: "S01-01" });
      expect(r.status, r.json.error).toBe(200);
      expect(comfy.seen.uploads).toBe(1);
      const nodes = Object.values(comfy.seen.workflow!);
      expect(nodes.find((n) => n.class_type === "LoadImage")?.inputs.image).toBe("studio-upload.png");
      expect(nodes.some((n) => n.class_type === DEPTH_NODE)).toBe(true);
      const e = (await latest(id)).data.shots.find((x: { code: string }) => x.code === "S01-01");
      expect(e.depthFor).toBe(e.stillId);
      const row = mediaRow(e.depthId);
      expect(row).toMatchObject({ role: "depth", kind: "image", ref: "S01-01", mime: "image/png" });
      const p = probe(path.join(projectDir(id), row.path)).streams[0];
      expect(p.pix_fmt).toMatch(/^rgba/); // a mask: the nearness is its alpha
      expect(r.json.states["S01-01"].hasDepth).toBe(true);
      // the depth move renders with its mask (real Remotion render)
      const rendered = await animate(id, { action: "render", code: "S01-01" });
      expect(rendered.status, rendered.json.error).toBe(200);
      const clip = (await latest(id)).data.shots.find((x: { code: string }) => x.code === "S01-01").clipId;
      expect(brightness(path.join(projectDir(id), mediaRow(clip).path))).toBeGreaterThan(30);
    } finally {
      await comfy.close();
    }
  }, 300_000);

  it("R5: without the depth node it says so and keeps the move; a move without depth still renders", async () => {
    const id = await projectWithApprovedVoiceover({ "S01-01": png("still2.png") });
    await animate(id, { action: "start" });
    await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "dolly-zoom" }] });
    const comfy = await fakeComfy({ depthNode: false });
    try {
      const r = await animate(id, { action: "depth", code: "S01-01" });
      expect(r.status).toBe(400);
      expect(r.json.error).toContain("depth model is not installed in ComfyUI");
      const rendered = await animate(id, { action: "render", code: "S01-01" }); // a depth move asks for the map first
      expect(rendered.json.error).toContain("depth model is not installed");
      expect((await latest(id)).data.shots.find((x: { code: string }) => x.code === "S01-01").preset).toBe("dolly-zoom");
    } finally {
      await comfy.close();
    }
  });
});

describe("006 render and export", () => {
  it("R7: renders a 1920x1080 ProRes 422 HQ clip at 30 fps lasting the fitted length plus 1 s; R8: a later change marks it stale; R10: the package uses it", async () => {
    const id = await projectWithApprovedVoiceover({ "S01-01": png("still3.png") });
    const fitted = (await history(id, "voiceover"))[0].data.fitted["S01-01"] as number;
    await animate(id, { action: "start" });
    await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "push-in", intensity: "medium", focus: { x: 0.4, y: 0.4 } }] });
    const r = await animate(id, { action: "render", code: "S01-01" });
    expect(r.status, r.json.error).toBe(200);
    const e = (await latest(id)).data.shots.find((x: { code: string }) => x.code === "S01-01");
    const row = mediaRow(e.clipId);
    expect(row).toMatchObject({ role: "motion", kind: "video", ref: "S01-01", model: "remotion:move:push-in" });
    const info = probe(path.join(projectDir(id), row.path));
    const v = info.streams[0];
    expect(v.codec_name).toBe("prores");
    expect(v.profile).toMatch(/HQ/i);
    expect([v.width, v.height]).toEqual([1920, 1080]);
    expect(v.r_frame_rate).toBe("30/1");
    expect(Number(v.nb_frames)).toBe(Math.round(fitted * 30) + 30);
    expect(r.json.states["S01-01"].clipFresh).toBe(true);
    expect(brightness(path.join(projectDir(id), row.path))).toBeGreaterThan(30); // the still is in the picture

    // R8: a different intensity makes the clip stale and blocks approval; going back makes it fresh again
    await animate(id, { action: "save", edits: [{ code: "S01-01", intensity: "strong" }] });
    expect((await animate(id, { action: "approve" })).json.error).toContain("S01-01");
    const back = await animate(id, { action: "save", edits: [{ code: "S01-01", intensity: "medium" }] });
    expect(back.json.states["S01-01"].clipFresh).toBe(true);

    // R10: the package takes the clip for S01-01 and the stills for the rest
    expect((await animate(id, { action: "approve" })).status).toBe(200);
    const ex = await exportAction(id, "export");
    expect(ex.status, ex.json.error).toBe(200);
    const files = fs.readdirSync(path.join(ex.json.folder, "media"));
    expect(files).toContain("S01-01.mov");
    expect(files).toContain("S02-01.png");
    const xml = fs.readFileSync(path.join(ex.json.folder, "timeline.fcpxml"), "utf8");
    expect(xml).toContain("S01-01.mov");

    // R8 end to end: a new final for S01-01 makes its clip stale after the rebuild, and approval waits for a new render
    const { POST: assetsPost } = await import("@/app/api/projects/[id]/assets/route");
    const assetsAct = (action: string) => assetsPost(new Request("http://test/api", { method: "POST", body: JSON.stringify({ action }) }), { params: Promise.resolve({ id }) } as never);
    expect((await animate(id, { action: "unapprove" })).status).toBe(200);
    await assetsAct("unapprove");
    expect((await uploadRaw(id, png("still4.png"), "S01-01")).status).toBe(200);
    expect((await assetsAct("approve")).status).toBe(200);
    await voiceover(id, { action: "unapprove" });
    expect((await voiceover(id, { action: "approve" })).status).toBe(200);
    expect((await animate(id, { action: "approve" })).json.error).toContain("Rebuild from assets");
    const rebuilt = await animate(id, { action: "start" });
    expect(rebuilt.json.states["S01-01"]).toMatchObject({ clipFresh: false, stillChanged: false });
    expect((await animate(id, { action: "approve" })).json.error).toContain("no up-to-date clip: S01-01");
  }, 300_000);

  it("R7: Stop during a render cancels it: no clip is stored or linked", async () => {
    const id = await projectWithApprovedVoiceover({ "S01-01": png("still5.png") });
    await animate(id, { action: "start" });
    await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "pan-right" }] });
    const motionRows = () => db.select().from(schema.media).all().filter((m) => m.projectId === id && m.role === "motion").length;
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 300);
    const r = await animate(id, { action: "render", code: "S01-01" }, ctrl.signal);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("Stopped: the clip of S01-01 was cancelled");
    expect((await latest(id)).data.shots.find((x: { code: string }) => x.code === "S01-01").clipId).toBeUndefined();
    expect(motionRows()).toBe(0);
    const already = new AbortController();
    already.abort();
    expect((await animate(id, { action: "render", code: "S01-01" }, already.signal)).json.error).toContain("Stopped");
  }, 120_000);

  it("R4 + R7: the depth mask really moves the near part (a black mask and a half-white mask give different pictures)", async () => {
    const lastFrame = async (depth: string) => {
      const id = await projectWithApprovedVoiceover({ "S01-01": png(`still-${depth.length}.png`) });
      await animate(id, { action: "start" });
      await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "parallax", intensity: "strong" }] });
      const comfy = await fakeComfy({ depth });
      try {
        const r = await animate(id, { action: "render", code: "S01-01" });
        expect(r.status, r.json.error).toBe(200);
      } finally {
        await comfy.close();
      }
      const clip = (await latest(id)).data.shots.find((x: { code: string }) => x.code === "S01-01").clipId;
      const file = path.join(projectDir(id), mediaRow(clip).path);
      return execFileSync("ffmpeg", ["-v", "error", "-sseof", "-0.1", "-i", file, "-frames:v", "1", "-vf", "scale=64:36", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { env: { ...process.env, PATH: ENV_PATH } });
    };
    const flat = await lastFrame("color=c=black:size=320x180");
    const near = await lastFrame("color=c=black:size=320x180,drawbox=x=0:y=0:w=160:h=180:color=white:t=fill");
    let diff = 0;
    for (let i = 0; i < flat.length; i++) diff += Math.abs(flat[i] - near[i]);
    expect(diff / flat.length).toBeGreaterThan(2);
  }, 300_000);
});
