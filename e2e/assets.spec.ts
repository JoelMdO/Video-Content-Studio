import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

const ARTICLE =
  "Airports have a limited number of runway movements per hour. To keep traffic safe, busy airports coordinate access with slots, while smaller airfields ask pilots to request prior permission. This article explains how both systems work and why they exist.";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("R9: asset slots board: brief and sketch, a dropped file, a checklist that shrinks, uploads, approval", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Paste text" }).click();
  await page.locator("input.field").first().fill("Slots and PPR assets");
  await page.locator("textarea").fill(ARTICLE);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("button", { name: "Approve & continue" }).click();
  for (const heading of ["Core narrative", "Beat map", "Hook & bookend", "Script", "Storyboard"]) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await page.getByRole("button", { name: "Generate with AI" }).click();
    const approve = page.getByRole("button", { name: "Approve & continue" });
    await expect(approve).toBeVisible();
    await approve.click();
  }

  await expect(page.getByRole("heading", { name: "Visual assets" })).toBeVisible();
  await page.getByRole("button", { name: "Start visual assets" }).click();
  const count = page.getByTestId("checklist-count");
  await expect(count).toBeVisible();
  const total = Number(await count.textContent());
  expect(total).toBeGreaterThanOrEqual(6);
  await expect(page.getByTestId("slot-S01-01")).toBeVisible();

  // Generate drafts the brief and sketch prompt (no image); Joel edits the prompt and draws the sketch; a sketch is not a final visual
  const slot = page.getByTestId("slot-S01-01");
  await slot.getByRole("button", { name: "Generate brief + sketch prompt" }).click();
  await expect(slot.getByLabel("Brief S01-01")).toHaveValue(/Mock brief for shot S01-01/);
  const prompt = slot.getByLabel("Sketch prompt S01-01");
  await expect(prompt).toHaveValue(/mock subject of shot S01-01/);
  await expect(slot).toContainText("No visual yet");
  await prompt.fill("pilot's hand holding a ticket, close-up");
  await slot.getByRole("button", { name: "Draw sketch" }).click();
  await expect(slot.getByRole("img", { name: "S01-01 sketch" })).toBeVisible();
  await expect(prompt).toHaveValue("pilot's hand holding a ticket, close-up"); // the edit was saved before drawing
  await expect(slot.getByRole("button", { name: "Redraw sketch" })).toBeEnabled();

  // Generate asks before replacing Joel's prompt: cancelling keeps it
  page.once("dialog", (d) => { expect(d.message()).toContain("Replace your sketch prompt for S01-01"); d.dismiss(); });
  await slot.getByRole("button", { name: "Generate brief + sketch prompt" }).click();
  await expect(prompt).toHaveValue("pilot's hand holding a ticket, close-up");

  // the sketch opens large with zoom; Esc closes it
  await slot.getByRole("button", { name: "Open S01-01 sketch large" }).click();
  const viewer = page.getByTestId("image-viewer");
  await expect(viewer.getByRole("img", { name: "S01-01 sketch" })).toBeVisible();
  for (const zoom of ["100%", "200%", "400%", "Fit"]) {
    await viewer.getByRole("button", { name: zoom }).click();
    await expect(viewer.getByRole("button", { name: zoom })).toHaveAttribute("aria-pressed", "true");
  }
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await slot.getByRole("button", { name: "Open S01-01 sketch large" }).click();
  await viewer.click({ position: { x: 5, y: 200 } }); // the dark area beside the image closes it too
  await expect(viewer).toBeHidden();
  await expect(slot).toContainText("Sketch only");
  await expect(count).toHaveText(String(total));

  // Generate all drafts every other shot's brief and sketch prompt, one at a time; nothing is a final visual yet
  const bar = page.getByTestId("generate-all");
  await bar.getByRole("button", { name: `Generate all (${total - 1} shots)` }).click();
  await expect(page.getByTestId("generate-all-summary")).toContainText(`Done: ${total - 1} of ${total - 1} shots generated`, { timeout: 60_000 });
  await expect(page.getByTestId("slot-S01-02").getByLabel("Brief S01-02")).toHaveValue(/Mock brief for shot S01-02/);
  await expect(page.getByTestId("slot-S01-02").getByLabel("Sketch prompt S01-02")).toHaveValue(/mock subject of shot S01-02/);
  await expect(bar.getByRole("button", { name: "Every shot has a brief and sketch prompt" })).toBeDisabled();
  await expect(count).toHaveText(String(total));

  // 005 Draw remaining sketches: a shot without a prompt is skipped and named; an unsaved prompt edit is saved and drawn from
  const drawBar = page.getByTestId("draw-all");
  const drawButton = drawBar.getByRole("button", { name: /^Draw remaining sketches \(\d+\)$/ });
  const n = Number((await drawButton.textContent())!.match(/\((\d+)\)/)![1]);
  expect(n).toBeGreaterThanOrEqual(2);
  await page.getByTestId("slot-S02-01").getByLabel("Sketch prompt S02-01").fill("");
  await expect(page.getByTestId("draw-all-skipped")).toContainText("S02-01");
  await page.getByTestId("slot-S01-02").getByLabel("Sketch prompt S01-02").fill("a pilot's gloved hand on the throttle, close-up");
  await drawBar.getByRole("button", { name: `Draw remaining sketches (${n - 1})` }).click();
  await expect(page.getByTestId("draw-all-summary")).toContainText(`Done: ${n - 1} of ${n - 1} shots drawn`, { timeout: 60_000 });
  await expect(drawBar.getByRole("button", { name: "No sketch left to draw" })).toBeDisabled();
  await expect(page.getByTestId("slot-S01-02")).toContainText("Sketch only");
  await expect(page.getByTestId("slot-S01-02").getByLabel("Sketch prompt S01-02")).toHaveValue("a pilot's gloved hand on the throttle, close-up");
  await expect(page.getByTestId("slot-S02-01")).toContainText("Empty");
  await expect(count).toHaveText(String(total)); // a sketch is not a final visual

  // Joel copies files into the drop folder shown on the board; one matches a shot, one does not
  const drop = (await page.getByTestId("drop-path").textContent())!;
  fs.writeFileSync(path.join(drop, "S01-01-final.png"), PNG);
  fs.writeFileSync(path.join(drop, "notes.txt"), "not a shot");
  await expect(count).toHaveText(String(total - 1), { timeout: 30_000 });
  await expect(slot).toContainText("Final file");
  await expect(slot.getByRole("img", { name: "S01-01 final" })).toBeVisible();
  await expect(page.getByTestId("unmatched")).toContainText("notes.txt");
  expect(fs.existsSync(path.join(drop, "notes.txt"))).toBe(true);
  expect(fs.existsSync(path.join(drop, "S01-01-final.png"))).toBe(false);

  // approval is refused while shots are open, naming them
  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByText(/Cannot approve:.*S01-02/)).toBeVisible();

  // upload a final for every other shot
  const codes = (await page.getByTestId("checklist").locator("span.font-mono").allTextContents());
  expect(codes).toHaveLength(total - 1);
  for (const code of codes) {
    await page.getByLabel(`Upload final for ${code}`).setInputFiles({ name: `${code}.png`, mimeType: "image/png", buffer: PNG });
    await expect(page.getByTestId(`slot-${code}`)).toContainText("Final file");
  }
  await expect(page.getByTestId("checklist")).toContainText(`All ${total} shots have a final visual`);

  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByRole("heading", { name: "Voiceover" })).toBeVisible(); // approval moves on to Phase 4a
  await page.getByRole("button", { name: "Visual assets", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
});
