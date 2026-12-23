import { describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { GET as getSettings } from "@/app/api/settings/route";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { updateShots } from "@/lib/assets/store";
import { assets, history, uploadRaw, projectSteps, projectWithApprovedScript, projectWithAssets, setSettings, step } from "./helpers";

const mock = { provider: "mock", model: "mock" };
const allMock = { narrative: mock, beats: mock, hooks: mock, script: mock, storyboard: mock, brief: mock };
const shotOf = async (id: string, code: string) => (await history(id, "assets"))[0].data.shots.find((s: { code: string }) => s.code === code);


describe("assets step", () => {
  it("R1: refuses every asset action while the storyboard is not approved", async () => {
    const id = await projectWithApprovedScript();
    await step(id, "storyboard", { action: "generate" }); // generated but not approved
    for (const body of [{ action: "start" }, { action: "approve" }, { action: "unapprove" }, { action: "scan" }, { action: "save", edits: [] }, { action: "brief", code: "S01-01" }, { action: "sketch", code: "S01-01" }, { action: "generate", code: "S01-01" }, { action: "render", code: "S01-01", template: { name: "stat", fields: { value: "1", label: "x" } } }]) {
      const r = await assets(id, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error).toContain("Approve the storyboard first");
    }
    const viaSteps = await step(id, "assets", { action: "approve" });
    expect(viaSteps.status).toBe(400);
    const up = await uploadRaw(id, { name: "a.png", type: "image/png", body: "x" });
    expect(up.status).toBe(400);
    expect(db.select().from(schema.media).all().filter((m) => m.projectId === id)).toHaveLength(0);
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

describe("brief and sketch", () => {
  it("R4: drafts a brief and a sketch prompt for a shot (no image), and only a brief for an animated template; R21: the sketch is drawn on request", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets((board) => { board.sections[0].shots[1].assetType = "animated-template"; });
    const r = await assets(id, { action: "generate", code: "S01-01" });
    expect(r.status).toBe(200);
    const drafted = await shotOf(id, "S01-01");
    expect(drafted.brief).toContain("Mock brief for shot S01-01");
    expect(drafted.sketchPrompt).toContain("mock subject of shot S01-01");
    expect(drafted.sketchId).toBeUndefined(); // Joel reviews the prompt before anything is drawn
    expect((await assets(id, { action: "sketch", code: "S01-01" })).status).toBe(200);
    const shot = await shotOf(id, "S01-01");
    expect(shot.sketchId).toBeTruthy();
    const row = db.select().from(schema.media).all().find((m) => m.id === shot.sketchId)!;
    expect(row).toMatchObject({ projectId: id, role: "sketch", ref: "S01-01", kind: "image", source: "ai", mime: "image/png" });
    const bytes = fs.readFileSync(path.join(projectDir(id), row.path));
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a"); // a real PNG file

    const tpl = await assets(id, { action: "generate", code: "S01-02" });
    expect(tpl.status).toBe(200);
    const t = await shotOf(id, "S01-02");
    expect(t.brief).toContain("S01-02");
    expect(t.sketchId).toBeUndefined();
    expect(t.sketchPrompt).toBe("");
    expect((await assets(id, { action: "sketch", code: "S01-02" })).json.error).toMatch(/animated template/i);
    expect((await assets(id, { action: "brief", code: "S99-99" })).status).toBe(400);
    // saved templates are checked: unknown names and fields the template cannot render are refused
    const badName = await assets(id, { action: "save", edits: [{ code: "S01-02", template: { name: "spin", fields: {} } }] });
    expect(badName.status).toBe(400);
    const badFields = await assets(id, { action: "save", edits: [{ code: "S01-02", template: { name: "stat", fields: { value: "" } } }] });
    expect(badFields.status).toBe(400);
    expect((await assets(id, { action: "save", edits: [{ code: "S01-02", template: { name: "stat", fields: { value: "5", label: "x" } } }] })).status).toBe(200);
  });

  it("R21: queues the sketch workflow on ComfyUI with the shot's sketch prompt first, waits for the result and stores the image", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets();
    await assets(id, { action: "generate", code: "S01-01" });
    await assets(id, { action: "save", edits: [{ code: "S01-01", sketchPrompt: "pilot's hand holding a ticket, close-up" }] });
    const seen: { queued?: { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> }; polls: number } = { polls: 0 };
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const server = http.createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      if (req.method === "POST" && url.pathname === "/prompt") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => { seen.queued = JSON.parse(body); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ prompt_id: "job1" })); });
      } else if (url.pathname === "/history/job1") {
        seen.polls++;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(seen.polls < 2 ? {} : { job1: { outputs: { "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } } } }));
      } else if (url.pathname === "/view") {
        res.setHeader("content-type", "image/png");
        res.end(png);
      } else { res.statusCode = 404; res.end(); }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const saved = { provider: process.env.AI_PROVIDER, url: process.env.COMFYUI_URL, ck: process.env.COMFYUI_CHECKPOINT };
    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.COMFYUI_CHECKPOINT = "test-model.safetensors";
    try {
      expect((await assets(id, { action: "sketch", code: "S01-01" })).status).toBe(200);
    } finally {
      process.env.AI_PROVIDER = saved.provider; process.env.COMFYUI_URL = saved.url;
      if (saved.ck === undefined) delete process.env.COMFYUI_CHECKPOINT; else process.env.COMFYUI_CHECKPOINT = saved.ck;
      server.close();
    }
    const sketchId = (await shotOf(id, "S01-01")).sketchId;
    const nodes = Object.values(seen.queued!.prompt);
    expect(nodes.find((n) => n.class_type === "CheckpointLoaderSimple")!.inputs.ckpt_name).toBe("test-model.safetensors");
    const text = String(nodes.find((n) => n.class_type === "CLIPTextEncode")!.inputs.text);
    expect(text.startsWith("pilot's hand holding a ticket, close-up, ")).toBe(true); // subject first, then the sketch style
    expect(text).toContain("sketch");
    expect(text).not.toContain("Mock brief"); // the long brief is not sent to the image model
    const row = db.select().from(schema.media).all().find((m) => m.id === sketchId)!;
    expect(row.model).toBe("comfyui:test-model.safetensors");
  });

  it("R5: stops at once when ComfyUI finishes without an image, and refuses an image over 50 MB", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets();
    let mode: "empty" | "huge" = "empty";
    const server = http.createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      res.setHeader("content-type", "application/json");
      if (req.method === "POST") { req.resume(); req.on("end", () => res.end(JSON.stringify({ prompt_id: "job2" }))); }
      else if (url.pathname.startsWith("/history/")) {
        res.end(JSON.stringify({ job2: mode === "empty" ? { status: { completed: true, status_str: "success" }, outputs: {} } : { outputs: { "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } } } }));
      } else { res.setHeader("content-type", "image/png"); res.setHeader("content-length", String(60 * 1024 * 1024)); res.write("x"); setTimeout(() => res.destroy(), 200); }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const saved = { provider: process.env.AI_PROVIDER, url: process.env.COMFYUI_URL };
    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const t = Date.now();
      const none = await assets(id, { action: "sketch", code: "S01-01" });
      expect(Date.now() - t).toBeLessThan(4000); // no five-minute wait
      expect(none.json.error).toMatch(/ComfyUI .*no image/);
      mode = "huge";
      const huge = await assets(id, { action: "sketch", code: "S01-01" });
      expect(huge.json.error).toMatch(/ComfyUI .*over 50 MB/);
    } finally {
      process.env.AI_PROVIDER = saved.provider; process.env.COMFYUI_URL = saved.url;
      server.close();
    }
    expect((await shotOf(id, "S01-01")).sketchId).toBeUndefined();
  });

  it("R5: names the failing service and keeps the earlier brief and sketch", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets();
    await assets(id, { action: "generate", code: "S01-01" });
    const before = await shotOf(id, "S01-01");

    // image service down: the real ComfyUI call goes to a closed port
    const savedProvider = process.env.AI_PROVIDER;
    process.env.AI_PROVIDER = "real";
    try {
      const sketch = await assets(id, { action: "sketch", code: "S01-01" });
      expect(sketch.status).toBe(400);
      expect(sketch.json.error).toContain("ComfyUI (http://127.0.0.1:9) is not reachable");
    } finally {
      process.env.AI_PROVIDER = savedProvider;
    }
    expect((await shotOf(id, "S01-01")).sketchId).toBe(before.sketchId);
    expect((await shotOf(id, "S01-01")).brief).toBe(before.brief);
    expect((await shotOf(id, "S01-01")).sketchPrompt).toBe(before.sketchPrompt);

    // model down: Ollama on a closed port; the earlier brief stays
    await setSettings({ ...allMock, brief: { provider: "ollama", model: "qwen-test" } });
    const brief = await assets(id, { action: "brief", code: "S01-01" });
    expect(brief.status).toBe(400);
    expect(brief.json.error).toContain("Ollama (qwen-test)");
    const after = await shotOf(id, "S01-01");
    expect(after.sketchId).toBe(before.sketchId);
    expect(after.brief).toBe(before.brief);
    await setSettings(allMock);
  });

  it("R12: the brief model and instructions are chosen in Settings like the other steps", async () => {
    const first = await (await getSettings()).json();
    expect(first.settings.models.brief).toBeTruthy();
    expect(first.defaults.brief).toContain("brief");
    const saved = await setSettings({ ...allMock, brief: { provider: "ollama", model: "my-brief-model" } }, { brief: "Custom brief instructions" });
    expect(saved.status).toBe(200);
    const next = await (await getSettings()).json();
    expect(next.settings.models.brief).toEqual({ provider: "ollama", model: "my-brief-model" });
    expect(next.settings.prompts.brief).toBe("Custom brief instructions");
    // the chosen model is the one used for a brief
    const id = await projectWithAssets();
    expect((await assets(id, { action: "brief", code: "S01-01" })).json.error).toContain("my-brief-model");
    await setSettings(allMock);
  });
});

async function uploadFinal(id: string, code: string, name = "final.png", type = "image/png") {
  return uploadRaw(id, { name, type, body: Buffer.from("89504e470d0a1a0a", "hex") }, code);
}

const scan = async (id: string) => { await assets(id, { action: "scan" }); return assets(id, { action: "scan" }); }; // a file is linked once two scans saw it unchanged

describe("drop folder, uploads, checklist and approval", () => {
  it("R6: moves files named with a shot code into media and links them as the final file; leaves the rest", async () => {
    const id = await projectWithAssets();
    const drop = path.join(projectDir(id), "drop");
    const files: Record<string, string> = { "S01-02_title card.png": "a", "s01-01.MOV": "b", "notes.txt": "c", "S99-01.png": "d", "final S01-01.png": "e", "S02-01.blend": "f" };
    for (const [name, text] of Object.entries(files)) { fs.mkdirSync(drop, { recursive: true }); fs.writeFileSync(path.join(drop, name), text); }

    const r = await scan(id);
    expect(r.status).toBe(200);
    const s1 = await shotOf(id, "S01-01");
    const s2 = await shotOf(id, "S01-02");
    expect(s1.finalId).toBeTruthy();
    expect(s2.finalId).toBeTruthy();
    const rows = db.select().from(schema.media).all().filter((m) => m.projectId === id);
    expect(rows.find((m) => m.id === s1.finalId)).toMatchObject({ ref: "S01-01", role: "final", source: "drop", kind: "video", mime: "video/quicktime" });
    expect(rows.find((m) => m.id === s2.finalId)).toMatchObject({ ref: "S01-02", source: "drop", kind: "image" });
    expect(fs.readFileSync(path.join(projectDir(id), rows.find((m) => m.id === s2.finalId)!.path), "utf8")).toBe("a");
    expect(fs.readdirSync(drop).sort()).toEqual(["S02-01.blend", "S99-01.png", "final S01-01.png", "notes.txt"].sort()); // matched ones moved out, others untouched
    expect(r.json.unmatched.map((u: { name: string }) => u.name).sort()).toEqual(["S02-01.blend", "S99-01.png", "final S01-01.png", "notes.txt"]);
    expect(r.json.unmatched.find((u: { name: string }) => u.name === "S02-01.blend").reason).toMatch(/not an image or video/);
    expect(r.json.dropPath).toBe(drop);
    expect(r.json.checklist).not.toContain("S01-01");
    expect(r.json.checklist).toContain("S02-01");
  });

  it("R6: waits for a file that is still being copied (size still changing), and does not link twice", async () => {
    const id = await projectWithAssets();
    const file = path.join(projectDir(id), "drop", "S02-02.png");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "growing");
    await assets(id, { action: "scan" });
    fs.appendFileSync(file, " and growing"); // the copy is still running
    const longAgo = new Date(Date.now() - 3600_000);
    fs.utimesSync(file, longAgo, longAgo); // an old modified time must not make a changing file look finished
    await assets(id, { action: "scan" });
    expect((await shotOf(id, "S02-02")).finalId).toBeUndefined();
    expect(fs.existsSync(file)).toBe(true);
    const mid = await assets(id, { action: "scan" }); // unchanged since the last scan: done
    const linked = (await shotOf(id, "S02-02")).finalId;
    expect(linked).toBeTruthy();
    expect(mid.json.waiting).toEqual([]);
    const versions = (await history(id, "assets")).length;
    await assets(id, { action: "scan" });
    expect((await history(id, "assets")).length).toBe(versions); // nothing new, no new version
  });

  it("R6: several files for one code link the newest and list the others as duplicates; approved assets do not link", async () => {
    const id = await projectWithAssets();
    const drop = path.join(projectDir(id), "drop");
    fs.mkdirSync(drop, { recursive: true });
    fs.writeFileSync(path.join(drop, "S01-01_old.png"), "old");
    fs.writeFileSync(path.join(drop, "S01-01_new.png"), "new");
    const t = Date.now() / 1000;
    fs.utimesSync(path.join(drop, "S01-01_old.png"), t - 100, t - 100);
    fs.utimesSync(path.join(drop, "S01-01_new.png"), t - 10, t - 10);
    const r = await scan(id);
    const row = db.select().from(schema.media).all().find((m) => m.id === r.json.steps.assets.data.shots[0].finalId)!;
    expect(fs.readFileSync(path.join(projectDir(id), row.path), "utf8")).toBe("new");
    expect(fs.existsSync(path.join(drop, "S01-01_old.png"))).toBe(true);
    expect(r.json.unmatched).toEqual([{ name: "S01-01_old.png", reason: expect.stringContaining("duplicate code") }]);
    const linkedId = r.json.steps.assets.data.shots[0].finalId;
    for (let i = 0; i < 4; i++) await assets(id, { action: "scan" });
    expect((await shotOf(id, "S01-01")).finalId).toBe(linkedId); // the older duplicate never replaces the newer link
    expect(fs.existsSync(path.join(drop, "S01-01_old.png"))).toBe(true);

    // with everything final and approved, a new file waits instead of reopening the step
    const codes = r.json.checklist as string[];
    for (const c of codes) await uploadFinal(id, c);
    expect((await assets(id, { action: "approve" })).status).toBe(200);
    fs.writeFileSync(path.join(drop, "S01-02_late.png"), "late");
    const late = await scan(id);
    expect(late.json.approved).toBe(true);
    expect(late.json.waiting).toContain("S01-02_late.png");
    expect(late.json.steps.assets.status).toBe("approved");
    expect(fs.existsSync(path.join(drop, "S01-02_late.png"))).toBe(true);
  });

  it("R7: an uploaded final file is linked to its shot and replaces the sketch", async () => {
    const id = await projectWithAssets();
    await assets(id, { action: "generate", code: "S01-01" });
    await assets(id, { action: "sketch", code: "S01-01" });
    const sketch = (await shotOf(id, "S01-01")).sketchId;
    const r = await uploadFinal(id, "S01-01", "render.png");
    expect(r.status).toBe(200);
    const shot = await shotOf(id, "S01-01");
    expect(shot.finalId).toBe(r.json.mediaId);
    expect(shot.sketchId).toBe(sketch); // the sketch stays recorded; the board shows the final one
    expect(r.json.checklist).not.toContain("S01-01");
    expect(db.select().from(schema.media).all().find((m) => m.id === shot.finalId)).toMatchObject({ role: "final", source: "upload", ref: "S01-01" });
    expect((await uploadFinal(id, "S09-09")).status).toBe(400); // no such shot
  });

  it("R9: the checklist lists the shots without a final file or clip and shrinks as they are linked", async () => {
    const id = await projectWithAssets();
    const all = (await assets(id, { action: "scan" })).json.checklist as string[];
    expect(all.length).toBeGreaterThanOrEqual(6);
    expect(all.slice(0, 3)).toEqual(["S01-01", "S01-02", "S02-01"]);
    const one = await uploadFinal(id, "S01-02");
    expect(one.json.checklist).toEqual(all.filter((c) => c !== "S01-02"));
    // a sketch or a brief is not a final visual
    await assets(id, { action: "generate", code: "S01-01" });
    expect((await assets(id, { action: "scan" })).json.checklist).toContain("S01-01");
    // Joel's brief edit is kept; fields that are not his to set are ignored
    const saved = await assets(id, { action: "save", edits: [{ code: "S01-01", brief: "My brief", finalId: "hack" }] });
    expect(saved.status).toBe(200);
    expect((await shotOf(id, "S01-01")).brief).toBe("My brief");
    expect((await shotOf(id, "S01-01")).finalId).toBeUndefined();
  });

  it("R22: Joel's sketch prompt edit is kept and a too-long prompt is refused", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets();
    await assets(id, { action: "generate", code: "S01-01" });
    const saved = await assets(id, { action: "save", edits: [{ code: "S01-01", sketchPrompt: "pilot's hand holding a ticket, close-up" }] });
    expect(saved.status).toBe(200);
    const shot = await shotOf(id, "S01-01");
    expect(shot.sketchPrompt).toBe("pilot's hand holding a ticket, close-up");
    expect(shot.brief).toContain("Mock brief"); // the brief is untouched
    expect((await assets(id, { action: "save", edits: [{ code: "S01-01", sketchPrompt: "x".repeat(1001) }] })).status).toBe(400);
  });

  it("R24: a saved prompt edit is marked as Joel's, and a new AI draft clears the mark", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets();
    await assets(id, { action: "generate", code: "S01-01" });
    expect((await shotOf(id, "S01-01")).sketchPromptEdited).toBe(false);
    const same = (await shotOf(id, "S01-01")).sketchPrompt;
    await assets(id, { action: "save", edits: [{ code: "S01-01", sketchPrompt: same }] }); // unchanged text is not an edit
    expect((await shotOf(id, "S01-01")).sketchPromptEdited).toBe(false);
    await assets(id, { action: "save", edits: [{ code: "S01-01", sketchPrompt: "my own prompt" }] });
    expect((await shotOf(id, "S01-01")).sketchPromptEdited).toBe(true);
    await assets(id, { action: "generate", code: "S01-01" });
    expect(await shotOf(id, "S01-01")).toMatchObject({ sketchPromptEdited: false });
    expect((await shotOf(id, "S01-01")).sketchPrompt).toContain("mock subject");
  });

  it("R19: the prompt action drafts only the sketch prompt and keeps Joel's edited brief", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets();
    await assets(id, { action: "save", edits: [{ code: "S01-01", brief: "Joel's own brief" }] });
    expect((await assets(id, { action: "prompt", code: "S01-01" })).status).toBe(200);
    const shot = await shotOf(id, "S01-01");
    expect(shot.brief).toBe("Joel's own brief");
    expect(shot.sketchPrompt).toContain("mock subject of shot S01-01");
  });

  it("R22: assets saved before sketch prompts existed still load, with an empty prompt", async () => {
    const id = await projectWithAssets();
    const row = db.select().from(schema.stepVersions).all().filter((r) => r.projectId === id && r.step === "assets").sort((a, b) => b.version - a.version)[0];
    const old = JSON.parse(row.data);
    for (const s of old.shots) delete s.sketchPrompt;
    db.update(schema.stepVersions).set({ data: JSON.stringify(old) }).where(eq(schema.stepVersions.id, row.id)).run();
    const steps = await projectSteps(id);
    expect(steps.assets.data.shots[0].sketchPrompt).toBe("");
    const view = await assets(id, { action: "scan" });
    expect(view.status).toBe(200);
    expect(view.json.steps.assets.data.shots.every((s: { sketchPrompt: unknown }) => s.sketchPrompt === "")).toBe(true);
  });

  it("R10: refuses to approve while shots have no final file and names them, then approves", async () => {
    const id = await projectWithAssets();
    const codes = (await assets(id, { action: "scan" })).json.checklist as string[];
    const refused = await assets(id, { action: "approve" });
    expect(refused.status).toBe(400);
    for (const c of codes) expect(refused.json.error).toContain(c);
    expect((await step(id, "assets", { action: "approve" })).json.error).toContain(codes[0]);
    for (const c of codes.slice(1)) await uploadFinal(id, c);
    const last = await assets(id, { action: "approve" });
    expect(last.status).toBe(400);
    expect(last.json.error).toContain(codes[0]);
    expect(last.json.error).not.toContain(codes[1]);
    await uploadFinal(id, codes[0], "clip.mp4", "video/mp4");
    const ok = await assets(id, { action: "approve" });
    expect(ok.status).toBe(200);
    expect(ok.json.steps.assets.status).toBe("approved");
    expect(ok.json.checklist).toEqual([]);
  });

  it("R10: stale slots cannot be approved or cleared by linking; rebuilding picks up the new shot", async () => {
    const id = await projectWithAssets();
    const codes = (await assets(id, { action: "scan" })).json.checklist as string[];
    for (const c of codes) await uploadFinal(id, c);
    expect((await assets(id, { action: "approve" })).status).toBe(200);
    expect((await projectSteps(id)).assets.stale).toBe(false);

    // the storyboard gets one more shot in section 1 and is approved again
    await step(id, "storyboard", { action: "unapprove" });
    const board = (await history(id, "storyboard"))[0].data;
    board.sections[0].shots.push({ visual: "A new shot", onScreenText: "", durationSec: 2, assetType: "b-roll" });
    await step(id, "storyboard", { action: "save", data: board });
    await step(id, "storyboard", { action: "approve" });

    expect((await projectSteps(id)).assets.stale).toBe(true);
    await assets(id, { action: "unapprove" });
    const refused = await assets(id, { action: "approve" });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toContain("storyboard changed");
    await uploadFinal(id, "S01-01", "again.png"); // linking does not make them current
    expect((await projectSteps(id)).assets.stale).toBe(true);
    expect((await assets(id, { action: "approve" })).status).toBe(400);

    const rebuilt = await assets(id, { action: "start" });
    expect(rebuilt.json.checklist).toEqual(["S01-03"]); // old work kept, the new shot is open
    expect((await projectSteps(id)).assets.stale).toBe(false);
    await uploadFinal(id, "S01-03");
    expect((await assets(id, { action: "approve" })).status).toBe(200);
  });

  it("R10: a change of only a shot's duration also makes the slots stale; rebuilding takes the new duration", async () => {
    const id = await projectWithAssets();
    for (const c of (await assets(id, { action: "scan" })).json.checklist as string[]) await uploadFinal(id, c);
    expect((await assets(id, { action: "approve" })).status).toBe(200);
    await step(id, "storyboard", { action: "unapprove" });
    const board = (await history(id, "storyboard"))[0].data;
    board.sections[0].shots[0].durationSec += 4;
    await step(id, "storyboard", { action: "save", data: board });
    await step(id, "storyboard", { action: "approve" });
    expect((await projectSteps(id)).assets.stale).toBe(true);
    await assets(id, { action: "unapprove" });
    expect((await assets(id, { action: "approve" })).json.error).toContain("storyboard changed");
    await assets(id, { action: "start" });
    expect((await shotOf(id, "S01-01")).durationSec).toBe(board.sections[0].shots[0].durationSec);
    expect((await shotOf(id, "S01-01")).finalId).toBeTruthy(); // work on the shot is kept
    expect((await assets(id, { action: "approve" })).status).toBe(200);
  });

  it("R7: an upload is not replaced by an older duplicate left in the drop folder; a newer drop file does replace it", async () => {
    const id = await projectWithAssets();
    const drop = path.join(projectDir(id), "drop");
    fs.mkdirSync(drop, { recursive: true });
    const old = path.join(drop, "S01-01_old.png");
    fs.writeFileSync(old, "old");
    const t = Date.now() / 1000;
    fs.utimesSync(old, t - 100, t - 100);
    await assets(id, { action: "scan" }); // the old file is now settled
    const up = await uploadFinal(id, "S01-01", "mine.png");
    for (let i = 0; i < 4; i++) await assets(id, { action: "scan" });
    expect((await shotOf(id, "S01-01")).finalId).toBe(up.json.mediaId);
    expect(fs.existsSync(old)).toBe(true);

    // a drop file modified after the upload is newer work and does replace it
    const fresh = path.join(drop, "S01-01_fresh.png");
    fs.writeFileSync(fresh, "fresh");
    fs.utimesSync(fresh, t + 60, t + 60);
    await scan(id);
    const now = await shotOf(id, "S01-01");
    expect(now.finalId).not.toBe(up.json.mediaId);
    const row = db.select().from(schema.media).all().find((m) => m.id === now.finalId)!;
    expect(row.source).toBe("drop");
  });

  it("R7: the shot's visual is whichever of its final file and rendered clip is newer", async () => {
    const id = await projectWithAssets();
    const addRender = (createdAt: number) => {
      const mediaId = `render-${createdAt}`;
      db.insert(schema.media).values({ id: mediaId, projectId: id, kind: "video", role: "render", ref: "S01-01", path: "media/x.mov", mime: "video/quicktime", bytes: 1, source: "render", createdAt }).run();
      updateShots(id, { "S01-01": (s) => ({ ...s, renderId: mediaId }) });
      return mediaId;
    };
    const visual = async () => (await assets(id, { action: "scan" })).json.visuals["S01-01"];
    expect(await visual()).toBeNull();

    const render1 = addRender(Date.now() - 60_000); // rendered a minute ago
    expect(await visual()).toEqual({ source: "render", mediaId: render1 });
    const up = await uploadFinal(id, "S01-01", "later.png"); // a final uploaded after it wins
    expect(await visual()).toEqual({ source: "final", mediaId: up.json.mediaId });
    const render2 = addRender(Date.now() + 60_000); // a render made after the final wins again
    expect(await visual()).toEqual({ source: "render", mediaId: render2 });
  });
});
