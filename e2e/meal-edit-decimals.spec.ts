/**
 * A decimal typed into the edit card, one key at a time, at 375 px in the iOS project.
 *
 * The defect was invisible to `fill()`: that sets the value in a single event, so no half-typed
 * string ever reaches the model. A person types "0.", and it was the string between two valid
 * numbers that broke: 0.3 became 3 because the point could not survive a round trip through the
 * number 0, and "0,5" was dropped entirely because Number("0,5") is NaN.
 *
 * So every number below is entered with keystrokes, and the box is checked while it still has
 * focus (which is when it is allowed to hold text rather than a number), and again after a blur
 * (which is when the model's value is what it shows).
 *
 * The model is the only thing stubbed; the meal is written by the app, through the real screen.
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

/** Clears a box and types the text one key at a time, the way a thumb would. */
async function typeInto(page: Page, label: string, text: string): Promise<void> {
  const box = page.getByLabel(label);
  await box.click();
  await box.fill("");
  await box.pressSequentially(text, { delay: 40 });
}

test.describe("a decimal typed into the review screen", () => {
  const account = freshEmail("decimals", "suite");

  test.beforeAll(() => {
    setOpenSignups(true);
  });

  test("holds the point while it is being typed, and saves the number it read", async ({
    page,
    harness,
  }) => {
    watch(page, harness);

    await page.route("**/parse-meal", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", json: PARSED });
    });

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

    await page.getByRole("button", { name: "Add a meal" }).click();
    await page.getByRole("button", { name: /^choose$/i }).click();
    await page.locator('input[data-photo-input="gallery"]').setInputFiles({
      name: "meal.png",
      mimeType: "image/png",
      buffer: PHOTO,
    });
    await page.getByRole("button", { name: "Analyse meal" }).click();

    const protein = page.getByLabel("Protein (g) for item 1");
    const grams = page.getByLabel("Grams of item 1");
    const calories = page.getByLabel("Calories (kcal) for item 1");
    await expect(grams).toHaveValue("400", { timeout: 30_000 });

    // 0.3 to 1.25 to 0.75 on the weight, which rescales every nutrient as it goes.
    await grams.click();
    await grams.fill("");
    await grams.pressSequentially("0.3");
    await expect(grams).toHaveValue("0.3");

    await grams.fill("");
    await grams.pressSequentially("1.25");
    await expect(grams).toHaveValue("1.25");

    await grams.fill("");
    await grams.pressSequentially("0.75");
    await expect(grams).toHaveValue("0.75");

    // 0.3, key by key. The middle assertion is the bug itself: "0." used to be rewritten to "0"
    // before the 3 arrived, and the field ended up at 3.
    await protein.click();
    await protein.fill("");
    await protein.pressSequentially("0.");
    await expect(protein).toHaveValue("0.");
    await protein.pressSequentially("3");
    await expect(protein).toHaveValue("0.3");

    // 0.3 to 0.5: the same box, cleared and retyped, still holds the point.
    await protein.fill("");
    await expect(protein).toHaveValue("");
    await protein.pressSequentially("0.5");
    await expect(protein).toHaveValue("0.5");

    // Leaving the box is when it reads back the model's number rather than the typed text.
    await page.getByLabel("Name of item 1").click();
    await expect(grams).toHaveValue("0.75");
    await expect(protein).toHaveValue("0.5");
    // 400 kcal at 400 g is 1 kcal per gram, so 0.75 g is 0.8 kcal, read out as whole kcal.
    await expect(calories).toHaveValue("1");

    await page.getByRole("button", { name: "Save meal" }).click();
    // The timeline reads a weight in whole grams, so 0.75 g is shown as "1 g". What the save
    // wrote is checked against the row itself, which is where the precision has to be.
    await expect(page.getByText(/Chicken/).first()).toBeVisible({ timeout: 20_000 });

    // What was typed, not what was shown: protein 0.5 arrives as 0.5. The weight column is
    // numeric(8,1), so 0.75 is kept to the one decimal the schema has and lands as 0.8. That is
    // the column's precision, and changing it is a migration, not part of this fix.
    expect(
      sql(
        "select mi.protein_g::numeric(10,2) || '|' || mi.grams::numeric(10,2) from public.meal_items mi join public.meals m on m.id = mi.meal_id join public.profiles p on p.user_id = m.user_id join auth.users u on u.id = p.user_id where mi.name = 'Chicken' and u.email = :'email'",
        { email: account },
      ),
    ).toBe("0.50|0.80");

    // The edit sheet is the other half of the same screen, opened from a saved row.
    await page
      .getByRole("button", { name: /^Actions for / })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await expect(page.getByRole("heading", { name: "Edit this meal" })).toBeVisible();
    // The row is read back through the column, so it is 0.8 here and not the 0.75 that was typed.
    await expect(page.getByLabel("Grams of item 1")).toHaveValue("0.8");

    await typeInto(page, "Protein (g) for item 1", "1.25");
    await expect(page.getByLabel("Protein (g) for item 1")).toHaveValue("1.25");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText(/Chicken/).first()).toBeVisible({ timeout: 20_000 });

    expect(
      sql(
        "select mi.protein_g::numeric(10,2) from public.meal_items mi join public.meals m on m.id = mi.meal_id join public.profiles p on p.user_id = m.user_id join auth.users u on u.id = p.user_id where mi.name = 'Chicken' and u.email = :'email'",
        { email: account },
      ),
    ).toBe("1.30");
    expect(harness.problems).toEqual([]);
    expect(harness.blocked).toEqual([]);
  });
});
