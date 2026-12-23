import { expect, test } from "@playwright/test";

const ARTICLE =
  "Airports have a limited number of runway movements per hour. To keep traffic safe, busy airports coordinate access with slots, while smaller airfields ask pilots to request prior permission. This article explains how both systems work and why they exist.";

test("R10: the board shows one column per section and Joel can add, edit, delete and reorder shots", async ({ page }) => {
  // new project from pasted text, then mock steps up to an approved script
  await page.goto("/");
  await page.getByRole("button", { name: "Paste text" }).click();
  await page.locator("input.field").first().fill("Slots and PPR");
  await page.locator("textarea").fill(ARTICLE);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Article" })).toBeVisible();
  await page.getByRole("button", { name: "Approve & continue" }).click();

  for (const heading of ["Core narrative", "Beat map", "Hook & bookend", "Script"]) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await page.getByRole("button", { name: "Generate with AI" }).click();
    const approve = page.getByRole("button", { name: "Approve & continue" });
    await expect(approve).toBeVisible();
    await approve.click();
  }

  // storyboard is now unlocked
  await expect(page.getByRole("heading", { name: "Storyboard" })).toBeVisible();
  await page.getByRole("button", { name: "Generate with AI" }).click();
  const board = page.getByTestId("board");
  await expect(board).toBeVisible();
  const columns = board.locator("section");
  const count = await columns.count();
  expect(count).toBeGreaterThanOrEqual(3);
  await expect(columns.first()).toContainText("Opening bookend");
  await expect(columns.last()).toContainText("Closing bookend");

  const time0 = page.getByTestId("time-0");
  await expect(time0).toHaveText("shots 6s / narration 6s");

  // edit a shot: text and duration change the column's shot time
  const shot00 = page.getByTestId("shot-0-0");
  await shot00.getByLabel("Visual").fill("A pilot waits at a closed gate");
  const dur = shot00.getByLabel("Duration in seconds");
  await dur.fill("");
  await expect(dur).toHaveValue(""); // clearing does not jump to 1 while typing
  await dur.fill("500");
  await dur.blur();
  await expect(dur).toHaveValue("120"); // clamped on blur
  await dur.fill("5");
  await shot00.getByLabel("Asset type").selectOption("stock");
  await expect(time0).toHaveText("shots 8s / narration 6s");

  // add a shot, then delete it
  await page.getByRole("button", { name: "Add shot to section 1" }).click();
  await expect(page.getByTestId("shot-0-2")).toBeVisible();
  await expect(time0).toHaveText("shots 11s / narration 6s");
  await page.getByTestId("shot-0-2").getByRole("button", { name: "Delete shot" }).click();
  await expect(page.getByTestId("shot-0-2")).toHaveCount(0);
  await expect(time0).toHaveText("shots 8s / narration 6s");

  // reorder: moving shot 1 down puts the edited shot second
  await shot00.getByRole("button", { name: "Move shot down" }).click();
  await expect(page.getByTestId("shot-0-1").getByLabel("Visual")).toHaveValue("A pilot waits at a closed gate");

  // save as a new version, then approve
  await page.getByRole("button", { name: "Save edits" }).click();
  await expect(page.getByText("Version 2")).toBeVisible();
  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByRole("heading", { name: "Visual assets" })).toBeVisible(); // moves on to Phase 3
  await page.getByRole("button", { name: "Storyboard" }).click();
  await expect(page.getByText("Approved", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
});
