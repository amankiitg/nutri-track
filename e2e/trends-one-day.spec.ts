/**
 * Trends at 375 px: a day with only today in it, and a week with seven.
 *
 * The bugs were visible only with data: a one-day period drew the target line as a dot, and the
 * Macros card said "Nothing logged" beside calorie and fibre bars for the same day. The
 * sign-up is the real one; the meals are planted with SQL for this account only, one per day, so
 * the period has the days it needs without a photo and a model call per meal.
 */
import { mkdirSync } from "node:fs";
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

const SHOTS = ".e2e/shots";
mkdirSync(SHOTS, { recursive: true });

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

async function signUp(page: Page, account: string): Promise<void> {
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
}

/**
 * Plants one lunch per day for this account, counting back from the profile's own today.
 *
 * The local_date trigger reads the profile's timezone, so the date is built in that zone rather
 * than in the runner's; a meal placed at 17:00 local is in that day wherever the test runs.
 */
function seedDays(email: string, count: number): void {
  sql(
    `with u as (
      select p.user_id, p.timezone
      from public.profiles p
      join auth.users x on x.id = p.user_id
      where x.email = :'email'
    ),
    days as (
      select u.user_id, u.timezone,
             ((now() at time zone u.timezone)::date - n) as day
      from u, generate_series(0, :'count'::int - 1) as n
    ),
    m as (
      insert into public.meals (user_id, eaten_at, meal_type, source, input_fingerprint)
      select user_id, (day + time '17:00') at time zone timezone, 'lunch', 'text',
             'e2e-trends-' || day
      from days
      returning id
    )
    insert into public.meal_items (meal_id, name, grams, calories, protein_g, carbs_g, fat_g,
                                    fiber_g, sugar_g, sodium_mg)
    select m.id, 'E2E lunch', 400, 1800, 100, 225, 55, 25, 20, 800 from m;`,
    { email, count: String(count) },
  );
}

/** How wide the target line's own SVG geometry is, in px. */
function targetSpanPx(line: ReturnType<Page["locator"]>): Promise<number> {
  return line.evaluate((node) => {
    const el = node as SVGLineElement;
    return Math.abs(Number(el.getAttribute("x2")) - Number(el.getAttribute("x1")));
  });
}

function widthOf(surface: ReturnType<Page["locator"]>): Promise<number> {
  return surface.evaluate((node) => (node as SVGElement).getBoundingClientRect().width);
}

async function openTrends(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Trends" }).click();
  await expect(page.getByRole("heading", { name: "Trends" })).toBeVisible();
  await expect(page.getByText("Calories by day")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Fibre by day")).toBeVisible();
  await expect(page.getByText("Macros over time")).toBeVisible();
}

test.describe("Trends with only today logged", () => {
  const account = freshEmail("trends1", "suite");

  test.beforeAll(() => {
    setOpenSignups(true);
  });

  test("every card draws today and none says nothing was logged", async ({ page, harness }) => {
    watch(page, harness);
    await signUp(page, account);
    seedDays(account, 1);

    await openTrends(page);

    // The default is the rolling seven days, so a Monday is not an empty calendar week.
    await expect(page.getByRole("radio", { name: "7 days", exact: true })).toBeChecked();

    // No card claims the period is empty while a bar is drawn beside it.
    await expect(page.getByText(/Nothing logged/)).toHaveCount(0);

    // Calories and fibre: a bar, a full-width target line, and today marked in progress.
    for (const title of ["Calories by day", "Fibre by day"]) {
      const card = page.locator("div.card-soft", { hasText: title });
      await expect(card.locator(".recharts-bar-rectangle path").last()).toBeVisible();
      // A horizontal SVG line has no height, so visibility is not the test here: its own x
      // extent is, read off the element. A one-day period used to draw a dot at the centre.
      const span = await targetSpanPx(card.locator(".recharts-reference-line-line").first());
      const plotWidth = await widthOf(card.locator(".recharts-surface").first());
      expect(await card.locator(".recharts-reference-line-line").count()).toBe(1);
      expect(span).toBeGreaterThan(plotWidth * 0.7);
      await expect(card.getByText(/\* Today is still in progress/)).toBeVisible();
    }
    // Today's tick carries the asterisk in every chart that has a tick.
    expect(
      await page
        .locator(".recharts-xAxis .recharts-cartesian-axis-tick-value", { hasText: "*" })
        .count(),
    ).toBeGreaterThanOrEqual(2);

    // Macros: the donut has today's shape rather than an empty-period message.
    await expect(page.locator(".recharts-pie-sector path").first()).toBeVisible();
    await expect(
      page.getByText("Today is still in progress. Figures start tomorrow."),
    ).toBeVisible();

    await page.screenshot({ path: `${SHOTS}/trends-one-day-375.png`, fullPage: true });
    expect(harness.problems).toEqual([]);
    expect(harness.blocked).toEqual([]);
  });
});

test.describe("Trends with seven days logged", () => {
  const account = freshEmail("trends7", "suite");

  test.beforeAll(() => {
    setOpenSignups(true);
  });

  test("draws seven bars, the full-width target line, and today marked", async ({
    page,
    harness,
  }) => {
    watch(page, harness);
    await signUp(page, account);
    seedDays(account, 7);

    await openTrends(page);

    await expect(page.getByRole("radio", { name: "7 days", exact: true })).toBeChecked();
    await expect(page.getByText(/Nothing logged/)).toHaveCount(0);

    const calories = page.locator("div.card-soft", { hasText: "Calories by day" });
    await expect(calories.locator(".recharts-bar-rectangle path")).toHaveCount(7);
    const lineWidth = await targetSpanPx(calories.locator(".recharts-reference-line-line").first());
    const plotWidth = await widthOf(calories.locator(".recharts-surface").first());
    // The target spans the plot, not a point at its centre.
    expect(lineWidth).toBeGreaterThan(plotWidth * 0.7);

    await expect(page.getByText(/\* Today is still in progress/).first()).toBeVisible();
    await expect(page.locator(".recharts-pie-sector path").first()).toBeVisible();

    await page.screenshot({ path: `${SHOTS}/trends-seven-day-375.png`, fullPage: true });
    expect(harness.problems).toEqual([]);
    expect(harness.blocked).toEqual([]);
  });
});
