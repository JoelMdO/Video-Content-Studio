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

const stopped = () => new Error("Stopped: the sketch was cancelled.");

/**
 * Makes a rough sketch with ComfyUI (only the configured local URL is called). Mock image when AI_PROVIDER=mock.
 * When `signal` aborts (Stop pressed, request dropped) or the time runs out, the job is cancelled in ComfyUI.
 */
export async function makeSketchImage(prompt: string, signal?: AbortSignal, timeoutMs = TOTAL_TIMEOUT_MS): Promise<SketchImage> {
  if (imageIsMocked()) return { data: MOCK_PNG, mime: "image/png", model: "mock" };
  if (signal?.aborted) throw stopped();
  const base = comfyUrl();
  const checkpoint = comfyCheckpoint();
  const queued = await call(base, "/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: sketchWorkflow(prompt, randomInt(0, 2 ** 31), checkpoint) }),
  });
  if (!queued.ok) {
    const text = (await queued.text().catch(() => "")).slice(0, 400);
    throw new Error(`ComfyUI (${base}) refused the sketch (${queued.status}): ${text || "no details"}. Check that the model "${checkpoint}" is installed (COMFYUI_CHECKPOINT).`);
  }
  const { prompt_id } = (await queued.json()) as { prompt_id?: string };
  if (!prompt_id) throw new Error(`ComfyUI (${base}) did not return a job id.`);

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await call(base, `/history/${encodeURIComponent(prompt_id)}`);
    if (res.ok) {
      const history = (await res.json()) as Record<string, { status?: { status_str?: string; completed?: boolean }; outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }> }>;
      const entry = history[prompt_id];
      if (entry?.status?.status_str === "error") throw new Error(`ComfyUI (${base}) failed to draw the sketch. Check its console.`);
      const image = Object.values(entry?.outputs ?? {}).flatMap((o) => o.images ?? [])[0];
      if (!image && entry && (entry.status?.completed || entry.status?.status_str === "success")) {
        throw new Error(`ComfyUI (${base}) finished the job but returned no image. Check the workflow and the model "${checkpoint}".`);
      }
      if (image) {
        const q = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
        const file = await call(base, `/view?${q}`);
        const mime = file.headers.get("content-type") || "";
        if (!file.ok || !mime.startsWith("image/")) throw new Error(`ComfyUI (${base}) did not return the image (${file.status}).`);
        if (Number(file.headers.get("content-length") || 0) > MAX_IMAGE_BYTES) throw new Error(`ComfyUI (${base}) returned an image over 50 MB; it was refused.`);
        const data = Buffer.from(await file.arrayBuffer());
        if (data.length > MAX_IMAGE_BYTES) throw new Error(`ComfyUI (${base}) returned an image over 50 MB; it was refused.`);
        return { data, mime: mime.split(";")[0], model: `comfyui:${checkpoint}` };
      }
    }
    if (signal?.aborted) {
      await cancelComfyJob(base, prompt_id);
      throw stopped();
    }
    if (Date.now() > deadline) {
      await cancelComfyJob(base, prompt_id);
      throw new Error(`ComfyUI (${base}) took longer than ${timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)} minutes` : `${Math.round(timeoutMs / 1000)} seconds`}; the sketch was cancelled. Close other apps to free memory and try again.`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : SDXL at 1344x768/25 steps swapped a 16 GB Mac (11+ min per image, audio dropouts) and timed-out jobs kept running in ComfyUI.
//              The shot's own prompt now comes first and the style after it, so the subject weighs most.
// Impact     : Sketches are 1024x576 at 15 steps; wait up to 15 min; makeSketchImage takes an optional AbortSignal and cancels its own ComfyUI job on abort or timeout (cancelComfyJob). Callers without a signal are unchanged.
