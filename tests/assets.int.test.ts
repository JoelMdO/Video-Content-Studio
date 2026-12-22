import { describe, expect, it } from "vitest";
import { POST as assetsPost } from "@/app/api/projects/[id]/assets/route";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { GET as getSettings } from "@/app/api/settings/route";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { history, projectWithApprovedScript, projectWithAssets, setSettings, step } from "./helpers";

const mock = { provider: "mock", model: "mock" };
const allMock = { narrative: mock, beats: mock, hooks: mock, script: mock, storyboard: mock, brief: mock };
const shotOf = async (id: string, code: string) => (await history(id, "assets"))[0].data.shots.find((s: { code: string }) => s.code === code);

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

describe("brief and sketch", () => {
  it("R4: writes a brief and a sketch for a shot, and only a brief for an animated template", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets((board) => { board.sections[0].shots[1].assetType = "animated-template"; });
    const r = await assets(id, { action: "generate", code: "S01-01" });
    expect(r.status).toBe(200);
    const shot = await shotOf(id, "S01-01");
    expect(shot.brief).toContain("Mock brief for shot S01-01");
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
    expect((await assets(id, { action: "sketch", code: "S01-02" })).json.error).toMatch(/animated template/i);
    expect((await assets(id, { action: "brief", code: "S99-99" })).status).toBe(400);
  });

  it("R4: queues the sketch workflow on ComfyUI, waits for the result and stores the image", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets();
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
    expect(String(nodes.find((n) => n.class_type === "CLIPTextEncode")!.inputs.text)).toContain("sketch");
    const row = db.select().from(schema.media).all().find((m) => m.id === sketchId)!;
    expect(row.model).toBe("comfyui:test-model.safetensors");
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
      const both = await assets(id, { action: "generate", code: "S01-01" }); // new brief saved, sketch fails
      expect(both.json.error).toContain("ComfyUI");
    } finally {
      process.env.AI_PROVIDER = savedProvider;
    }
    expect((await shotOf(id, "S01-01")).sketchId).toBe(before.sketchId);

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
