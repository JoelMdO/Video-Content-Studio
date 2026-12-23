import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { POST as assetsPost } from "@/app/api/projects/[id]/assets/route";
import { GET as comfyGet, POST as comfyPost } from "@/app/api/comfy/route";
import { SKETCH_SIZE, SKETCH_STEPS, sketchWorkflow } from "@/lib/assets/comfy";
import { history, projectWithAssets, setSettings } from "./helpers";

const mock = { provider: "mock", model: "mock" };
const allMock = { narrative: mock, beats: mock, hooks: mock, script: mock, storyboard: mock, brief: mock };

const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ["AI_PROVIDER", "COMFYUI_URL", "COMFYUI_DIR"]) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
});

const comfy = (body: unknown, origin = "http://localhost:3000") =>
  comfyPost(new Request("http://localhost:3000/api/comfy", { method: "POST", headers: { origin, host: "localhost:3000" }, body: JSON.stringify(body) }));

/** A free port with nothing listening on it. */
async function closedPort() {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

/** A fake ComfyUI folder whose ".venv/bin/python" records its arguments and then waits like a server. */
function fakeInstall() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-comfy-"));
  fs.writeFileSync(path.join(dir, "main.py"), "# fake\n");
  fs.mkdirSync(path.join(dir, ".venv", "bin"), { recursive: true });
  const python = path.join(dir, ".venv", "bin", "python");
  // stays one process with "main.py" in its command line, like the real Python; exits on SIGTERM
  fs.writeFileSync(python, `#!/bin/sh\necho "$@" > "${path.join(dir, "args.txt")}"\ntrap 'kill $! 2>/dev/null; exit 0' TERM\nsleep 30 &\nwait\n`);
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

    await new Promise((r) => setTimeout(r, 300)); // still running a moment later
    expect(await (await comfyGet()).json()).toMatchObject({ startedByApp: true, starting: true });
    const stopped = await comfy({ action: "stop" });
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toMatchObject({ startedByApp: false });
    fs.rmSync(dir, { recursive: true, force: true });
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
    const noOrigin = await comfyPost(new Request("http://localhost:3000/api/comfy", { method: "POST", body: JSON.stringify({ action: "start" }) }));
    expect(noOrigin.status).toBe(403);
    expect(fs.existsSync(path.join(process.env.COMFYUI_DIR, "args.txt"))).toBe(false); // nothing was started
    fs.rmSync(process.env.COMFYUI_DIR, { recursive: true, force: true });
  });
});
