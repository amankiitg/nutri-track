/**
 * Editing a meal that is already saved, through the real screen.
 *
 * The bug this covers lived between two valid states, not at a clean start: a meal logged from a
 * photo, corrected before saving, then reopened and corrected again. Reopening an item used to lose
 * its density, so a weight change went through zero and back and the calories followed the old
 * number divided by the tiny weight: 300 kcal at 5 g became 60 kcal per gram, and 500 g became
 * 30,000 kcal. A test that started from a saved row would not have seen it either, because the row
 * has to be written by the app for the reopen path to be the real one.
 *
 * The model is the only thing stubbed: the parse request is answered with a fixed meal, because a
 * photo of a plate cannot be analysed in a suite that must not call the model.
 */
import {
  setOpenSignups,
  askState,
  expect,
  freshEmail,
  linkOf,
  mailCount,
  mailTo,
  sql,
  test,
  watch,
} from "./support";
import type { Page } from "@playwright/test";

/** A 1x1 PNG: enough for the sheet to upload something real. */
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** What the service would answer for a photo of chicken: 400 g, 400 kcal. */
const PARSED = {
  items: [
    {
      name: "Chicken",
      quantity: null,
      unit: null,
      grams: 400,
      calories: 400,
      protein_g: 40,
      carbs_g: 10,
      fat_g: 12,
      fiber_g: 0,
      sugar_g: 0,
      sodium_mg: 120,
      confidence: 0.9,
      cooking_fat: null,
      needs_review: false,
      review_reasons: [],
    },
  ],
  meal_type: "lunch",
  source: "photo",
  model: "test-model",
  attempts: 1,
};

async function nextStep(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

/** The six wizard steps, the same answers the sign-in suite uses. */
async function finishOnboarding(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByLabel("Display name").fill("Ada");
  await page.getByLabel("Date of birth").fill("1994-01-01");
  await page.getByLabel("Female").click();
  await nextStep(page);
  await page.getByLabel(/Metric/).click();
  await page.getByLabel("Height").fill("165");
  await page.getByLabel("Weight").fill("70");
  await nextStep(page);
  await page.locator("label").first().click();
  await nextStep(page);
  await page.getByLabel(/Lose weight/).click();
  await page.getByLabel("Target weight").fill("60");
  await page.getByLabel("0.5 kg/week").click();
  await nextStep(page);
  await nextStep(page);
  await page.getByRole("button", { name: "Confirm and save" }).click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

test.describe("editing a saved meal", () => {
  const account = freshEmail("edit", "suite");

  test.beforeAll(() => {
    setOpenSignups(true);
  });

  test("a photo, a correction before saving, then the same correction after reopening", async ({
    page,
    harness,
  }) => {
    watch(page, harness);

    // The model is stubbed, and only the model.
    await page.route("**/parse-meal", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", json: PARSED });
    });

    // Sign up the way a person does, so the meal is written by the app rather than by SQL. The
    // wait is the app's own first request: without it the Continue click can land on markup React
    // has not attached to yet, and the state check reports a screen that never moved.
    const ready = page.waitForResponse((response) => response.url().endsWith("/rpc/open_signups"));
    try {
      await page.goto("/auth");
    } catch (error) {
      if (!String(error).includes("ERR_ABORTED")) throw error;
      await page.goto("/auth");
    }
    await ready;
    await askState(page, account);
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    const before = await mailCount(account);
    await page.getByRole("button", { name: "Email me a link" }).click();
    const mail = await mailTo(account, before);
    await page.goto(linkOf(mail, "magiclink"));
    await page.getByRole("button", { name: "Skip, take me in" }).click();
    await finishOnboarding(page);

    // (a) a photo becomes a reviewed meal.
    await page.getByRole("button", { name: "Add a meal" }).click();
    await page.getByRole("button", { name: /^choose$/i }).click();
    await page.locator('input[data-photo-input="gallery"]').setInputFiles({
      name: "meal.png",
      mimeType: "image/png",
      buffer: PHOTO,
    });

    // The sheet uploads the photo and then asks; the model is the stubbed part only.
    await page.getByRole("button", { name: "Analyse meal" }).click();

    // (b) corrected before saving: 400 g becomes 300 g, so 400 kcal becomes 300.
    const grams = page.getByLabel("Grams of item 1");
    const calories = page.getByLabel("Calories (kcal) for item 1");
    await expect(grams).toHaveValue("400", { timeout: 30_000 });
    await grams.fill("300");
    await expect(calories).toHaveValue("300");

    // (c) saved: the row says 300 g and 300 kcal, and the day says 300.
    await page.getByRole("button", { name: "Save meal" }).click();
    await expect(page.getByText("300 g · 300 kcal")).toBeVisible({ timeout: 20_000 });
    expect(
      sql(
        "select mi.grams::numeric(10,1) || '|' || mi.calories::numeric(10,1) from public.meal_items mi join public.meals m on m.id = mi.meal_id join public.profiles p on p.user_id = m.user_id join auth.users u on u.id = p.user_id where mi.name = 'Chicken' and u.email = :'email'",
        { email: account },
      ),
    ).toBe("300.0|300.0");

    // (d) reopened, and (e) corrected again. Zero and back is the case that used to anchor the
    // numbers to the tiny weight.
    await page
      .getByRole("button", { name: /^Actions for / })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await expect(page.getByRole("heading", { name: "Edit this meal" })).toBeVisible();
    await expect(page.getByLabel("Grams of item 1")).toHaveValue("300");
    await expect(page.getByLabel("Calories (kcal) for item 1")).toHaveValue("300");

    await page.getByLabel("Grams of item 1").fill("0");
    await page.getByLabel("Grams of item 1").fill("5");
    await expect(page.getByLabel("Calories (kcal) for item 1")).toHaveValue("5");
    await page.getByLabel("Grams of item 1").fill("500");
    await expect(page.getByLabel("Calories (kcal) for item 1")).toHaveValue("500");

    // Back to the weight that was saved, and saved again.
    await page.getByLabel("Grams of item 1").fill("300");
    await expect(page.getByLabel("Calories (kcal) for item 1")).toHaveValue("300");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("300 g · 300 kcal")).toBeVisible({ timeout: 20_000 });
    expect(
      sql(
        "select mi.grams::numeric(10,1) || '|' || mi.calories::numeric(10,1) from public.meal_items mi join public.meals m on m.id = mi.meal_id join public.profiles p on p.user_id = m.user_id join auth.users u on u.id = p.user_id where mi.name = 'Chicken' and u.email = :'email'",
        { email: account },
      ),
    ).toBe("300.0|300.0");
    expect(harness.problems).toEqual([]);
    expect(harness.blocked).toEqual([]);
  });
});
