/**
 * Editing a meal that is already saved.
 *
 * Reopening used to start with no density, so the only basis for a weight change was the displayed
 * number over the previous grams. That is the same arithmetic until grams goes to zero and back:
 * 300 kcal at 5 g became 60 kcal per gram, and 500 g became 30,000 kcal. The stages here are the
 * ones a person walks (photo, edit, save, reopen, edit), because the bug only existed in the last
 * one and a test that began at a clean draft could not see it.
 */
import { describe, expect, it } from "vitest";
import {
  mealTotals,
  reviewItemFromDraft,
  reviewItemFromExisting,
  setCookingFat,
  setGrams,
  type ReviewItem,
} from "./review";

const CHICKEN = {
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
};

type ExistingRow = Parameters<typeof reviewItemFromExisting>[0];

/** The row a save of `CHICKEN`, or of any edited version of it, would leave behind. */
function savedRow(overrides: Partial<ExistingRow> = {}): ExistingRow {
  return {
    id: "row-1",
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
    user_edited: false,
    llm_raw: null,
    ...overrides,
  };
}

describe("editing a saved meal", () => {
  it("gives the same answer before saving and after reopening", () => {
    // (a) 400 g / 400 kcal, (b) corrected to 300 g before saving.
    const before = setGrams(reviewItemFromDraft(CHICKEN), "300");
    expect(before.calories).toBe(300);

    // (c) saved as 300 g / 300 kcal, (d) reopened, (e) corrected to 300 g again.
    const reopened = reviewItemFromExisting(savedRow({ grams: 300, calories: 300, protein_g: 30 }));
    const after = setGrams(reopened, "300");
    expect(after.calories).toBe(300);
    expect(after.protein_g).toBe(30);
  });

  it("keeps the density when grams is emptied, so 5 g is not 60 kcal per gram", () => {
    const reopened = reviewItemFromExisting(savedRow({ grams: 300, calories: 300, protein_g: 30 }));
    const zeroed = setGrams(reopened, "0");
    // No ratio to apply at zero, so the numbers stay as they were. The basis is what matters.
    expect(zeroed.calories).toBe(300);
    expect(zeroed.grams).toBe(0);

    const five = setGrams(zeroed, "5");
    expect(five.calories).toBe(5);
    expect(five.protein_g).toBe(0.5);

    // The old code made this 30,000 kcal, from 300 divided by five grams.
    expect(setGrams(five, "500").calories).toBe(500);
  });

  it("round trips to the saved numbers exactly", () => {
    const reopened = reviewItemFromExisting(savedRow());
    const away = setGrams(setGrams(reopened, "300"), "400");
    expect(away.calories).toBe(400);
    expect(away.protein_g).toBe(40);
  });

  it("does not drift between two routes to the same grams", () => {
    // The case the density exists for: 158 g and 300 kcal do not divide into a whole number.
    const reopened = reviewItemFromExisting(
      savedRow({ grams: 158, calories: 300, protein_g: 10.4 }),
    );
    const oneJump = setGrams(reopened, "316");
    const twoSteps = setGrams(setGrams(reopened, "200"), "316");
    expect(twoSteps.calories).toBe(oneJump.calories);
    expect(twoSteps.protein_g).toBe(oneJump.protein_g);
    expect(setGrams(oneJump, "158").calories).toBeCloseTo(300, 1);
  });

  it("keeps the meal total equal to the sum of its items", () => {
    const items: ReviewItem[] = [
      reviewItemFromExisting(savedRow({ id: "a" })),
      reviewItemFromExisting(savedRow({ id: "b", name: "Rice", grams: 200, calories: 260 })),
      reviewItemFromExisting(savedRow({ id: "c", name: "Salad", grams: 100, calories: 20 })),
    ];
    const edited = items.map((item, index) => setGrams(item, index === 0 ? "250" : "100"));
    const sum = edited.reduce((total, item) => total + item.calories, 0);
    expect(mealTotals(edited).calories).toBeCloseTo(sum, 6);
    expect(edited[0]?.calories).toBe(250);
  });

  it("moves the density with a cooking fat chip, so oil is not lost on the next weigh-in", () => {
    const reopened = reviewItemFromExisting(savedRow());
    const oiled = setCookingFat(reopened, {
      type: "oil",
      amount_tsp: 1,
      kcal_per_tsp: null,
      fat_per_tsp: null,
    });
    expect(oiled.calories).toBe(440);
    // One teaspoon of oil is 40 kcal, so half the plate is 220 kcal and not 200.
    expect(setGrams(oiled, "200").calories).toBe(220);
    // 12 g of fat plus the teaspoon, halved, is 8.25 g; the tenth is a display rounding.
    expect(setGrams(oiled, "200").fat_g).toBeCloseTo(8.25, 0);
  });

  it("returns to the plain density when the fat is turned off", () => {
    const reopened = reviewItemFromExisting(savedRow());
    const oiled = setCookingFat(reopened, {
      type: "oil",
      amount_tsp: 1,
      kcal_per_tsp: null,
      fat_per_tsp: null,
    });
    const plain = setCookingFat(oiled, null);
    expect(plain.calories).toBe(400);
    expect(setGrams(plain, "200").calories).toBe(200);
  });

  it("scales nothing when the saved row has no weight, and never divides by zero", () => {
    const reopened = reviewItemFromExisting(savedRow({ grams: 0 }));
    const typed = setGrams(reopened, "100");
    // No weight on record means no density, so the numbers are the ones that were saved.
    expect(typed.calories).toBe(400);
    expect(Number.isFinite(typed.calories)).toBe(true);
    expect(Number.isFinite(mealTotals([typed]).calories)).toBe(true);
  });
});
