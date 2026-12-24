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
  noun: string; // "sketch", "depth map", "AI motion"
  verb: string; // "draw the sketch", "make the depth map"
  refused: (status: number, text: string) => string;
  noImage: string;
  signal?: AbortSignal;
  timeoutMs: number;
  /** 007: collect every image of the job (video frames) instead of the first one. */
  all?: boolean;
  /** 007 R9: sampling progress, from ComfyUI's websocket (best effort: no progress if it does not connect). */
  onProgress?: (value: number, max: number) => void;
};

type ImageRef = { filename: string; subfolder: string; type: string };
const MAX_FRAMES = 400;
/** All frames of one job together (73 draft frames are about 50 MB): a wrong workflow cannot fill the Mac's memory (review F104). */
const MAX_FRAMES_BYTES = 1024 * 1024 * 1024;

async function download(base: string, image: ImageRef) {
  const q = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
  const file = await call(base, `/view?${q}`);
  const mime = file.headers.get("content-type") || "";
  if (!file.ok || !mime.startsWith("image/")) throw new Error(`ComfyUI (${base}) did not return the image (${file.status}).`);
  if (Number(file.headers.get("content-length") || 0) > MAX_IMAGE_BYTES) throw new Error(`ComfyUI (${base}) returned an image over 50 MB; it was refused.`);
  const data = Buffer.from(await file.arrayBuffer());
  if (data.length > MAX_IMAGE_BYTES) throw new Error(`ComfyUI (${base}) returned an image over 50 MB; it was refused.`);
  return { data, mime: mime.split(";")[0] };
}

/**
 * Listens to ComfyUI's websocket for the progress of one job. `ready` settles once it is open (or after 2 s, or on
 * failure), so the job is queued only when its progress can be heard. Any failure just means no progress.
 */
function watchProgress(base: string, clientId: string, promptId: () => string | null, onProgress?: Job["onProgress"]) {
  const none = { ready: Promise.resolve(), close: () => {} };
  if (!onProgress || typeof WebSocket === "undefined") return none;
  let ws: WebSocket | null = null;
  let ready: Promise<void>;
  try {
    ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws?clientId=${encodeURIComponent(clientId)}`);
    const sock = ws;
    ready = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 2000);
      const done = () => { clearTimeout(t); resolve(); };
      sock.addEventListener("open", done, { once: true });
      sock.addEventListener("error", done, { once: true });
    });
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return; // binary messages are image previews
      try {
        const msg = JSON.parse(ev.data) as { type?: string; data?: { value?: number; max?: number; prompt_id?: string } };
        if (msg.type === "progress" && msg.data && msg.data.prompt_id === promptId() && Number.isFinite(msg.data.value) && Number.isFinite(msg.data.max)) {
          onProgress(msg.data.value!, msg.data.max!);
        }
      } catch { /* not JSON: ignore */ }
    };
  } catch {
    return none;
  }
  return { ready, close: () => { try { ws?.close(); } catch { /* already closed */ } } };
}

/** Queues a workflow on ComfyUI and waits for its images (the first, or all with job.all). Abort or timeout cancels the job in ComfyUI. */
async function runJob(base: string, workflow: unknown, job: Job): Promise<{ data: Buffer; mime: string }[]> {
  if (job.signal?.aborted) throw stopped(job.noun);
  const clientId = `studio-${randomInt(0, 2 ** 31)}`;
  let promptId: string | null = null;
  const watch = watchProgress(base, clientId, () => promptId, job.onProgress);
  try {
    await watch.ready;
    const queued = await call(base, "/prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    });
    if (!queued.ok) {
      const text = (await queued.text().catch(() => "")).slice(0, 400);
      throw new Error(job.refused(queued.status, text));
    }
    const { prompt_id } = (await queued.json()) as { prompt_id?: string };
    if (!prompt_id) throw new Error(`ComfyUI (${base}) did not return a job id.`);
    promptId = prompt_id;

    const deadline = Date.now() + job.timeoutMs;
    for (;;) {
      const res = await call(base, `/history/${encodeURIComponent(prompt_id)}`);
      if (res.ok) {
        const history = (await res.json()) as Record<string, { status?: { status_str?: string; completed?: boolean }; outputs?: Record<string, { images?: ImageRef[] }> }>;
        const entry = history[prompt_id];
        if (entry?.status?.status_str === "error") throw new Error(`ComfyUI (${base}) failed to ${job.verb}. Check its console.`);
        const images = Object.values(entry?.outputs ?? {}).flatMap((o) => o.images ?? []);
        const done = !!entry && (entry.status?.completed || entry.status?.status_str === "success");
        if (!images.length && done) throw new Error(job.noImage);
        // a single image is ready as soon as it shows; a set of frames only once the job is complete
        if (images.length && (!job.all || done)) {
          if (images.length > MAX_FRAMES) throw new Error(`ComfyUI (${base}) returned ${images.length} images; at most ${MAX_FRAMES} are accepted.`);
          const out: { data: Buffer; mime: string }[] = [];
          let bytes = 0;
          for (const image of job.all ? images : images.slice(0, 1)) {
            if (job.signal?.aborted) throw stopped(job.noun);
            const got = await download(base, image);
            // frames are written as PNG files and joined by ffmpeg: only PNG is accepted
            if (job.all && got.mime !== "image/png") throw new Error(`ComfyUI (${base}) returned a ${got.mime} frame; only PNG frames are accepted.`);
            bytes += got.data.length;
            if (bytes > MAX_FRAMES_BYTES) throw new Error(`ComfyUI (${base}) returned more than 1 GB of frames; they were refused.`);
            out.push(got);
          }
          return out;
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
  } finally {
    watch.close();
  }
}

/** Queues a workflow and returns its first image. */
async function runImageJob(base: string, workflow: unknown, job: Job) {
  return (await runJob(base, workflow, job))[0];
}

/** Uploads a file to ComfyUI's input folder under the given name; returns the name ComfyUI gave it. */
async function uploadImage(base: string, still: { data: Buffer; mime: string; name: string }, noun: string) {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(still.data)], { type: still.mime }), still.name);
  form.append("overwrite", "true");
  const up = await call(base, "/upload/image", { method: "POST", body: form });
  if (!up.ok) throw new Error(`ComfyUI (${base}) refused the still for the ${noun} (${up.status}).`);
  const { name } = (await up.json()) as { name?: string };
  if (!name) throw new Error(`ComfyUI (${base}) did not name the uploaded still.`);
  return name;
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
  const name = await uploadImage(base, still, "depth map");
  const image = await runImageJob(base, depthWorkflow(name), {
    noun: "depth map", verb: "make the depth map", signal, timeoutMs,
    refused: (status, text) => `ComfyUI (${base}) refused the depth map (${status}): ${text || "no details"}. ${DEPTH_MISSING}`,
    noImage: `ComfyUI (${base}) finished the depth job but returned no image.`,
  });
  return { ...image, model: `comfyui:${DEPTH_MODEL}` };
}

/**
 * 007 AI motion: Wan 2.2 TI2V 5B Turbo (GGUF, through the ComfyUI-GGUF node) image-to-video: 4 steps at CFG 1 (spike T0: the
 * regular 5B took about 3 min per step at 20 steps on Joel's 16 GB M3). File names as downloaded.
 */
export const WAN_MODEL = "Wan2_2-TI2V-5B-Turbo-Q4_K_M.gguf";
export const WAN_ENCODER = "umt5-xxl-encoder-Q4_K_M.gguf";
export const WAN_VAE = "wan2.2_vae.safetensors";
/** Draft size and length for a 16 GB Mac (set by spike T0): sides are multiples of 32, frames are 4n+1 at 24 fps. */
export const WAN_SIZE = { width: 640, height: 352 } as const;
export const WAN_FRAMES = 49;
export const WAN_FPS = 24;
export const WAN_STEPS = 4;
/** CFG 1: the Turbo model needs no negative pass, which halves the work of each step. */
export const WAN_CFG = 1;
export const WAN_TIMEOUT_MS = 60 * 60_000;
/** Part of each AI clip's key: a change here marks earlier AI clips out of date. */
export const WAN_WORKFLOW = `${WAN_MODEL}/${WAN_SIZE.width}x${WAN_SIZE.height}/${WAN_FRAMES}/${WAN_STEPS}/cfg${WAN_CFG}`;
export const WAN_NEGATIVE = "static, still image, blurry, distorted face, deformed hands, extra fingers, warped text, flicker, jitter, low quality, watermark";

/** The Wan 2.2 TI2V 5B image-to-video workflow (ComfyUI's own template, with the GGUF loaders). */
export function wanWorkflow(imageName: string, prompt: string, seed: number) {
  return {
    "1": { class_type: "UnetLoaderGGUF", inputs: { unet_name: WAN_MODEL } },
    "2": { class_type: "CLIPLoaderGGUF", inputs: { clip_name: WAN_ENCODER, type: "wan" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: WAN_VAE } },
    "4": { class_type: "ModelSamplingSD3", inputs: { shift: 8, model: ["1", 0] } },
    "5": { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["2", 0] } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: WAN_NEGATIVE, clip: ["2", 0] } },
    "7": { class_type: "LoadImage", inputs: { image: imageName } },
    "8": { class_type: "Wan22ImageToVideoLatent", inputs: { ...WAN_SIZE, length: WAN_FRAMES, batch_size: 1, vae: ["3", 0], start_image: ["7", 0] } },
    "9": { class_type: "KSampler", inputs: { seed, steps: WAN_STEPS, cfg: WAN_CFG, sampler_name: "uni_pc", scheduler: "simple", denoise: 1, model: ["4", 0], positive: ["5", 0], negative: ["6", 0], latent_image: ["8", 0] } },
    "10": { class_type: "VAEDecode", inputs: { samples: ["9", 0], vae: ["3", 0] } },
    "11": { class_type: "SaveImage", inputs: { filename_prefix: "studio-motion", images: ["10", 0] } },
  };
}

const MODELS_HINT = "the SSD's AI-Models/ComfyUI/models folder (is the SSD connected?) or ComfyUI's own models folder";

/** The choices a ComfyUI loader offers for one input, or null when the node is not installed. */
async function loaderChoices(base: string, node: string, field: string): Promise<string[] | null> {
  const res = await call(base, `/object_info/${node}`);
  if (!res.ok) return null;
  const info = (await res.json().catch(() => ({}))) as Record<string, { input?: { required?: Record<string, unknown[]> } }>;
  const spec = info[node]?.input?.required?.[field];
  if (!spec) return info[node] ? [] : null;
  // older ComfyUI: [[...choices]]; newer: ["COMBO", { options: [...] }]
  if (Array.isArray(spec[0])) return spec[0] as string[];
  const opts = (spec[1] as { options?: unknown } | undefined)?.options;
  return Array.isArray(opts) ? (opts as string[]) : [];
}

/** 007 R7: what AI motion still needs in ComfyUI, in words Joel can act on (empty when ready). */
export async function wanMissing(): Promise<string[]> {
  if (imageIsMocked()) return [];
  const base = comfyUrl();
  const [unet, clip, vae] = await Promise.all([
    loaderChoices(base, "UnetLoaderGGUF", "unet_name"),
    loaderChoices(base, "CLIPLoaderGGUF", "clip_name"),
    loaderChoices(base, "VAELoader", "vae_name"),
  ]);
  const missing: string[] = [];
  if (unet === null || clip === null) missing.push("the ComfyUI-GGUF custom node (README, AI motion), then restart ComfyUI");
  if (unet && !unet.includes(WAN_MODEL)) missing.push(`${WAN_MODEL} in diffusion_models of ${MODELS_HINT}`);
  if (clip && !clip.includes(WAN_ENCODER)) missing.push(`${WAN_ENCODER} in text_encoders of ${MODELS_HINT}`);
  if (vae && !vae.includes(WAN_VAE)) missing.push(`${WAN_VAE} in vae of ${MODELS_HINT}`);
  return missing;
}

export const wanMissingMessage = (missing: string[]) => `AI motion needs, in ComfyUI: ${missing.join("; ")}. Camera moves still work.`;

/**
 * 007 R4, R9: Wan 2.2 image-to-video frames from a still, a motion prompt and a seed (PNG frames at WAN_FPS).
 * Not for the mock provider (the caller makes stand-in frames). Abort or timeout cancels the job in ComfyUI.
 */
export async function makeWanFrames(
  still: { data: Buffer; mime: string; name: string }, prompt: string, seed: number,
  opts: { signal?: AbortSignal; onProgress?: (value: number, max: number) => void; timeoutMs?: number } = {},
) {
  if (opts.signal?.aborted) throw stopped("AI motion");
  const base = comfyUrl();
  const missing = await wanMissing();
  if (missing.length) throw new Error(wanMissingMessage(missing));
  const name = await uploadImage(base, still, "AI motion");
  const frames = await runJob(base, wanWorkflow(name, prompt, seed), {
    noun: "AI motion", verb: "generate the AI motion", signal: opts.signal, timeoutMs: opts.timeoutMs ?? WAN_TIMEOUT_MS, all: true, onProgress: opts.onProgress,
    refused: (status, text) => `ComfyUI (${base}) refused the AI motion (${status}): ${text || "no details"}.`,
    noImage: `ComfyUI (${base}) finished the AI motion but returned no frames.`,
  });
  return { frames: frames.map((f) => f.data), fps: WAN_FPS, model: `comfyui:${WAN_MODEL}` };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : SDXL at 1344x768/25 steps swapped a 16 GB Mac (11+ min per image, audio dropouts) and timed-out jobs kept running in ComfyUI.
//              The shot's own prompt now comes first and the style after it, so the subject weighs most.
// Impact     : Sketches are 1024x576 at 15 steps; wait up to 15 min; makeSketchImage takes an optional AbortSignal and cancels its own ComfyUI job on abort or timeout (cancelComfyJob). Callers without a signal are unchanged.
//              006 (2026-12-24): the polling is shared (runImageJob) by sketches and depth maps; makeDepthImage uploads a still
//              and runs Depth Anything V2 (R4), and says when the node is missing (R5). Sketch messages are unchanged.
//              007 (2026-12-24): runJob can collect every frame and report progress over ComfyUI's websocket; Wan 2.2 TI2V 5B
//              workflow (wanWorkflow), model check naming the missing pieces (wanMissing, R7) and makeWanFrames (R4, R9).
//              Review F104: frames must be PNG and 1 GB at most in all.
//              Spike T0 (2026-12-25): Turbo model, 4 steps at CFG 1, 640x352, 49 frames (Joel chose option B).
