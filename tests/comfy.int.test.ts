import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { POST as assetsPost } from "@/app/api/projects/[id]/assets/route";
import { GET as comfyGet, POST as comfyPost } from "@/app/api/comfy/route";
import { SKETCH_SIZE, SKETCH_STEPS, makeSketchImage, sketchWorkflow } from "@/lib/assets/comfy";
import { comfyPidFile } from "@/lib/assets/comfyLauncher";
import { comfyView, type ComfyStatus } from "@/lib/assets/comfyView";
import { history, projectWithAssets, setSettings } from "./helpers";

const mock = { provider: "mock", model: "mock" };
const allMock = { narrative: mock, beats: mock, hooks: mock, script: mock, storyboard: mock, brief: mock };

const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ["AI_PROVIDER", "COMFYUI_URL", "COMFYUI_DIR"]) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
});

const comfy = (body: unknown, origin = "http://localhost:3000", host = "localhost:3000") =>
  comfyPost(new Request(`http://${host}/api/comfy`, { method: "POST", headers: { origin, host }, body: JSON.stringify(body) }));

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** A free port with nothing listening on it. */
async function closedPort() {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

/** A fake ComfyUI folder whose ".venv/bin/python" records each start's arguments (one line each) and then waits like a server. */
function fakeInstall({ ignoreTerm = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-comfy-"));
  fs.writeFileSync(path.join(dir, "main.py"), "# fake\n");
  fs.mkdirSync(path.join(dir, ".venv", "bin"), { recursive: true });
  const python = path.join(dir, ".venv", "bin", "python");
  // stays one process with "main.py" in its command line, like the real Python; exits on SIGTERM unless told to ignore it
  const trap = ignoreTerm ? "trap '' TERM" : "trap 'kill $! 2>/dev/null; exit 0' TERM";
  const wait = ignoreTerm ? "while true; do sleep 1; done" : "sleep 30 &\nwait";
  fs.writeFileSync(python, `#!/bin/sh\necho "$@" >> "${path.join(dir, "args.txt")}"\n${trap}\n${wait}\n`);
  fs.chmodSync(python, 0o755);
  return dir;
}

async function waitFor(check: () => boolean, ms = 5000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("ComfyUI sketches on a 16 GB Mac", () => {
  it("R14: sketches are drawn at 1024x576 with 15 steps", () => {
    const nodes = Object.values(sketchWorkflow("a cat", 1, "m.safetensors")) as { class_type: string; inputs: Record<string, unknown> }[];
    expect(nodes.find((n) => n.class_type === "EmptyLatentImage")!.inputs).toMatchObject({ width: 1024, height: 576 });
    expect(nodes.find((n) => n.class_type === "KSampler")!.inputs.steps).toBe(15);
    expect(SKETCH_SIZE).toEqual({ width: 1024, height: 576 });
    expect(SKETCH_STEPS).toBe(15);
  });

  it("R15: a stopped shot cancels its ComfyUI job and keeps the earlier brief and sketch", async () => {
    await setSettings(allMock);
    const id = await projectWithAssets();
    const before = (await history(id, "assets"))[0].data.shots[0];
    const seen: { deleted?: unknown; interrupted?: unknown; polls: number } = { polls: 0 };
    const server = http.createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.method === "POST" && url.pathname === "/prompt") res.end(JSON.stringify({ prompt_id: "job9" }));
        else if (url.pathname === "/history/job9") { seen.polls++; res.end("{}"); } // never finishes
        else if (req.method === "POST" && url.pathname === "/queue") { seen.deleted = JSON.parse(body); res.end("{}"); }
        else if (url.pathname === "/queue") res.end(JSON.stringify({ queue_running: [[0, "job9", {}]], queue_pending: [] }));
        else if (req.method === "POST" && url.pathname === "/interrupt") { seen.interrupted = JSON.parse(body); res.end("{}"); }
        else { res.statusCode = 404; res.end(); }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const stop = new AbortController();
    try {
      const pending = assetsPost(
        new Request("http://test/api", { method: "POST", body: JSON.stringify({ action: "sketch", code: before.code }), signal: stop.signal }),
        { params: Promise.resolve({ id }) } as never,
      );
      await waitFor(() => seen.polls > 0);
      stop.abort(); // Joel pressed Stop: the browser drops the request
      const res = await pending;
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/Stopped/);
    } finally {
      server.close();
    }
    expect(seen.deleted).toEqual({ delete: ["job9"] });
    expect(seen.interrupted).toEqual({ prompt_id: "job9" });
    const after = (await history(id, "assets"))[0].data.shots[0];
    expect(after.sketchId).toBe(before.sketchId);
    expect(after.brief).toBe(before.brief);
  });
});

describe("R15: the sketch time limit", () => {
  it("R15: past the time limit the job is cancelled in ComfyUI and the error names the limit", async () => {
    const seen: { deleted?: unknown; interrupted?: unknown } = {};
    const server = http.createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.method === "POST" && url.pathname === "/prompt") res.end(JSON.stringify({ prompt_id: "slow1" }));
        else if (url.pathname === "/history/slow1") res.end("{}");
        else if (req.method === "POST" && url.pathname === "/queue") { seen.deleted = JSON.parse(body); res.end("{}"); }
        else if (url.pathname === "/queue") res.end(JSON.stringify({ queue_running: [[0, "slow1", {}]], queue_pending: [] }));
        else if (req.method === "POST" && url.pathname === "/interrupt") { seen.interrupted = JSON.parse(body); res.end("{}"); }
        else { res.statusCode = 404; res.end(); }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await expect(makeSketchImage("a cat", undefined, 1500)).rejects.toThrow(/longer than 2 seconds; the sketch was cancelled/);
    } finally {
      server.close();
    }
    expect(seen.deleted).toEqual({ delete: ["slow1"] });
    expect(seen.interrupted).toEqual({ prompt_id: "slow1" });
  });
});

describe("Start ComfyUI from the studio", () => {
  it("R16: starts the install's own Python with main.py on the loopback port of COMFYUI_URL, and R17: stops only that process", async () => {
    const dir = fakeInstall();
    const port = await closedPort();
    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_DIR = dir;
    process.env.COMFYUI_URL = `http://127.0.0.1:${port}`;

    const idle = (await (await comfyGet()).json()) as Record<string, unknown>;
    expect(idle).toMatchObject({ running: false, installFound: true, local: true, startedByApp: false });
    expect(((await comfy({ action: "stop" })).status)).toBe(400); // nothing of ours to stop

    const started = await comfy({ action: "start" });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ startedByApp: true, starting: true });
    await waitFor(() => fs.existsSync(path.join(dir, "args.txt")));
    expect(fs.readFileSync(path.join(dir, "args.txt"), "utf8").trim()).toBe(`main.py --listen 127.0.0.1 --port ${port}`);

    const again = await comfy({ action: "start" }); // a second press does not start another one
    expect(await again.json()).toMatchObject({ startedByApp: true });
    await new Promise((r) => setTimeout(r, 200));
    expect(fs.readFileSync(path.join(dir, "args.txt"), "utf8").trim().split("\n")).toHaveLength(1);

    await new Promise((r) => setTimeout(r, 300)); // still running a moment later
    expect(await (await comfyGet()).json()).toMatchObject({ startedByApp: true, starting: true });
    const stopped = await comfy({ action: "stop" });
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toMatchObject({ startedByApp: false });
    expect(fs.existsSync(comfyPidFile())).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("R17: two presses at the same moment start one ComfyUI, and Stop waits for it to exit (SIGKILL if it ignores SIGTERM)", async () => {
    const dir = fakeInstall({ ignoreTerm: true });
    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_DIR = dir;
    process.env.COMFYUI_URL = `http://127.0.0.1:${await closedPort()}`;
    const [a, b] = await Promise.all([comfy({ action: "start" }), comfy({ action: "start" })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    await waitFor(() => fs.existsSync(path.join(dir, "args.txt")));
    await new Promise((r) => setTimeout(r, 300));
    expect(fs.readFileSync(path.join(dir, "args.txt"), "utf8").trim().split("\n")).toHaveLength(1);
    const pid = JSON.parse(fs.readFileSync(comfyPidFile(), "utf8")).pid as number;

    const stopped = await comfy({ action: "stop" });
    expect(stopped.status).toBe(200);
    expect(alive(pid)).toBe(false);
    expect(fs.existsSync(comfyPidFile())).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 20_000);

  it("R17: a recorded pid that now belongs to another program is never stopped", async () => {
    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_DIR = fakeInstall();
    process.env.COMFYUI_URL = `http://127.0.0.1:${await closedPort()}`;
    const other = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      fs.writeFileSync(comfyPidFile(), JSON.stringify({ pid: other.pid, startedAt: Date.now() - 1000, python: path.join(process.env.COMFYUI_DIR, ".venv", "bin", "python") }));
      expect((await comfy({ action: "stop" })).status).toBe(400);
      expect(alive(other.pid!)).toBe(true);
      expect(fs.existsSync(comfyPidFile())).toBe(false);
    } finally {
      other.kill();
      fs.rmSync(process.env.COMFYUI_DIR, { recursive: true, force: true });
    }
  });

  it("R16: refuses to start without an install, for a remote COMFYUI_URL, with mock images, or from another site", async () => {
    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_URL = `http://127.0.0.1:${await closedPort()}`;
    process.env.COMFYUI_DIR = path.join(os.tmpdir(), "no-comfy-here");
    const missing = await comfy({ action: "start" });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toMatch(/COMFYUI_DIR/);

    process.env.COMFYUI_DIR = fakeInstall();
    process.env.COMFYUI_URL = "http://192.168.1.20:8188";
    expect(((await (await comfy({ action: "start" })).json()) as { error: string }).error).toMatch(/not on this Mac/);

    process.env.AI_PROVIDER = "mock";
    expect((await comfy({ action: "start" })).status).toBe(400);
    expect(await (await comfyGet()).json()).toMatchObject({ mocked: true });

    process.env.AI_PROVIDER = "real";
    process.env.COMFYUI_URL = `http://127.0.0.1:${await closedPort()}`;
    expect((await comfy({ action: "start" }, "http://evil.example")).status).toBe(403);
    // DNS rebinding or another machine: Origin and Host match, but the name is not this Mac's loopback
    expect((await comfy({ action: "start" }, "http://evil.example:3000", "evil.example:3000")).status).toBe(403);
    expect((await comfy({ action: "start" }, "http://192.168.1.5:3000", "192.168.1.5:3000")).status).toBe(403);
    const noOrigin = await comfyPost(new Request("http://localhost:3000/api/comfy", { method: "POST", body: JSON.stringify({ action: "start" }) }));
    expect(noOrigin.status).toBe(403);
    expect(fs.existsSync(path.join(process.env.COMFYUI_DIR, "args.txt"))).toBe(false); // nothing was started
    fs.rmSync(process.env.COMFYUI_DIR, { recursive: true, force: true });
  });
});

describe("R16 and R18: what the board shows", () => {
  const base: ComfyStatus = {
    mocked: false, url: "http://127.0.0.1:8188", local: true, running: false, installDir: "/x", installFound: true,
    checkpoint: "m.safetensors", modelFound: true, startedByApp: false, starting: false, exited: null, logPath: "/l",
  };
  it("R16: offers Start while ComfyUI is not running on this Mac", () => {
    expect(comfyView(base).view).toBe("start");
    expect(comfyView(base, true).view).toBe("starting");
    expect(comfyView({ ...base, starting: true, startedByApp: true }).view).toBe("starting");
    expect(comfyView({ ...base, installFound: false }).view).toBe("no-install");
    expect(comfyView({ ...base, local: false }).view).toBe("remote");
  });
  it("R18: Generate all stays disabled until ComfyUI runs with the model, unless images are mocked", () => {
    expect(comfyView(null).ready).toBe(false);
    expect(comfyView(base).ready).toBe(false);
    expect(comfyView({ ...base, starting: true }).ready).toBe(false);
    expect(comfyView({ ...base, running: true, modelFound: false }).ready).toBe(false);
    expect(comfyView({ ...base, running: true, modelFound: true })).toEqual({ view: "running", ready: true });
    expect(comfyView({ ...base, running: true, modelFound: null }).ready).toBe(true); // could not check: let ComfyUI answer
    expect(comfyView({ ...base, mocked: true })).toEqual({ view: "hidden", ready: true });
  });
});
