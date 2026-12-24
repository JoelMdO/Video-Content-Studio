import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";

const ARTICLE =
  "Airports have a limited number of runway movements per hour. To keep traffic safe, busy airports coordinate access with slots, while smaller airfields ask pilots to request prior permission. This article explains how both systems work and why they exist.";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** Phases 1 to 3 through the API (their own journeys test the UI): a project with approved visual assets. */
async function approvedAssets(request: APIRequestContext) {
  const ok = async (p: Promise<{ ok(): boolean; text(): Promise<string>; json(): Promise<unknown> }>) => {
    const r = await p;
    if (!r.ok()) throw new Error(await r.text());
    return r.json() as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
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

test("Phase 4a: voiceover takes, re-take, approval, and the DaVinci package", async ({ page, request }) => {
  const id = await approvedAssets(request);
  await page.goto(`/projects/${id}`);

  // the first step not approved yet opens: the voiceover
  await expect(page.getByRole("heading", { name: "Voiceover" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save edits" })).toHaveCount(0);
  await page.getByTestId("voiceover-start").click();
  const sections = page.locator('[data-testid^="vo-section-"]').filter({ has: page.locator('[data-testid^="vo-generate-"]') });
  await expect(sections.first()).toBeVisible();
  const n = await sections.count();
  expect(n).toBeGreaterThanOrEqual(3);

  // approving with silent sections is refused and names them
  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByText(/Cannot approve: \d+ sections have no audio yet/)).toBeVisible();

  // generate all speaks every section, one at a time
  await page.getByTestId("voiceover-generate-all").click();
  await expect(page.getByTestId("voiceover-all-summary")).toContainText(`Done: ${n} of ${n} sections spoken`, { timeout: 60_000 });
  await expect(page.getByTestId("vo-section-audio-0")).toBeVisible();
  await expect(page.getByTestId("vo-section-0").locator("li audio").first()).toBeVisible(); // every sentence has its own player (R6)
  await expect(page.getByTestId("voiceover-generate-all")).toHaveText("Every section has its takes");

  // re-take one sentence: the section is mixed again
  const before = await page.getByTestId("vo-section-audio-0").getAttribute("src");
  await page.getByTestId("vo-retake-0-0").click();
  await expect(page.getByTestId("vo-section-audio-0")).not.toHaveAttribute("src", before!);

  // approve: the package step opens; it is exported, not approved
  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByRole("heading", { name: "DaVinci package" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve & continue" })).toHaveCount(0);
  await page.getByTestId("export-run").click();
  const folder = (await page.getByTestId("export-folder").textContent())!;
  for (const f of ["captions.srt", "timeline.fcpxml", "report.txt", "media", "audio"]) expect(fs.existsSync(path.join(folder, f)), f).toBe(true);
  expect(fs.readdirSync(path.join(folder, "audio"))).toHaveLength(n);
  await expect(page.getByTestId("export-last")).toContainText("Every shot fills its slot.");

  // reopening the voiceover is possible from its step
  await page.getByRole("button", { name: "Voiceover", exact: true }).click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByTestId("vo-retake-0-0")).toBeEnabled();
});

test("Phase 4a: the voice settings card saves the style and refuses a file that is not a recording", async ({ page }) => {
  await page.goto("/settings");
  const card = page.getByTestId("voice-settings");
  await expect(card).toBeVisible();
  await expect(card).toContainText("No reference yet");
  await card.getByRole("checkbox").uncheck();
  await card.getByRole("button", { name: "Save voice" }).click();
  await expect(page.getByTestId("voice-settings-msg")).toHaveText("Saved.");
  await page.reload();
  await expect(page.getByTestId("voice-settings").getByRole("checkbox")).not.toBeChecked();
  // a file that is not a recording is refused
  await page.getByTestId("voice-reference-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByTestId("voice-settings-msg")).toContainText("not an allowed recording");
});
