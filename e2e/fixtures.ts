import { expect, type APIRequestContext } from "@playwright/test";

const ARTICLE =
  "Airports have a limited number of runway movements per hour. To keep traffic safe, busy airports coordinate access with slots, while smaller airfields ask pilots to request prior permission. This article explains how both systems work and why they exist.";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

type Res = { ok(): boolean; text(): Promise<string>; json(): Promise<unknown> };
const ok = async (p: Promise<Res>) => {
  const r = await p;
  if (!r.ok()) throw new Error(await r.text());
  return r.json() as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};

/** Phases 1 to 3 through the API (their own journeys test the UI): a project with approved visual assets. */
export async function approvedAssets(request: APIRequestContext) {
  const { id } = await ok(request.post("/api/projects", { data: { title: "Slots voiceover", text: ARTICLE } }));
  for (const s of ["article", "narrative", "beats", "hooks", "script", "storyboard"]) {
    if (s !== "article") await ok(request.post(`/api/projects/${id}/steps/${s}`, { data: { action: "generate" } }));
    await ok(request.post(`/api/projects/${id}/steps/${s}`, { data: { action: "approve" } }));
  }
  const view = await ok(request.post(`/api/projects/${id}/assets`, { data: { action: "start" } }));
  for (const code of view.checklist as string[]) {
    await ok(request.post(`/api/projects/${id}/media?ref=${code}&name=${code}.png`, { headers: { "content-type": "image/png" }, data: PNG }));
  }
  await ok(request.post(`/api/projects/${id}/assets`, { data: { action: "approve" } }));
  return id as string;
}

/** Phase 4a through the API: the mock voiceover spoken and approved, so the DaVinci package step is open. */
export async function approvedVoiceover(request: APIRequestContext) {
  const id = await approvedAssets(request);
  const started = await ok(request.post(`/api/projects/${id}/voiceover`, { data: { action: "start" } }));
  for (const s of started.steps.voiceover.data.sections as { index: number }[]) {
    await ok(request.post(`/api/projects/${id}/voiceover`, { data: { action: "generate", section: s.index } }));
  }
  await ok(request.post(`/api/projects/${id}/voiceover`, { data: { action: "approve" } }));
  expect(id).toBeTruthy();
  return id;
}

/** 006: Animate started and approved with every shot on "None", so the DaVinci package step is open. */
export async function approvedAnimate(request: APIRequestContext) {
  const id = await approvedVoiceover(request);
  await ok(request.post(`/api/projects/${id}/animate`, { data: { action: "start" } }));
  await ok(request.post(`/api/projects/${id}/animate`, { data: { action: "approve" } }));
  return id;
}
