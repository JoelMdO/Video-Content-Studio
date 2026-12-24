import { POST as uploadPost } from "@/app/api/projects/[id]/media/route";
import { POST as assetsPost } from "@/app/api/projects/[id]/assets/route";
import { POST, GET } from "@/app/api/projects/[id]/steps/[step]/route";
import { PUT as putSettings } from "@/app/api/settings/route";
import { createProject } from "@/lib/projects";

export async function step(id: string, name: string, body: unknown) {
  const res = await POST(
    new Request("http://test/api", { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ id, step: name }) } as unknown as Parameters<typeof POST>[1],
  );
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export async function history(id: string, name: string) {
  const res = await GET(new Request("http://test/api"), { params: Promise.resolve({ id, step: name }) } as unknown as Parameters<typeof GET>[1]);
  return ((await res.json()) as { history: { version: number; source: string; status: string; data: any }[] }).history; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export async function setSettings(models: Record<string, { provider: string; model: string }>, prompts: Record<string, string> = {}) {
  const res = await putSettings(new Request("http://test/api/settings", { method: "PUT", body: JSON.stringify({ models, prompts }) }));
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export function newProject() {
  return createProject({
    title: "Test article",
    language: "en",
    article: { title: "Test article", byline: "", excerpt: "", text: "Some article text.", images: [] },
  });
}

/** Run the mock pipeline up to an approved script. */
export async function projectWithApprovedScript() {
  const id = newProject();
  for (const s of ["article", "narrative", "beats", "hooks", "script"]) {
    if (s !== "article") await step(id, s, { action: "generate" });
    const r = await step(id, s, { action: "approve" });
    if (r.status !== 200) throw new Error(`approve ${s}: ${r.json.error}`);
  }
  return id;
}


/** Mock pipeline up to an approved storyboard. */
export async function projectWithApprovedStoryboard() {
  const id = await projectWithApprovedScript();
  await step(id, "storyboard", { action: "generate" });
  const r = await step(id, "storyboard", { action: "approve" });
  if (r.status !== 200) throw new Error(`approve storyboard: ${r.json.error}`);
  return id;
}

/** Mock pipeline up to started assets. `edit` can change the storyboard before it is approved. */
export async function projectWithAssets(edit?: (board: any) => void) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const id = await projectWithApprovedScript();
  const gen = await step(id, "storyboard", { action: "generate" });
  if (edit) {
    const board = gen.json.steps.storyboard.data;
    edit(board);
    await step(id, "storyboard", { action: "save", data: board });
  }
  const ok = await step(id, "storyboard", { action: "approve" });
  if (ok.status !== 200) throw new Error(`approve storyboard: ${ok.json.error}`);
  const { POST } = await import("@/app/api/projects/[id]/assets/route");
  const r = await POST(new Request("http://test/api", { method: "POST", body: JSON.stringify({ action: "start" }) }), { params: Promise.resolve({ id }) } as never);
  if (r.status !== 200) throw new Error("start assets failed");
  return id;
}

export async function assets(id: string, body: unknown) {
  const headers = { origin: "http://localhost:3000", host: "localhost:3000" }; // as the studio page sends it
  const res = await assetsPost(new Request("http://localhost:3000/api", { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export async function projectSteps(id: string) {
  const { GET } = await import("@/app/api/projects/[id]/route");
  const res = await GET(new Request("http://test/api"), { params: Promise.resolve({ id }) } as never);
  return ((await res.json()) as any).steps; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Uploads a file the way the board does: the raw file is the body, ref and name are in the query. */
export async function uploadRaw(id: string, file: { name: string; type: string; body: BodyInit | ReadableStream<Uint8Array> }, ref = "S01-01", extra: Record<string, string> = {}) {
  const url = `http://test/api?ref=${encodeURIComponent(ref)}&name=${encodeURIComponent(file.name)}`;
  const init: RequestInit & { duplex?: "half" } = { method: "POST", headers: { "content-type": file.type, ...extra }, body: file.body as BodyInit };
  if (file.body instanceof ReadableStream) init.duplex = "half";
  const res = await uploadPost(new Request(url, init), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Mock pipeline up to approved assets: every shot gets an uploaded final (PNG bytes, or `files[code]` when given). */
export async function projectWithApprovedAssets(files: Record<string, { name: string; type: string; body: BodyInit }> = {}) {
  const id = await projectWithAssets();
  const codes = (await assets(id, { action: "scan" })).json.checklist as string[];
  for (const c of codes) {
    const up = await uploadRaw(id, files[c] ?? { name: `${c}.png`, type: "image/png", body: Buffer.from("89504e470d0a1a0a", "hex") }, c);
    if (up.status !== 200) throw new Error(`upload ${c}: ${up.json.error}`);
  }
  const ok = await assets(id, { action: "approve" });
  if (ok.status !== 200) throw new Error(`approve assets: ${ok.json.error}`);
  return id;
}

export async function voiceover(id: string, body: unknown) {
  const { POST } = await import("@/app/api/projects/[id]/voiceover/route");
  const res = await POST(new Request("http://test/api", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Mock pipeline up to an approved voiceover (mock takes for every section): Animate is open. */
export async function projectWithApprovedVoiceover(files: Record<string, { name: string; type: string; body: BodyInit }> = {}) {
  const id = await projectWithApprovedAssets(files);
  const started = await voiceover(id, { action: "start" });
  if (started.status !== 200) throw new Error(`voiceover start: ${started.json.error}`);
  for (const s of started.json.steps.voiceover.data.sections as { index: number }[]) {
    const r = await voiceover(id, { action: "generate", section: s.index });
    if (r.status !== 200) throw new Error(`voiceover generate: ${r.json.error}`);
  }
  const ok = await voiceover(id, { action: "approve" });
  if (ok.status !== 200) throw new Error(`voiceover approve: ${ok.json.error}`);
  return id;
}

/** 006: POST /api/projects/[id]/animate. */
export async function animate(id: string, body: unknown, signal?: AbortSignal) {
  const { POST } = await import("@/app/api/projects/[id]/animate/route");
  const headers = { origin: "http://localhost:3000", host: "localhost:3000" }; // as the studio page sends it
  const res = await POST(new Request("http://localhost:3000/api", { method: "POST", headers, body: JSON.stringify(body), signal }), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** 006: Animate started and approved with every shot on "none", so the package can be exported. */
export async function approveAnimate(id: string) {
  for (const action of ["start", "approve"]) {
    const r = await animate(id, { action });
    if (r.status !== 200) throw new Error(`animate ${action}: ${r.json.error}`);
  }
}

export async function exportAction(id: string, action: string, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/projects/[id]/export/route");
  const res = await POST(new Request("http://localhost:3000/api", { method: "POST", headers, body: JSON.stringify({ action }) }), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
