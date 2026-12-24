import { expect, test } from "@playwright/test";
import { approvedAnimate } from "./fixtures";

test("004: make the Spanish version from the DaVinci package page, approve its script, and move between both projects", async ({ page, request }) => {
  const en = await approvedAnimate(request);
  await page.goto(`/projects/${en}`);
  await expect(page.getByRole("heading", { name: "DaVinci package" })).toBeVisible();

  // R1 (F68): with the English script reopened, the button is disabled and says why
  await page.getByRole("button", { name: "Script", exact: true }).click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await page.getByRole("button", { name: "DaVinci package" }).click();
  await expect(page.getByTestId("spanish-version-blocked")).toContainText("Approve the script first");
  await expect(page.getByRole("button", { name: "Make Spanish version" })).toBeDisabled();
  await page.getByRole("button", { name: "Script", exact: true }).click();
  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByRole("heading", { name: "Storyboard" })).toBeVisible(); // approval moved on: no race with the next click
  await page.getByRole("button", { name: "DaVinci package" }).click();

  // R2: the button sits on the package page; it opens the new Spanish project at its draft script
  await page.getByRole("button", { name: "Make Spanish version" }).click();
  await expect(page).not.toHaveURL(new RegExp(`/projects/${en}$`));
  const es = page.url().split("/").pop()!;
  await expect(page.getByRole("heading", { name: "Script" })).toBeVisible();
  // the English page stays mounted but hidden (Cache Components): only look at what is visible
  await expect(page.getByTestId("linked-source").filter({ visible: true })).toHaveText("Spanish version of “Slots voiceover”");
  await expect(page.getByText("[es] Mock narration for section 1.").filter({ visible: true }).first()).toBeVisible();

  // R11: Retranslate replaces one section with a new translation (after a confirm)
  const first = page.locator("textarea").filter({ visible: true }).first();
  await first.fill("Una traducción floja.");
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("retranslate-0").filter({ visible: true }).click();
  await expect(first).toHaveValue("[es] Mock narration for section 1. Replace the mock provider with Ollama to get real text.");

  // R6: approving the script brings in the approved storyboard and visual assets
  await page.getByRole("button", { name: "Approve & continue" }).click();
  await expect(page.getByRole("heading", { name: "Storyboard" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible(); // shown only on an approved step
  await page.getByRole("button", { name: "Visual assets" }).click();
  await expect(page.getByRole("heading", { name: "Visual assets" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible(); // shown only on an approved step

  // R7: the voiceover offers the reference language, Spanish by default
  await page.getByRole("button", { name: "Voiceover", exact: true }).click();
  await page.getByTestId("voiceover-start").filter({ visible: true }).click();
  await expect(page.getByTestId("voiceover-reference-lang").filter({ visible: true })).toHaveValue("es");

  // R10, R3: back to the English project, which now links to its Spanish version instead of making another
  await page.goto(`/projects/${en}`);
  await expect(page.getByTestId("linked-spanish").filter({ visible: true })).toBeVisible();
  await expect(page.getByTestId("spanish-version-open").filter({ visible: true })).toHaveAttribute("href", `/projects/${es}`);
  await expect(page.getByRole("button", { name: "Make Spanish version" })).toHaveCount(0);
});
