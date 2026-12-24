import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { durationOf, silentWav } from "@/lib/voice/audio";
import { FPS } from "@/lib/voice/fit";
import { GET as refGet, POST as refPost } from "@/app/api/voice/reference/route";
import { GET as engineGet, POST as enginePost } from "@/app/api/voice-engine/route";
import { POST as voUpload } from "@/app/api/projects/[id]/voiceover/upload/route";
import { voicePidFile } from "@/lib/voice/engine";
import { animate, approveAnimate, assets, exportAction, history, projectWithApprovedAssets, projectWithAssets, step, voiceover } from "./helpers";

const STUDIO = { origin: "http://localhost:3000", host: "localhost:3000" };
const FFMPEG = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find((f) => fs.existsSync(f)) ?? "ffmpeg";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vo-test-"));

/** A tone of `sec` seconds in the given container (wav, mp3, m4a) or a test-pattern video (mp4). */
function fixture(name: string, sec: number) {
  const out = path.join(tmp, name);
  const src = name.endsWith(".mp4") ? ["-f", "lavfi", "-i", `testsrc=size=320x180:rate=30:duration=${sec}`, "-pix_fmt", "yuv420p"] : ["-f", "lavfi", "-i", `sine=frequency=440:duration=${sec}`];
  execFileSync(FFMPEG, ["-y", "-loglevel", "error", ...src, out]);
  return out;
}

const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ["AI_PROVIDER", "VOICE_ENGINE_URL", "VOICE_ENGINE_DIR"]) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
});

const vo = async (id: string) => (await history(id, "voiceover"))[0].data;
const mediaRow = (mediaId: string) => db.select().from(schema.media).all().find((m) => m.id === mediaId)!;
const fileOf = (id: string, mediaId: string) => path.join(projectDir(id), mediaRow(mediaId).path);

async function uploadSection(id: string, section: number, file: string, type = "audio/wav", headers: Record<string, string> = STUDIO) {
  const res = await voUpload(
    new Request(`http://localhost:3000/api?section=${section}&name=${encodeURIComponent(path.basename(file))}`, { method: "POST", headers: { "content-type": type, ...headers }, body: fs.readFileSync(file) }),
    { params: Promise.resolve({ id }) } as never,
  );
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function setRef(file: string, headers: Record<string, string> = STUDIO) {
  const res = await refPost(new Request(`http://localhost:3000/api?name=${encodeURIComponent(path.basename(file))}`, { method: "POST", headers: { "content-type": "audio/wav", ...headers }, body: fs.readFileSync(file) }));
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Every section spoken with mock takes. */
async function spoken(id: string) {
  expect((await voiceover(id, { action: "start" })).status).toBe(200);
  for (const s of (await vo(id)).sections) {
    const r = await voiceover(id, { action: "generate", section: s.index });
    expect(r.status, r.json.error).toBe(200);
  }
}

describe("voiceover gates (R1, R8)", () => {
  it("R1: refuses every voiceover action until the visual assets are approved", async () => {
    const id = await projectWithAssets();
    for (const body of [{ action: "start" }, { action: "generate", section: 0 }, { action: "retake", section: 0, sentence: 0 }, { action: "clear-upload", section: 0 }, { action: "approve" }]) {
      const r = await voiceover(id, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error).toContain("Approve the visual assets first");
    }
    expect((await uploadSection(id, 0, fixture("gate.wav", 1))).json.error).toContain("Approve the visual assets first");
    expect((await step(id, "voiceover", { action: "generate" })).status).toBe(400);
    expect(await history(id, "voiceover")).toHaveLength(0);
    expect((await exportAction(id, "export")).json.error).toContain("Approve the visual assets first");
  });

  it("R8: refuses approval while a section has no audio and names it", async () => {
    const id = await projectWithApprovedAssets();
    await voiceover(id, { action: "start" });
    await voiceover(id, { action: "generate", section: 0 });
    const r = await voiceover(id, { action: "approve" });
    expect(r.status).toBe(400);
    const sections = (await vo(id)).sections as { index: number; title: string }[];
    expect(r.json.error).not.toContain(`1. ${sections[0].title}`);
    for (const s of sections.slice(1)) expect(r.json.error).toContain(`${s.index + 1}. ${s.title}`);
  });
});

describe("stale inputs (F51)", () => {
  it("R1: export is refused while the assets are reopened, and after they were approved again until the voiceover is re-approved", async () => {
    const id = await projectWithApprovedAssets();
    await spoken(id);
    expect((await voiceover(id, { action: "approve" })).status).toBe(200);
    expect((await assets(id, { action: "unapprove" })).status).toBe(200);
    expect((await exportAction(id, "export")).json.error).toContain("Approve the visual assets first");
    expect((await assets(id, { action: "approve" })).status).toBe(200);
    expect((await exportAction(id, "export")).json.error).toContain("reopen the voiceover and approve it again");
    await voiceover(id, { action: "unapprove" });
    expect((await voiceover(id, { action: "approve" })).status).toBe(200);
    // 006: Animate is optional: without it the package uses the stills; in progress, the report says so
    expect((await exportAction(id, "export")).status).toBe(200);
    expect((await animate(id, { action: "start" })).status).toBe(200);
    const inProgress = await exportAction(id, "export");
    expect(inProgress.status).toBe(200);
    expect(inProgress.json.report.join("\n")).toContain("Animate is not approved yet: every shot uses its still");
    expect((await animate(id, { action: "approve" })).status).toBe(200);
    expect((await exportAction(id, "export")).status).toBe(200);
    // 006: the voiceover approved again after Animate: export waits for Animate to be rebuilt
    await voiceover(id, { action: "unapprove" });
    expect((await voiceover(id, { action: "approve" })).status).toBe(200);
    expect((await exportAction(id, "export")).json.error).toContain("reopen Animate");
    await animate(id, { action: "unapprove" });
    expect((await animate(id, { action: "approve" })).json.error).toContain("Rebuild from assets");
    expect((await animate(id, { action: "start" })).status).toBe(200);
    expect((await animate(id, { action: "approve" })).status).toBe(200);
    expect((await exportAction(id, "export")).status).toBe(200);
  });

  it("the voiceover is built and approved only from the approved script, sentence for sentence", async () => {
    const id = await projectWithApprovedAssets();
    await spoken(id);
    // the stored sentences no longer match the script: approval names the section
    const { saveStep } = await import("@/lib/projects");
    const data = await vo(id);
    data.sections[0].sentences[0].text = "A sentence the script never had.";
    saveStep(id, "voiceover", data, "edit");
    const refused = await voiceover(id, { action: "approve" });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toContain("the script changed since this voiceover was built (1. ");
    // a reopened script: nothing is rebuilt or approved from it
    await step(id, "script", { action: "unapprove" });
    expect((await voiceover(id, { action: "start" })).json.error).toContain("Approve the script first");
  });
});

describe("takes, re-takes and uploads", () => {
  it("R3, R6: one take per sentence in the project language, mixed into one 48 kHz section file with 0.3 s gaps", async () => {
    const id = await projectWithApprovedAssets();
    const start = await voiceover(id, { action: "start" });
    expect(start.status).toBe(200);
    const script = (await history(id, "script"))[0].data;
    const data = start.json.steps.voiceover.data;
    expect(data.sections).toHaveLength(script.sections.length);
    expect(data.sections[0].sentences.map((s: { text: string }) => s.text).join(" ")).toBe(script.sections[0].narration.replace(/\s+/g, " ").trim());
    expect(data.gapSec).toBe(0.3);

    const r = await voiceover(id, { action: "generate", section: 0 });
    expect(r.status, r.json.error).toBe(200);
    const s0 = (await vo(id)).sections[0];
    expect(s0.sentences.every((x: { takeId?: string }) => x.takeId)).toBe(true);
    const take = mediaRow(s0.sentences[0].takeId);
    expect(take).toMatchObject({ kind: "audio", role: "voice-take", ref: "VO-01-01", source: "ai", mime: "audio/wav", model: "mock" });
    const mix = mediaRow(s0.audioId);
    expect(mix).toMatchObject({ kind: "audio", role: "voice-section", ref: "VO-01", source: "mix" });
    const expected = s0.sentences.reduce((t: number, x: { durationSec: number }) => t + x.durationSec + 0.3, 0);
    expect(s0.durationSec).toBeCloseTo(expected, 1);
    expect(await durationOf(fileOf(id, s0.audioId))).toBeCloseTo(s0.durationSec, 2);
    const probe = execFileSync(FFMPEG.replace(/ffmpeg$/, "ffprobe"), ["-v", "error", "-show_entries", "stream=sample_rate,channels", "-of", "csv=p=0", fileOf(id, s0.audioId)]).toString().trim();
    expect(probe).toBe("48000,1");
    // the board plays it through the media route
    const { GET } = await import("@/app/api/projects/[id]/media/[mediaId]/route");
    const res = await GET(new Request("http://test/api"), { params: Promise.resolve({ id, mediaId: s0.audioId }) } as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
  });

  it("R4: re-takes one sentence and mixes the section again; other takes are kept", async () => {
    const id = await projectWithApprovedAssets();
    await voiceover(id, { action: "start" });
    await voiceover(id, { action: "generate", section: 0 });
    const before = (await vo(id)).sections[0];
    const r = await voiceover(id, { action: "retake", section: 0, sentence: 0 });
    expect(r.status, r.json.error).toBe(200);
    const after = (await vo(id)).sections[0];
    expect(after.sentences[0].takeId).not.toBe(before.sentences[0].takeId);
    expect(after.sentences.slice(1).map((x: { takeId: string }) => x.takeId)).toEqual(before.sentences.slice(1).map((x: { takeId: string }) => x.takeId));
    expect(after.audioId).not.toBe(before.audioId);
    expect((await voiceover(id, { action: "retake", section: 0, sentence: 99 })).json.error).toContain("Unknown sentence 100");
  });

  it("R5: an uploaded recording replaces the section's takes until it is removed; non-audio files are refused", async () => {
    const id = await projectWithApprovedAssets();
    await voiceover(id, { action: "start" });
    await voiceover(id, { action: "generate", section: 1 });
    const takes = (await vo(id)).sections[1];
    const up = await uploadSection(id, 1, fixture("my-take.m4a", 2.5), "audio/mp4");
    expect(up.status, up.json.error).toBe(200);
    const s1 = (await vo(id)).sections[1];
    expect(mediaRow(s1.uploadId)).toMatchObject({ kind: "audio", role: "voice-upload", source: "upload", mime: "audio/mp4" });
    expect(s1.durationSec).toBeCloseTo(2.5, 1);
    expect(s1.sentences.map((x: { takeId: string }) => x.takeId)).toEqual(takes.sentences.map((x: { takeId: string }) => x.takeId)); // takes are kept
    expect(await durationOf(fileOf(id, s1.audioId))).toBeCloseTo(2.5, 1);
    // generating does not touch a section with an upload
    await voiceover(id, { action: "generate", section: 1 });
    expect((await vo(id)).sections[1].uploadId).toBe(s1.uploadId);
    // back to the takes
    const cleared = await voiceover(id, { action: "clear-upload", section: 1 });
    expect(cleared.status, cleared.json.error).toBe(200);
    const back = (await vo(id)).sections[1];
    expect(back.uploadId).toBeUndefined();
    expect(back.durationSec).toBeCloseTo(takes.durationSec, 1);

    const bad = path.join(tmp, "notes.txt");
    fs.writeFileSync(bad, "hello");
    expect((await uploadSection(id, 1, bad, "text/plain")).json.error).toContain("not an allowed recording");
  });

  it("rebuilding from the script keeps the takes of unchanged sentences", async () => {
    const id = await projectWithApprovedAssets();
    await voiceover(id, { action: "start" });
    await voiceover(id, { action: "generate", section: 0 });
    const before = (await vo(id)).sections[0];
    await voiceover(id, { action: "start" });
    const after = (await vo(id)).sections[0];
    expect(after.sentences.map((x: { takeId: string }) => x.takeId)).toEqual(before.sentences.map((x: { takeId: string }) => x.takeId));
    expect(after.audioId).toBe(before.audioId);
  });
});

describe("voice engine errors (R2, R7)", () => {
  it("R2: the voice reference must be 5 to 60 seconds long", async () => {
    const short = await setRef(fixture("short.wav", 3));
    expect(short.status).toBe(400);
    expect(short.json.error).toContain("5 to 60 seconds");
    const ok = await setRef(fixture("me.wav", 6));
    expect(ok.status, ok.json.error).toBe(200);
    expect(ok.json.voice.references.en).toEqual({ name: "me.wav", sec: 6 });
    const long = await setRef(fixture("long.wav", 61));
    expect(long.status).toBe(400);
    expect(long.json.error).toContain("is 61.0 s");
    const play = await refGet(new Request("http://localhost:3000/api/voice/reference", { headers: { host: "localhost:3000" } }));
    expect(play.status).toBe(200);
    expect(play.headers.get("content-type")).toBe("audio/wav");
  });

  it("F52: the voice sample is served only to this Mac and changed only from the studio's page", async () => {
    expect((await setRef(fixture("me2.wav", 6))).status).toBe(200);
    const lan = await refGet(new Request("http://192.168.1.20:3000/api/voice/reference", { headers: { host: "192.168.1.20:3000" } }));
    expect(lan.status).toBe(403);
    expect((await setRef(fixture("other.wav", 6), { origin: "https://evil.example", host: "localhost:3000" })).status).toBe(403);
    expect((await setRef(fixture("other2.wav", 6), { host: "localhost:3000" })).status).toBe(403); // no Origin
    const { PUT } = await import("@/app/api/voice/route");
    const put = (headers: Record<string, string>) => PUT(new Request("http://localhost:3000/api/voice", { method: "PUT", headers: { "content-type": "text/plain", ...headers }, body: JSON.stringify({ exaggeration: 0.5, cfgWeight: 0.5, watermark: true }) }));
    expect((await put({ origin: "https://evil.example", host: "localhost:3000" })).status).toBe(403);
    expect((await put(STUDIO)).status).toBe(200);
    const id = await projectWithApprovedAssets();
    await voiceover(id, { action: "start" });
    expect((await uploadSection(id, 0, fixture("x.wav", 1), "audio/wav", { origin: "https://evil.example", host: "localhost:3000" })).status).toBe(403);
  });

  it("R7: when the engine fails, earlier takes are kept and the error names the voice engine", async () => {
    const id = await projectWithApprovedAssets();
    await voiceover(id, { action: "start" });
    expect((await setRef(fixture("ref.wav", 6))).status).toBe(200);
    let calls = 0;
    const seen: { host?: string; body?: { text: string; language: string; reference: string; watermark: boolean } }[] = [];
    const engine = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        seen.push({ host: req.headers.host, body: JSON.parse(raw) });
        if (++calls === 1) {
          res.writeHead(200, { "content-type": "audio/wav", "x-duration": "1.25" });
          res.end(silentWav(1.25));
        } else {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "model crashed" }));
        }
      });
    });
    await new Promise<void>((r) => engine.listen(0, "127.0.0.1", r));
    process.env.VOICE_ENGINE_URL = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
    process.env.AI_PROVIDER = "ollama";
    try {
      const section = (await vo(id)).sections.find((s: { sentences: unknown[] }) => s.sentences.length > 1);
      const r = await voiceover(id, { action: "generate", section: section.index });
      expect(r.status).toBe(400);
      expect(r.json.error).toContain(`Voice engine (${process.env.VOICE_ENGINE_URL})`);
      expect(r.json.error).toContain("model crashed");
      const after = (await vo(id)).sections.find((s: { index: number }) => s.index === section.index);
      expect(after.sentences[0].takeId).toBeTruthy();
      expect(after.sentences[0].durationSec).toBe(1.25);
      expect(after.sentences[1].takeId).toBeUndefined();
      expect(after.audioId).toBeUndefined();
      expect(seen[0].body).toMatchObject({ text: section.sentences[0].text, language: "en", watermark: true });
      expect(seen[0].body!.reference).toMatch(/voice\/reference-en\.wav$/);
    } finally {
      await new Promise((r) => engine.close(r));
    }
    // the engine is now closed: the error says it is not reachable and where to start it
    const r2 = await voiceover(id, { action: "generate", section: 0 });
    expect(r2.status).toBe(400);
    expect(r2.json.error).toContain(`Voice engine (${process.env.VOICE_ENGINE_URL}) is not reachable`);
    expect(r2.json.error).toContain("Voiceover board");
  });

  it("R2: real takes are refused without a voice reference (never the engine's default voice)", async () => {
    const id = await projectWithApprovedAssets();
    await voiceover(id, { action: "start" });
    for (const f of ["reference.wav", "reference-en.wav", "reference-es.wav"]) fs.rmSync(path.join(process.env.DATA_DIR!, "voice", f), { force: true });
    process.env.AI_PROVIDER = "ollama";
    process.env.VOICE_ENGINE_URL = "http://127.0.0.1:9";
    const r = await voiceover(id, { action: "generate", section: 0 });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("Add your voice reference in Settings first");
  });
});

describe("approval and export (R9-R13)", () => {
  it("R9: approving fits every section's shots to its audio; R10, R11, R13: the package has named media, WAVs, SRT, FCPXML and a report", async () => {
    // one shot is a 1-second video, shorter than its slot will be
    const id = await projectWithApprovedAssets({ "S01-02": { name: "clip.mp4", type: "video/mp4", body: fs.readFileSync(fixture("clip.mp4", 1)) } });
    await spoken(id);
    expect((await exportAction(id, "export")).json.error).toContain("Approve the voiceover first");
    const ok = await voiceover(id, { action: "approve" });
    expect(ok.status, ok.json.error).toBe(200);
    const data = ok.json.steps.voiceover.data;
    expect(ok.json.steps.voiceover.status).toBe("approved");
    const shots = (await history(id, "assets"))[0].data.shots as { code: string; sectionIndex: number }[];
    for (const s of data.sections) {
      const own = shots.filter((x) => x.sectionIndex === s.index);
      const sum = own.reduce((t, x) => t + data.fitted[x.code], 0);
      expect(sum).toBeCloseTo(Math.round(s.durationSec * FPS) / FPS, 6);
    }
    // approved: changes are refused until it is reopened
    expect((await voiceover(id, { action: "retake", section: 0, sentence: 0 })).json.error).toContain("reopen");

    await approveAnimate(id);
    const ex = await exportAction(id, "export");
    expect(ex.status, ex.json.error).toBe(200);
    const folder = ex.json.folder as string;
    expect(folder.startsWith(path.join(projectDir(id), "export") + path.sep)).toBe(true);
    expect(fs.readdirSync(path.join(folder, "media")).sort()).toEqual(shots.map((s) => `${s.code}${s.code === "S01-02" ? ".mp4" : ".png"}`).sort());
    expect(fs.readdirSync(path.join(folder, "audio")).sort()).toEqual(data.sections.map((s: { index: number }) => `VO-${String(s.index + 1).padStart(2, "0")}.wav`));
    const srt = fs.readFileSync(path.join(folder, "captions.srt"), "utf8");
    expect(srt.startsWith("1\n00:00:00,000 --> ")).toBe(true);
    const xml = fs.readFileSync(path.join(folder, "timeline.fcpxml"), "utf8");
    expect(xml).toContain('<fcpxml version="1.10">');
    // S01-02 follows S01-01 at its fitted start, and is cut to the 1 s of video it has (R13)
    const first = Math.round(data.fitted["S01-01"] * FPS);
    expect(xml).toMatch(new RegExp(`lane="1" name="S01-01" offset="0s" start="0s" duration="${first}/30s"`));
    expect(xml).toMatch(new RegExp(`lane="1" name="S01-02" offset="${first}/30s" start="0s" duration="30/30s"`));
    expect(xml).toContain(`lane="-1" name="VO-01" offset="0s"`);
    expect(xml).toContain(encodeURI(path.join(folder, "media", "S01-01.png")));
    expect(ex.json.report).toHaveLength(1);
    expect(ex.json.report[0]).toContain("S01-02: the video is 1.00 s");
    expect(fs.readFileSync(path.join(folder, "report.txt"), "utf8")).toContain("S01-02");
    expect(ex.json.steps.export.data.exports).toHaveLength(1);

    // Show in Finder: only from the studio's page; tests never open it
    expect((await exportAction(id, "reveal", { origin: "https://evil.example", host: "localhost:3000" })).status).toBe(403);
    const shown = await exportAction(id, "reveal", { origin: "http://localhost:3000", host: "localhost:3000" });
    expect(shown.json).toEqual({ folder, opened: false });
    expect((await step(id, "export", { action: "approve" })).json.error).toContain("exported, not approved");
  });
});

describe("voice engine launcher (R14)", () => {
  const engine = (body: unknown, origin = "http://localhost:3000", host = "localhost:3000") =>
    enginePost(new Request(`http://${host}/api/voice-engine`, { method: "POST", headers: { origin, host }, body: JSON.stringify(body) }));

  it("refuses requests from another site, and install or start while voices are mocked", async () => {
    expect((await engine({ action: "start" }, "https://evil.example")).status).toBe(403);
    expect((await engine({ action: "start" }, "http://evil.localhost.example:3000", "evil.localhost.example:3000")).status).toBe(403);
    const mocked = await engine({ action: "install" });
    expect(mocked.status).toBe(400);
    expect((await mocked.json()).error).toContain("AI_PROVIDER=mock");
    expect((await (await engineGet()).json()).mocked).toBe(true);
  });

  it("starts the engine's own Python with the repo's server.py on the loopback port, and stops only that process", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-voice-"));
    fs.mkdirSync(path.join(dir, ".venv-mlx", "bin"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".venv-mlx", "lib", "python3.11", "site-packages", "chatterbox"), { recursive: true });
    const python = path.join(dir, ".venv-mlx", "bin", "python");
    fs.writeFileSync(python, `#!/bin/sh\necho "$@" >> "${path.join(dir, "args.txt")}"\ntrap 'kill $! 2>/dev/null; exit 0' TERM\nsleep 30 &\nwait\n`);
    fs.chmodSync(python, 0o755);
    process.env.AI_PROVIDER = "ollama";
    process.env.VOICE_ENGINE_DIR = dir;
    process.env.VOICE_ENGINE_URL = "http://127.0.0.1:9";
    const before = await (await engineGet()).json();
    expect(before).toMatchObject({ mocked: false, local: true, installed: true, running: false });
    const started = await (await engine({ action: "start" })).json();
    expect(started).toMatchObject({ startedByApp: true, starting: true });
    const pid = JSON.parse(fs.readFileSync(voicePidFile(), "utf8")).pid as number;
    for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, "args.txt")); i++) await new Promise((r) => setTimeout(r, 100));
    const args = fs.readFileSync(path.join(dir, "args.txt"), "utf8").trim();
    expect(args).toBe(`${path.join(process.cwd(), "voice-engine", "server.py")} --port 9 --data-dir ${process.env.DATA_DIR}`);
    const stopped = await (await engine({ action: "stop" })).json();
    expect(stopped.startedByApp).toBe(false);
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("never stops a program the studio did not start, even when the pid file names it", async () => {
    process.env.AI_PROVIDER = "ollama";
    process.env.VOICE_ENGINE_URL = "http://127.0.0.1:9";
    const other = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
    try {
      fs.writeFileSync(voicePidFile(), JSON.stringify({ pid: other.pid, startedAt: Date.now(), python: "/x/.venv-mlx/bin/python", script: "/x/voice-engine/server.py" }));
      const res = await engine({ action: "stop" });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("was not started from the studio");
      expect(() => process.kill(other.pid!, 0)).not.toThrow();
    } finally {
      other.kill("SIGKILL");
      fs.rmSync(voicePidFile(), { force: true });
    }
  });
});
