import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { nanoid } from "nanoid";
import { framesFor, parseFields, type TemplateName } from "../../remotion/templates";
import { findShot, updateShots } from "./store";
import { mediaFolder, storeExisting } from "./media";

const run = promisify(execFile);

// The bundle is made once per process (it takes several seconds) and reused for every render.
let bundleCache: Promise<string> | undefined;
export async function serveUrl() {
  bundleCache ??= (async () => {
    const { bundle } = await import("@remotion/bundler");
    return bundle({
      entryPoint: path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "remotion", "index.ts"),
      outDir: fs.mkdtempSync(path.join(os.tmpdir(), "studio-remotion-")),
    });
  })();
  try {
    return await bundleCache;
  } catch (e) {
    bundleCache = undefined; // try again next time
    throw e;
  }
}

// Chrome cannot run from inside ~/Documents (macOS blocks it), so it runs from the user's cache folder.
const chromeCacheDir = path.join(os.homedir(), "Library", "Caches", "content-studio", "chrome-headless-shell");

/**
 * Makes sure Remotion's headless Chrome is downloaded, then keeps a copy of its folder in the cache
 * folder (only when the copy is missing or incomplete: a marker file is written last). Returns the
 * absolute path of the copied executable.
 */
export async function chromeExecutable(ensureBrowser: typeof import("@remotion/renderer").ensureBrowser) {
  let source: string;
  try {
    const status = await ensureBrowser();
    if (status.type !== "local-puppeteer-browser" && status.type !== "user-defined-path") throw new Error("no browser was found or downloaded");
    source = status.path;
  } catch (e) {
    throw new Error(`step download: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const version = /chrome-headless-shell[\\/]([^\\/]+)[\\/]/.exec(source)?.[1] ?? "default";
    const srcDir = path.dirname(source);
    return await ensureChromeCopy(srcDir, path.basename(source), path.join(chromeCacheDir, version, path.basename(srcDir)));
  } catch (e) {
    throw new Error(`step copy: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const copies = new Map<string, Promise<string>>();
const isComplete = (dest: string, exeName: string) => fs.existsSync(path.join(dest, ".copy-complete")) && fs.existsSync(path.join(dest, exeName));

/**
 * Copies Chrome's folder to `dest` (once). Callers in this process share one copy in progress; a copy
 * that is complete (marker file written last) is never touched, so a render running from it is safe.
 * Returns the path of the copied executable.
 */
export function ensureChromeCopy(srcDir: string, exeName: string, dest: string): Promise<string> {
  let p = copies.get(dest);
  if (!p) {
    p = copyChrome(srcDir, exeName, dest).finally(() => copies.delete(dest));
    copies.set(dest, p);
  }
  return p;
}

async function copyChrome(srcDir: string, exeName: string, dest: string) {
  const exe = path.join(dest, exeName);
  if (isComplete(dest, exeName)) return exe;
  const partial = `${dest}.partial-${process.pid}-${nanoid(6)}`;
  try {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.cp(srcDir, partial, { recursive: true }); // async: the server stays responsive while copying
    await fsp.chmod(path.join(partial, exeName), 0o755);
    await fsp.writeFile(path.join(partial, ".copy-complete"), new Date().toISOString());
    if (isComplete(dest, exeName)) return exe; // another process finished first: use theirs
    await fsp.rm(dest, { recursive: true, force: true }); // only an incomplete copy is ever removed
    try {
      await fsp.rename(partial, dest);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (!((code === "ENOTEMPTY" || code === "EEXIST") && isComplete(dest, exeName))) throw e;
    }
    return exe;
  } finally {
    await fsp.rm(partial, { recursive: true, force: true });
  }
}

/** Checks the finished clip with ffprobe: ProRes with an alpha pixel format. Returns what it found. */
export async function probeClip(file: string) {
  // The app may start without Homebrew on its PATH: try the usual places too.
  let stdout = "";
  for (const bin of ["ffprobe", "/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"]) {
    try {
      stdout = (await run(bin, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,profile,pix_fmt,width,height:format=duration", "-of", "json", file])).stdout;
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" || bin.startsWith("/usr/local")) throw new Error(`step probe: ${(e as Error).message}`);
    }
  }
  const j = JSON.parse(stdout) as { streams: { codec_name: string; profile: string; pix_fmt: string; width: number; height: number }[]; format: { duration: string } };
  const v = j.streams[0];
  return { codec: v.codec_name, profile: v.profile, pixFmt: v.pix_fmt, width: v.width, height: v.height, durationSec: Number(j.format.duration) };
}

/**
 * Fills a template with the fields and renders a ProRes 4444 clip with alpha that lasts the shot's
 * duration. Any failure leaves the shot's earlier render untouched.
 */
export async function renderTemplate(projectId: string, code: string, template: { name: TemplateName; fields: Record<string, string> }) {
  const shot = findShot(projectId, code);
  if (shot.assetType !== "animated-template") throw new Error(`Shot ${code} is not an animated template shot.`);
  const props = { durationSec: shot.durationSec, fields: parseFields(template.name, template.fields) };
  const name = `${nanoid(12)}.mov`;
  const out = path.join(mediaFolder(projectId), name);
  try {
    const { ensureBrowser, selectComposition, renderMedia } = await import("@remotion/renderer");
    const browserExecutable = await chromeExecutable(ensureBrowser); // the first time this downloads a headless Chrome
    const url = await serveUrl();
    const composition = await selectComposition({ serveUrl: url, id: template.name, inputProps: props, browserExecutable });
    if (composition.durationInFrames !== framesFor(shot.durationSec)) throw new Error("the template did not take the shot's duration");
    await renderMedia({
      composition, serveUrl: url, inputProps: props, outputLocation: out, browserExecutable,
      codec: "prores", proResProfile: "4444", pixelFormat: "yuva444p10le", imageFormat: "png", logLevel: "error",
    });
    const probe = await probeClip(out);
    if (probe.codec !== "prores" || !/^yuva/.test(probe.pixFmt)) throw new Error(`the clip is ${probe.codec} ${probe.pixFmt}, not ProRes 4444 with alpha`);
  } catch (e) {
    fs.rmSync(out, { force: true });
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`Remotion render failed: ${/^step /.test(msg) ? msg : `step render: ${msg}`}`);
  }
  const mediaId = storeExisting(
    { projectId, role: "render", ref: code, source: "render", ext: ".mov", model: `remotion:${template.name}`, prompt: JSON.stringify(template.fields) },
    out, "video/quicktime", "video",
  );
  updateShots(projectId, { [code]: (s) => ({ ...s, renderId: mediaId, template: { name: template.name, fields: template.fields } }) });
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006 Animate renders with the same Remotion bundle and Chrome copy: serveUrl and chromeExecutable are exported.
// Impact     : No behaviour change for template renders.
