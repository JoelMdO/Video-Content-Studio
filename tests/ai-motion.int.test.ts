import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { WAN_ENCODER, WAN_MODEL, WAN_VAE, WAN_WORKFLOW } from "@/lib/assets/comfy";
import { clipKeyOf } from "@/lib/animate/rules";
import { aiFramesAt30, framesToClip, writeFrames } from "@/lib/animate/motion-ai";
import { CONFIRM_REPLACE, VOICE_BUSY } from "@/lib/animate/messages";
import type { AnimateShot } from "@/lib/pipeline";
import { animate, exportAction, history, projectWithApprovedVoiceover } from "./helpers";

const ENV_PATH = `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-motion-test-"));
const ENV_KEYS = ["AI_PROVIDER", "COMFYUI_URL", "VOICE_ENGINE_URL"];
const savedEnv = { ...process.env };
const restoreEnv = () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
};
afterEach(restoreEnv);

function fixture(name: string, filter = "testsrc=size=320x180:rate=30:duration=1") {
  const out = path.join(tmp, name);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", filter, "-frames:v", "1", out], { env: { ...process.env, PATH: ENV_PATH } });
  return out;
}
const png = (name: string) => ({ name, type: "image/png", body: fs.readFileSync(fixture(name)) });
const probe = (file: string) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,profile,width,height,r_frame_rate,nb_frames", "-of", "json", file], { env: { ...process.env, PATH: ENV_PATH } }).toString()).streams[0];
const mediaRow = (id: string) => db.select().from(schema.media).all().find((m) => m.id === id)!;
const entry = async (id: string, code = "S01-01") => (await history(id, "animate"))[0].data.shots.find((x: { code: string }) => x.code === code);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Frame n of a clip, small and grey, as bytes. */
const frameAt = (file: string, n: number) => execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vf", `select=eq(n\\,${n}),scale=96:54`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { env: { ...process.env, PATH: ENV_PATH } });
const diff = (a: Buffer, b: Buffer) => a.reduce((t, x, i) => t + Math.abs(x - b[i]), 0) / a.length;
async function view(id: string) {
  const { GET } = await import("@/app/api/projects/[id]/animate/route");
  return (await GET(new Request("http://localhost:3000/api"), { params: Promise.resolve({ id }) } as never)).json();
}

/** A port nothing listens on, so the real voice engine of this Mac (if running) is never asked. */
async function closedPort() {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return `http://127.0.0.1:${port}`;
}

/** A websocket text frame (server to client: not masked). */
function wsFrame(text: string) {
  const payload = Buffer.from(text);
  const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]);
  return Buffer.concat([head, payload]);
}

/**
 * A fake ComfyUI for Wan: loaders list (or not) the model files, /prompt records the workflow, the websocket sends
 * progress, /history finishes after `runningPolls` polls (never when Infinity) with `frames` PNG frames.
 */
async function fakeWan({ files = [WAN_MODEL, WAN_ENCODER, WAN_VAE], gguf = true, runningPolls = 2, frames = 6 } = {}) {
  const frame = fs.readFileSync(fixture("frame.png", "testsrc=size=832x480"));
  const seen = { uploads: 0, polls: 0, cancelled: false, workflow: undefined as Record<string, { class_type: string; inputs: Record<string, unknown> }> | undefined, clientId: "" };
  const sockets = new Set<import("node:stream").Duplex>();
  const server = http.createServer((req, res) => {
    const url = req.url ?? "";
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const json = (o: unknown) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
      const loader = (node: string, field: string) => json({ [node]: { input: { required: { [field]: [files.filter((f) => f.endsWith(".gguf") === (node !== "VAELoader"))] } } } });
      if (url === "/object_info/UnetLoaderGGUF") return gguf ? loader("UnetLoaderGGUF", "unet_name") : json({});
      if (url === "/object_info/CLIPLoaderGGUF") return gguf ? loader("CLIPLoaderGGUF", "clip_name") : json({});
      if (url === "/object_info/VAELoader") return loader("VAELoader", "vae_name");
      if (url === "/upload/image") { seen.uploads++; return json({ name: "studio-motion-upload.png", subfolder: "", type: "input" }); }
      if (url === "/prompt") {
        const p = JSON.parse(body);
        seen.workflow = p.prompt;
        seen.clientId = p.client_id;
        json({ prompt_id: "wan-1" });
        // progress for another job is ignored; ours is shown
        for (const s of sockets) {
          s.write(wsFrame(JSON.stringify({ type: "progress", data: { value: 9, max: 9, prompt_id: "someone-else" } })));
          s.write(wsFrame(JSON.stringify({ type: "progress", data: { value: 3, max: 20, prompt_id: "wan-1" } })));
        }
        return;
      }
      if (url === "/history/wan-1") {
        seen.polls++;
        for (const s of sockets) s.write(wsFrame(JSON.stringify({ type: "progress", data: { value: 3, max: 20, prompt_id: "wan-1" } })));
        if (seen.polls <= runningPolls) return json({ "wan-1": { status: { status_str: "running", completed: false }, outputs: {} } });
        const images = Array.from({ length: frames }, (_, i) => ({ filename: `m_${i}.png`, subfolder: "", type: "output" }));
        return json({ "wan-1": { status: { status_str: "success", completed: true }, outputs: { "11": { images } } } });
      }
      if (url === "/queue" && req.method === "POST") { seen.cancelled = true; return json({}); }
      if (url === "/queue") return json({ queue_running: [[0, "wan-1"]] });
      if (url === "/interrupt") { seen.cancelled = true; return json({}); }
      if (url.startsWith("/view")) { res.writeHead(200, { "Content-Type": "image/png", "Content-Length": frame.length }); return res.end(frame); }
      res.writeHead(404).end();
    });
  });
  server.on("upgrade", (req, socket) => {
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.AI_PROVIDER = "ollama"; // images are not mocked: the fake ComfyUI is called
  process.env.COMFYUI_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.VOICE_ENGINE_URL = await closedPort();
  return {
    seen,
    close: () => new Promise((r) => { for (const s of sockets) s.destroy(); restoreEnv(); server.close(r); }),
  };
}

/** A project whose S01-01 is set to AI motion with a prompt (mock provider for the setup). */
async function aiShot(still: string) {
  const id = await projectWithApprovedVoiceover({ "S01-01": png(still) });
  await animate(id, { action: "start" });
  const r = await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "ai", motionPrompt: "the plane taxis slowly, slow push in" }] });
  expect(r.status, r.json.error).toBe(200);
  return id;
}

describe("007 AI motion: prompt and seed", () => {
  it("R2, R3: drafts the motion prompt, marks Joel's edits, and asks before replacing them", async () => {
    const id = await projectWithApprovedVoiceover({ "S01-01": png("p1.png") });
    await animate(id, { action: "start" });
    await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "ai" }] });
    const d = await animate(id, { action: "draft-motion", code: "S01-01" });
    expect(d.status, d.json.error).toBe(200);
    let e = await entry(id);
    expect(e.motionPrompt).toContain("mock motion for shot S01-01");
    expect(e.promptEdited).toBe(false);

    // a second draft over an AI draft needs no confirmation
    expect((await animate(id, { action: "draft-motion", code: "S01-01" })).status).toBe(200);

    await animate(id, { action: "save", edits: [{ code: "S01-01", motionPrompt: "my own words" }] });
    e = await entry(id);
    expect(e).toMatchObject({ motionPrompt: "my own words", promptEdited: true });
    const refused = await animate(id, { action: "draft-motion", code: "S01-01" });
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe(CONFIRM_REPLACE);
    expect((await entry(id)).motionPrompt).toBe("my own words");

    const replaced = await animate(id, { action: "draft-motion", code: "S01-01", replace: true });
    expect(replaced.status).toBe(200);
    expect((await entry(id))).toMatchObject({ promptEdited: false });
    expect((await entry(id)).motionPrompt).toContain("mock motion");
  });

  it("R11, R13 (rules): an AI clip is stale when its still, prompt, seed, length or the workflow change; intensity and focus do not count", () => {
    const e = { code: "S01-01", stillId: "a", preset: "ai", intensity: "subtle", focus: { x: 0.5, y: 0.5 }, motionPrompt: "turns", promptEdited: false, seed: 7 } as AnimateShot;
    const key = clipKeyOf(e, 120);
    expect(key).toContain(WAN_WORKFLOW);
    expect(clipKeyOf({ ...e, stillId: "b" }, 120)).not.toBe(key);
    expect(clipKeyOf({ ...e, motionPrompt: "waves" }, 120)).not.toBe(key);
    expect(clipKeyOf({ ...e, seed: 8 }, 120)).not.toBe(key);
    expect(clipKeyOf(e, 150)).not.toBe(key);
    expect(clipKeyOf({ ...e, intensity: "strong", focus: { x: 0.2, y: 0.8 } }, 120)).toBe(key);
    expect(clipKeyOf({ ...e, motionPrompt: " turns " }, 120)).toBe(key); // spaces around the prompt do not count
  });

  it("R13: New seed picks another seed; an AI motion shot is not rendered as a camera move", async () => {
    const id = await aiShot("p2.png");
    await animate(id, { action: "seed", code: "S01-01" });
    const first = (await entry(id)).seed;
    expect(Number.isInteger(first)).toBe(true);
    await animate(id, { action: "seed", code: "S01-01" });
    expect((await entry(id)).seed).not.toBe(first);
    expect((await animate(id, { action: "render", code: "S01-01" })).json.error).toContain("click Generate motion instead");
  });

  it("AI actions are refused from another site", async () => {
    const id = await aiShot("p3.png");
    const { POST } = await import("@/app/api/projects/[id]/animate/route");
    for (const action of ["generate-motion", "draft-motion", "ai-status"]) {
      const res = await POST(new Request("http://localhost:3000/api", { method: "POST", headers: { origin: "https://evil.example", host: "localhost:3000" }, body: JSON.stringify({ action, code: "S01-01" }) }), { params: Promise.resolve({ id }) } as never);
      expect(res.status, action).toBe(403);
    }
  });
});

describe("007 AI motion: generate", () => {
  it("R4-R6, R12: generates a 1920x1080 ProRes 422 HQ clip of the fitted length plus 1 s, a playable preview, and the package uses it", async () => {
    const id = await aiShot("g1.png");
    const fitted = (await history(id, "voiceover"))[0].data.fitted["S01-01"] as number;
    const r = await animate(id, { action: "generate-motion", code: "S01-01" });
    expect(r.status, r.json.error).toBe(200);
    const e = await entry(id);
    expect(Number.isInteger(e.seed)).toBe(true); // a seed is picked on the first generate
    const clip = mediaRow(e.clipId);
    expect(clip).toMatchObject({ role: "motion", kind: "video", ref: "S01-01", source: "ai", model: "mock" });
    expect(JSON.parse(clip.prompt!)).toEqual({ prompt: "the plane taxis slowly, slow push in", seed: e.seed });
    const v = probe(path.join(projectDir(id), clip.path));
    expect(v.codec_name).toBe("prores");
    expect(v.profile).toMatch(/HQ/i);
    expect([v.width, v.height]).toEqual([1920, 1080]);
    expect(v.r_frame_rate).toBe("30/1");
    expect(Number(v.nb_frames)).toBe(Math.round(fitted * 30) + 30); // 12 mock frames (15 at 30 fps), then the push in
    const preview = mediaRow(e.previewId);
    expect(preview).toMatchObject({ role: "motion-preview", mime: "video/mp4" });
    expect(probe(path.join(projectDir(id), preview.path)).codec_name).toBe("h264");
    expect(r.json.states["S01-01"].clipFresh).toBe(true);
    expect(r.json.aiJob).toBeNull();

    // R11: a new prompt makes the clip stale and blocks approval
    await animate(id, { action: "save", edits: [{ code: "S01-01", motionPrompt: "the plane turns" }] });
    expect((await animate(id, { action: "approve" })).json.error).toContain("S01-01");
    await animate(id, { action: "save", edits: [{ code: "S01-01", motionPrompt: "the plane taxis slowly, slow push in" }] });

    expect((await animate(id, { action: "approve" })).status).toBe(200);
    const ex = await exportAction(id, "export");
    expect(ex.status, ex.json.error).toBe(200);
    expect(fs.readdirSync(path.join(ex.json.folder, "media"))).toContain("S01-01.mov");
    expect(fs.readdirSync(path.join(ex.json.folder, "media")).some((f) => f.endsWith(".mp4"))).toBe(false); // the preview is never exported
  }, 120_000);

  it("refuses to generate without a motion prompt", async () => {
    const id = await projectWithApprovedVoiceover({ "S01-01": png("g2.png") });
    await animate(id, { action: "start" });
    await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "ai" }] });
    expect((await animate(id, { action: "generate-motion", code: "S01-01" })).json.error).toContain("has no motion prompt");
  });

  it("R4, R9: sends the still, prompt and seed to the Wan 2.2 workflow and shows the job's progress", async () => {
    const id = await aiShot("w1.png");
    await animate(id, { action: "seed", code: "S01-01" });
    const seed = (await entry(id)).seed;
    const comfy = await fakeWan({ runningPolls: 3 });
    try {
      const pending = animate(id, { action: "generate-motion", code: "S01-01" });
      pending.catch(() => {});
      let progress: unknown = null;
      for (let i = 0; i < 40 && !progress; i++) {
        await sleep(100);
        const v = await view(id);
        if (v.aiJob?.total) progress = v.aiJob;
      }
      const r = await pending; // first, so a failed check below never leaves the job running
      expect(progress).toMatchObject({ code: "S01-01", step: 3, total: 20, phase: "generating" });
      expect(r.status, r.json.error).toBe(200);
      const wf = comfy.seen.workflow!;
      const node = (type: string) => Object.values(wf).find((n) => n.class_type === type)!;
      expect(node("UnetLoaderGGUF").inputs.unet_name).toBe(WAN_MODEL);
      expect(node("CLIPLoaderGGUF").inputs).toMatchObject({ clip_name: WAN_ENCODER, type: "wan" });
      expect(node("VAELoader").inputs.vae_name).toBe(WAN_VAE);
      expect(node("LoadImage").inputs.image).toBe("studio-motion-upload.png");
      expect(node("KSampler").inputs.seed).toBe(seed);
      expect(Object.values(wf).some((n) => n.class_type === "CLIPTextEncode" && n.inputs.text === "the plane taxis slowly, slow push in")).toBe(true);
      expect(node("Wan22ImageToVideoLatent").inputs.start_image).toEqual(["7", 0]);
      expect(comfy.seen.uploads).toBe(1);
      expect(comfy.seen.clientId).toMatch(/^studio-/);
      const e = await entry(id);
      expect(mediaRow(e.clipId).model).toBe(`comfyui:${WAN_MODEL}`);
      expect(probe(path.join(projectDir(id), mediaRow(e.clipId).path)).width).toBe(1920);
    } finally {
      await comfy.close();
    }
  }, 120_000);

  it("R7: names what ComfyUI is missing and refuses to generate", async () => {
    const id = await aiShot("w2.png");
    let comfy = await fakeWan({ files: [WAN_ENCODER] });
    try {
      const s = await animate(id, { action: "ai-status" });
      expect(s.status, s.json.error).toBe(200);
      expect(s.json.aiStatus.missing.join(" ")).toContain(`${WAN_MODEL} in diffusion_models`);
      expect(s.json.aiStatus.missing.join(" ")).toContain(`${WAN_VAE} in vae`);
      expect(s.json.aiStatus.missing.join(" ")).toContain("is the SSD connected?");
      const g = await animate(id, { action: "generate-motion", code: "S01-01" });
      expect(g.json.error).toContain(WAN_MODEL);
      expect(comfy.seen.workflow).toBeUndefined();
    } finally {
      await comfy.close();
    }
    comfy = await fakeWan({ gguf: false });
    try {
      expect((await animate(id, { action: "ai-status" })).json.aiStatus.missing.join(" ")).toContain("ComfyUI-GGUF custom node");
    } finally {
      await comfy.close();
    }
  });

  it("R10: Stop cancels the job in ComfyUI and keeps the earlier clip", async () => {
    const id = await aiShot("s1.png");
    expect((await animate(id, { action: "generate-motion", code: "S01-01" })).status).toBe(200); // a first clip (mock)
    const before = await entry(id);
    await animate(id, { action: "seed", code: "S01-01" });
    const comfy = await fakeWan({ runningPolls: Infinity });
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 1500);
      const r = await animate(id, { action: "generate-motion", code: "S01-01" }, ctrl.signal);
      expect(r.status).toBe(400);
      expect(r.json.error).toContain("Stopped: the AI motion of S01-01 was cancelled");
      expect(comfy.seen.cancelled).toBe(true);
      const after = await entry(id);
      expect(after.clipId).toBe(before.clipId);
      expect(after.previewId).toBe(before.previewId);
      const motion = db.select().from(schema.media).all().filter((m) => m.projectId === id && m.role === "motion");
      expect(motion.length).toBe(1);
      // the next job can start: the one-at-a-time lock was released
      expect((await animate(id, { action: "generate-motion", code: "S01-01" }, AbortSignal.abort())).json.error).toContain("Stopped");
    } finally {
      await comfy.close();
    }
  }, 60_000);

  it("R8: refuses AI motion while the voice engine is running", async () => {
    const id = await aiShot("v1.png");
    const comfy = await fakeWan();
    const voice = http.createServer((req, res) => {
      if (req.url === "/health") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ ready: true, error: null })); }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => voice.listen(0, "127.0.0.1", r));
    process.env.VOICE_ENGINE_URL = `http://127.0.0.1:${(voice.address() as AddressInfo).port}`;
    try {
      const r = await animate(id, { action: "generate-motion", code: "S01-01" });
      expect(r.status).toBe(400);
      expect(r.json.error).toBe(VOICE_BUSY);
      expect(comfy.seen.workflow).toBeUndefined();
    } finally {
      await comfy.close();
      await new Promise((r) => voice.close(r));
    }
  });

  it("R10 (review F99): Stop while the clip is being built keeps the earlier clip", async () => {
    const id = await aiShot("s2.png");
    expect((await animate(id, { action: "generate-motion", code: "S01-01" })).status).toBe(200);
    const before = await entry(id);
    const ctrl = new AbortController();
    const pending = animate(id, { action: "generate-motion", code: "S01-01" }, ctrl.signal);
    let building = false;
    for (let i = 0; i < 200 && !building; i++) {
      await sleep(25);
      building = (await view(id)).aiJob?.phase === "building";
    }
    expect(building).toBe(true);
    ctrl.abort();
    const r = await pending;
    expect(r.json.error).toContain("Stopped: the AI motion of S01-01 was cancelled");
    const after = await entry(id);
    expect([after.clipId, after.previewId]).toEqual([before.clipId, before.previewId]);
    const rows = db.select().from(schema.media).all().filter((m) => m.projectId === id && (m.role === "motion" || m.role === "motion-preview"));
    expect(rows.length).toBe(2);
    expect((await view(id)).aiJob).toBeNull();
  }, 120_000);

  it("one job at a time (review F100, F101): two requests never both run, and a failure releases the lock", async () => {
    const id = await aiShot("l1.png");
    const [a, b] = await Promise.all([
      animate(id, { action: "generate-motion", code: "S01-01" }),
      animate(id, { action: "generate-motion", code: "S01-01" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    expect((a.status === 400 ? a : b).json.error).toContain("AI motion is already running for S01-01");

    // the still's file disappears: the job fails, and the next one is not refused as "already running"
    const still = mediaRow((await entry(id)).stillId);
    fs.rmSync(path.join(projectDir(id), still.path));
    for (let i = 0; i < 2; i++) {
      const r = await animate(id, { action: "generate-motion", code: "S01-01" });
      expect(r.json.error).toContain("The still of this shot is missing");
    }
  }, 120_000);

  it("review F103: a clip made while the shot's move changed is not kept", async () => {
    const id = await aiShot("c1.png");
    const comfy = await fakeWan({ runningPolls: 2 });
    try {
      const pending = animate(id, { action: "generate-motion", code: "S01-01" });
      await sleep(500);
      expect((await animate(id, { action: "save", edits: [{ code: "S01-01", preset: "push-in" }] })).status).toBe(200);
      const r = await pending;
      expect(r.json.error).toContain("changed while the AI motion was generated");
      expect((await entry(id)).clipId).toBeUndefined();
      expect(db.select().from(schema.media).all().filter((m) => m.projectId === id && m.role.startsWith("motion")).length).toBe(0);
    } finally {
      await comfy.close();
    }
  }, 60_000);
});

describe("007 R6: the push in after the generated motion", () => {
  it("continues from the last generated frame without a jump, then pushes in; motion longer than the clip is trimmed", async () => {
    // identical frames: any change in the clip can only come from the push in
    const still = fs.readFileSync(fixture("r6.png", "testsrc=size=832x480"));
    const dir = writeFrames(Array.from({ length: 12 }, () => still));
    const out = path.join(tmp, "r6.mov");
    await framesToClip(dir, 12, 24, 120, out);
    expect(Number(probe(out).nb_frames)).toBe(120);
    const join = aiFramesAt30(12, 24); // 15: the first frame of the push
    const last = frameAt(out, join - 1);
    expect(diff(last, frameAt(out, join))).toBeLessThan(1); // no jump at the join
    expect(diff(last, frameAt(out, 119))).toBeGreaterThan(3); // the picture moved by the end

    const short = path.join(tmp, "r6-short.mov");
    await framesToClip(dir, 12, 24, 10, short);
    expect(Number(probe(short).nb_frames)).toBe(10);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});

describe("007 spike follow-up: ComfyUI is taken while AI motion runs", () => {
  it("sketches and depth maps are refused at once (not queued for minutes), and the ComfyUI panel names the job", async () => {
    const id = await aiShot("b1.png");
    const comfy = await fakeWan({ runningPolls: 3 });
    try {
      const pending = animate(id, { action: "generate-motion", code: "S01-01" });
      pending.catch(() => {});
      await sleep(400);
      const { makeSketch } = await import("@/lib/assets");
      await expect(makeSketch(id, "S02-01")).rejects.toThrow("ComfyUI is busy with the AI motion of S01-01");
      await animate(id, { action: "save", edits: [{ code: "S02-01", preset: "parallax" }] });
      expect((await animate(id, { action: "depth", code: "S02-01" })).json.error).toContain("ComfyUI is busy with the AI motion of S01-01");
      const { GET } = await import("@/app/api/comfy/route");
      const status = await (await GET()).json();
      expect(status.aiMotion).toMatchObject({ code: "S01-01" });
      expect((await pending).status).toBe(200);
      expect((await (await GET()).json()).aiMotion).toBeNull();
    } finally {
      await comfy.close();
    }
  }, 60_000);
});
