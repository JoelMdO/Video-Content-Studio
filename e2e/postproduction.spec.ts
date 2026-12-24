import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { approvedAssets } from "./fixtures";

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

  // approve: Animate opens (006)
  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByRole("heading", { name: "Animate" })).toBeVisible();

  await test.step("006 R2: one card per still shot, every shot starts with no move", async () => {
    await page.getByRole("button", { name: "Start Animate" }).click();
    await expect(page.getByTestId("move-S01-01")).toBeVisible();
    await expect(page.getByLabel("Move S01-01")).toHaveValue("none");
    await expect(page.getByTestId("move-status-S01-01")).toHaveText("Keeps the still");
  });

  await test.step("006 R3 + R6: pick a move, intensity and focus point, and preview it in the browser", async () => {
    await page.getByLabel("Move S01-01").selectOption("push-in");
    await expect(page.getByTestId("move-status-S01-01")).toHaveText("Not rendered");
    await page.getByLabel("Intensity S01-01").selectOption("medium");
    await expect(page.getByLabel("Intensity S01-01")).toBeEnabled(); // saved: the board is not busy
    const frame = page.getByTestId("move-frame-S01-01");
    const box = (await frame.boundingBox())!;
    await frame.click({ position: { x: box.width * 0.25, y: box.height * 0.75 } });
    await expect(page.getByTestId("move-focus-S01-01")).toHaveAttribute("style", /left: 25%; top: 75%/);
    const still = frame.locator("img").first();
    const before = await still.getAttribute("style");
    await page.getByTestId("move-S01-01").getByRole("button", { name: /^Preview/ }).click();
    await expect(page.getByTestId("move-previewing-S01-01")).toBeVisible();
    await expect.poll(() => still.getAttribute("style")).not.toBe(before); // the picture moves
    await expect(page.getByTestId("move-previewing-S01-01")).toBeHidden({ timeout: 30_000 });
  });

  await test.step("006 R4: a depth move makes its depth map (mock images) and can be previewed", async () => {
    await page.getByLabel("Move S02-01").selectOption("parallax");
    await expect(page.getByTestId("move-depth-S02-01")).toHaveText("Depth map ready.");
    await expect(page.getByTestId("move-S02-01").getByRole("button", { name: /^Preview/ })).toBeEnabled();
  });

  await test.step("006 R9: approval names the moves without a clip", async () => {
    await page.getByRole("button", { name: "Approve & continue" }).click();
    await expect(page.getByText(/Cannot approve:.*S01-01, S02-01/)).toBeVisible();
    await page.getByLabel("Move S02-01").selectOption("none");
  });

  await test.step("006 R7: render the clip", async () => {
    await page.getByTestId("move-S01-01").getByRole("button", { name: "Render clip" }).click();
    await expect(page.getByTestId("move-status-S01-01")).toHaveText("Clip ready", { timeout: 120_000 });
    await expect(page.getByTestId("move-S01-01").getByRole("link", { name: "Open clip" })).toBeVisible();
  });

  // approve: the package step opens; it is exported, not approved
  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByRole("heading", { name: "DaVinci package" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve & continue" })).toHaveCount(0);
  await page.getByTestId("export-run").click();
  const folder = (await page.getByTestId("export-folder").textContent())!;
  for (const f of ["captions.srt", "timeline.fcpxml", "report.txt", "media", "audio"]) expect(fs.existsSync(path.join(folder, f)), f).toBe(true);
  expect(fs.readdirSync(path.join(folder, "audio"))).toHaveLength(n);
  expect(fs.readdirSync(path.join(folder, "media"))).toContain("S01-01.mov"); // 006 R10: the clip replaces the still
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
  await expect(card).toContainText("No English reference yet");
  await card.getByRole("checkbox").uncheck();
  await card.getByRole("button", { name: "Save voice" }).click();
  await expect(page.getByTestId("voice-settings-msg")).toHaveText("Saved.");
  await page.reload();
  await expect(page.getByTestId("voice-settings").getByRole("checkbox")).not.toBeChecked();
  // a file that is not a recording is refused
  await page.getByTestId("voice-reference-input-en").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByTestId("voice-settings-msg")).toContainText("not an allowed recording");
});
