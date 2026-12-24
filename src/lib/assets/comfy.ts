import { randomInt } from "node:crypto";

/** ComfyUI settings are read when used, so tests and Joel can change them without a rebuild. */
export const comfyUrl = () => (process.env.COMFYUI_URL || "http://127.0.0.1:8188").replace(/\/+$/, "");
export const comfyCheckpoint = () => process.env.COMFYUI_CHECKPOINT || "sd_xl_base_1.0.safetensors";

export const SKETCH_STYLE = "rough black and white pencil storyboard sketch, loose sketchy lines, simple shapes, no colour, no text";
export const SKETCH_NEGATIVE = "colour, photo, photorealistic, text, letters, watermark, logo, blurry";

const REQUEST_TIMEOUT_MS = 15_000;
/** SDXL on a 16 GB Mac takes minutes per image; past this the job is cancelled in ComfyUI too. */
export const TOTAL_TIMEOUT_MS = 15 * 60_000;
const POLL_MS = 1000;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

/** Sketches are drafts: a 16:9 size and step count small enough for a 16 GB Mac (1344x768 at 25 steps swapped). */
export const SKETCH_SIZE = { width: 1024, height: 576 } as const;
export const SKETCH_STEPS = 15;

/** The SDXL text-to-image workflow in ComfyUI's API format (node ids as strings). */
export function sketchWorkflow(prompt: string, seed: number, checkpoint: string) {
  return {
    "3": { class_type: "KSampler", inputs: { seed, steps: SKETCH_STEPS, cfg: 7, sampler_name: "euler", scheduler: "normal", denoise: 1, model: ["4", 0], positive: ["6", 0], negative: ["7", 0], latent_image: ["5", 0] } },
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: checkpoint } },
    "5": { class_type: "EmptyLatentImage", inputs: { ...SKETCH_SIZE, batch_size: 1 } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: `${prompt}, ${SKETCH_STYLE}`, clip: ["4", 1] } },
    "7": { class_type: "CLIPTextEncode", inputs: { text: SKETCH_NEGATIVE, clip: ["4", 1] } },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    "9": { class_type: "SaveImage", inputs: { filename_prefix: "studio-sketch", images: ["8", 0] } },
  };
}

// A 1x1 grey PNG: the sketch stand-in when AI_PROVIDER=mock (no image service needed).
const MOCK_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** The mock rule: the stand-in image is used exactly when the environment says AI_PROVIDER=mock. */
export const imageIsMocked = () => process.env.AI_PROVIDER === "mock";

export type SketchImage = { data: Buffer; mime: string; model: string };

async function call(base: string, path: string, init?: RequestInit) {
  try {
    return await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), cache: "no-store" });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    const why = timedOut ? "it did not answer in time" : e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e);
    throw new Error(`ComfyUI (${base}) is not reachable: ${why}. Start ComfyUI or check COMFYUI_URL.`);
  }
}

/** Takes our job out of ComfyUI: removed from the queue, or interrupted if it is the one drawing. Best effort. */
export async function cancelComfyJob(base: string, promptId: string) {
  try {
    await call(base, "/queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ delete: [promptId] }) });
    const res = await call(base, "/queue");
    const queue = res.ok ? ((await res.json()) as { queue_running?: unknown[][] }) : {};
    // a running entry is [number, prompt_id, ...]: interrupt only when the running job is ours
    if ((queue.queue_running ?? []).some((item) => item[1] === promptId)) {
      await call(base, "/interrupt", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt_id: promptId }) });
    }
    console.log("[comfy] cancelled job %s", promptId);
  } catch (e) {
    console.error("[comfy] could not cancel job %s: %s", promptId, (e as Error).message);
  }
}

const stopped = (noun: string) => new Error(`Stopped: the ${noun} was cancelled.`);

type Job = {
  noun: string; // "sketch", "depth map"
  verb: string; // "draw the sketch", "make the depth map"
  refused: (status: number, text: string) => string;
  noImage: string;
  signal?: AbortSignal;
  timeoutMs: number;
};

/** Queues a workflow on ComfyUI, waits for its first image and returns it. Abort or timeout cancels the job in ComfyUI. */
async function runImageJob(base: string, workflow: unknown, job: Job): Promise<{ data: Buffer; mime: string }> {
  if (job.signal?.aborted) throw stopped(job.noun);
  const queued = await call(base, "/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: workflow }),
  });
  if (!queued.ok) {
    const text = (await queued.text().catch(() => "")).slice(0, 400);
    throw new Error(job.refused(queued.status, text));
  }
  const { prompt_id } = (await queued.json()) as { prompt_id?: string };
  if (!prompt_id) throw new Error(`ComfyUI (${base}) did not return a job id.`);

  const deadline = Date.now() + job.timeoutMs;
  for (;;) {
    const res = await call(base, `/history/${encodeURIComponent(prompt_id)}`);
    if (res.ok) {
      const history = (await res.json()) as Record<string, { status?: { status_str?: string; completed?: boolean }; outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }> }>;
      const entry = history[prompt_id];
      if (entry?.status?.status_str === "error") throw new Error(`ComfyUI (${base}) failed to ${job.verb}. Check its console.`);
      const image = Object.values(entry?.outputs ?? {}).flatMap((o) => o.images ?? [])[0];
      if (!image && entry && (entry.status?.completed || entry.status?.status_str === "success")) throw new Error(job.noImage);
      if (image) {
        const q = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
        const file = await call(base, `/view?${q}`);
        const mime = file.headers.get("content-type") || "";
        if (!file.ok || !mime.startsWith("image/")) throw new Error(`ComfyUI (${base}) did not return the image (${file.status}).`);
        if (Number(file.headers.get("content-length") || 0) > MAX_IMAGE_BYTES) throw new Error(`ComfyUI (${base}) returned an image over 50 MB; it was refused.`);
        const data = Buffer.from(await file.arrayBuffer());
        if (data.length > MAX_IMAGE_BYTES) throw new Error(`ComfyUI (${base}) returned an image over 50 MB; it was refused.`);
        return { data, mime: mime.split(";")[0] };
      }
    }
    if (job.signal?.aborted) {
      await cancelComfyJob(base, prompt_id);
      throw stopped(job.noun);
    }
    if (Date.now() > deadline) {
      await cancelComfyJob(base, prompt_id);
      throw new Error(`ComfyUI (${base}) took longer than ${job.timeoutMs >= 60_000 ? `${Math.round(job.timeoutMs / 60_000)} minutes` : `${Math.round(job.timeoutMs / 1000)} seconds`}; the ${job.noun} was cancelled. Close other apps to free memory and try again.`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/**
 * Makes a rough sketch with ComfyUI (only the configured local URL is called). Mock image when AI_PROVIDER=mock.
 * When `signal` aborts (Stop pressed, request dropped) or the time runs out, the job is cancelled in ComfyUI.
 */
export async function makeSketchImage(prompt: string, signal?: AbortSignal, timeoutMs = TOTAL_TIMEOUT_MS): Promise<SketchImage> {
  if (imageIsMocked()) return { data: MOCK_PNG, mime: "image/png", model: "mock" };
  if (signal?.aborted) throw stopped("sketch");
  const base = comfyUrl();
  const checkpoint = comfyCheckpoint();
  const image = await runImageJob(base, sketchWorkflow(prompt, randomInt(0, 2 ** 31), checkpoint), {
    noun: "sketch", verb: "draw the sketch", signal, timeoutMs,
    refused: (status, text) => `ComfyUI (${base}) refused the sketch (${status}): ${text || "no details"}. Check that the model "${checkpoint}" is installed (COMFYUI_CHECKPOINT).`,
    noImage: `ComfyUI (${base}) finished the job but returned no image. Check the workflow and the model "${checkpoint}".`,
  });
  return { ...image, model: `comfyui:${checkpoint}` };
}

/** 006 R4: the depth model (ComfyUI-DepthAnythingV2 custom node). Its loader downloads the model the first time. */
export const DEPTH_NODE = "DepthAnything_V2";
export const DEPTH_LOADER = "DownloadAndLoadDepthAnythingV2Model";
export const DEPTH_MODEL = "depth_anything_v2_vits_fp16.safetensors";
export const DEPTH_TIMEOUT_MS = 5 * 60_000;
export const DEPTH_MISSING = "The depth model is not installed in ComfyUI: install the ComfyUI-DepthAnythingV2 custom node (README, Animate) and restart ComfyUI. Moves without depth still work.";

/** The depth workflow: the uploaded still in, its depth map (white = near) out. */
export function depthWorkflow(imageName: string) {
  return {
    "1": { class_type: "LoadImage", inputs: { image: imageName } },
    "2": { class_type: DEPTH_LOADER, inputs: { model: DEPTH_MODEL } },
    "3": { class_type: DEPTH_NODE, inputs: { da_model: ["2", 0], images: ["1", 0] } },
    "4": { class_type: "SaveImage", inputs: { filename_prefix: "studio-depth", images: ["3", 0] } },
  };
}

/** Whether ComfyUI has the depth node (GET /object_info/<node> is empty when it does not). */
async function hasDepthNode(base: string) {
  const res = await call(base, `/object_info/${DEPTH_NODE}`);
  if (!res.ok) return false;
  const info = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return !!info[DEPTH_NODE];
}

/**
 * 006 R4, R5: the depth map of a still, made by ComfyUI. Uploads the still to ComfyUI's input folder first.
 * Mock image when AI_PROVIDER=mock. Throws DEPTH_MISSING when the node is not installed.
 */
export async function makeDepthImage(still: { data: Buffer; mime: string; name: string }, signal?: AbortSignal, timeoutMs = DEPTH_TIMEOUT_MS): Promise<SketchImage> {
  if (imageIsMocked()) return { data: MOCK_PNG, mime: "image/png", model: "mock" };
  if (signal?.aborted) throw stopped("depth map");
  const base = comfyUrl();
  if (!(await hasDepthNode(base))) throw new Error(DEPTH_MISSING);
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(still.data)], { type: still.mime }), still.name);
  form.append("overwrite", "true");
  const up = await call(base, "/upload/image", { method: "POST", body: form });
  if (!up.ok) throw new Error(`ComfyUI (${base}) refused the still for the depth map (${up.status}).`);
  const { name } = (await up.json()) as { name?: string };
  if (!name) throw new Error(`ComfyUI (${base}) did not name the uploaded still.`);
  const image = await runImageJob(base, depthWorkflow(name), {
    noun: "depth map", verb: "make the depth map", signal, timeoutMs,
    refused: (status, text) => `ComfyUI (${base}) refused the depth map (${status}): ${text || "no details"}. ${DEPTH_MISSING}`,
    noImage: `ComfyUI (${base}) finished the depth job but returned no image.`,
  });
  return { ...image, model: `comfyui:${DEPTH_MODEL}` };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : SDXL at 1344x768/25 steps swapped a 16 GB Mac (11+ min per image, audio dropouts) and timed-out jobs kept running in ComfyUI.
//              The shot's own prompt now comes first and the style after it, so the subject weighs most.
// Impact     : Sketches are 1024x576 at 15 steps; wait up to 15 min; makeSketchImage takes an optional AbortSignal and cancels its own ComfyUI job on abort or timeout (cancelComfyJob). Callers without a signal are unchanged.
//              006 (2026-12-24): the polling is shared (runImageJob) by sketches and depth maps; makeDepthImage uploads a still
//              and runs Depth Anything V2 (R4), and says when the node is missing (R5). Sketch messages are unchanged.
