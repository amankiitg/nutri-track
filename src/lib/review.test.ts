import { describe, expect, it } from "vitest";
import type { MealItemDraft } from "@shared/meal-parse";
import {
  blankReviewItem,
  canSave,
  flagsFor,
  mealTotals,
  reviewItemFromExisting,
  reviewItemFromSaved,
  remainingAfterEdit,
  remainingCalories,
  rescaleForGrams,
  reviewItemFromDraft,
  setGrams,
  setNutrient,
  setQuantity,
  setText,
  toSaveMealArgs,
  toUpdateMealArgs,
  type ReviewItem,
} from "./review";

const DRAFT: MealItemDraft = {
  name: "White rice",
  quantity: 1,
  unit: "cup",
  grams: 150,
  calories: 200,
  protein_g: 4,
  carbs_g: 44,
  fat_g: 0.4,
  fiber_g: 0.6,
  sugar_g: 0.1,
  sodium_mg: 2,
  confidence: 0.4,
  cooking_fat: null,
  needs_review: false,
  review_reasons: [],
};

function item(overrides: Partial<ReviewItem> = {}): ReviewItem {
  // Built through the draft rather than spread over a finished item, because the density a grams
  // change scales from is computed from the draft. Overriding `grams` afterwards would leave the
  // density describing a different portion than the one on screen, which is not a state the app
  // can reach: every real path that changes grams goes through `rescaleForGrams`.
  const merged = { ...DRAFT, ...overrides };
  return { ...reviewItemFromDraft(merged), ...overrides };
}

describe("rescaleForGrams — the rule", () => {
  it("scales every nutrient by the ratio when the portion changes", () => {
    const doubled = rescaleForGrams(item(), 300);
    expect(doubled.grams).toBe(300);
    expect(doubled.calories).toBe(400);
    expect(doubled.protein_g).toBe(8);
    expect(doubled.carbs_g).toBe(88);
    expect(doubled.fat_g).toBe(0.8);
    expect(doubled.fiber_g).toBe(1.2);
  });

  it("keeps a nutrient a user typed, as a rate, when the portion changes again", () => {
    // The scenario the rule exists to answer:
    //   150 g / 200 kcal -> user doubles it to 300 g -> 400 kcal
    //   -> user corrects the calories to 380  (380 kcal *at 300 g*)
    //   -> user changes the portion to 450 g  -> 380 * 1.5 = 570
    const doubled = rescaleForGrams(item(), 300);
    expect(doubled.calories).toBe(400);

    const corrected = setNutrient(doubled, "calories", "380");
    expect(corrected.calories).toBe(380);
    expect(corrected.grams).toBe(300);
    // A direct nutrient edit rescales nothing.
    expect(corrected.protein_g).toBe(doubled.protein_g);
    expect(corrected.carbs_g).toBe(doubled.carbs_g);

    const bigger = rescaleForGrams(corrected, 450);
    expect(bigger.calories).toBe(570);
    expect(bigger.protein_g).toBe(12);
  });

  it("does not freeze an edited nutrient: one card describes one plate of food", () => {
    // The rejected alternative. If 380 were locked while the macros scaled, the card
    // would show a portion's macros beside another portion's calories.
    const corrected = setNutrient(rescaleForGrams(item(), 300), "calories", "380");
    const bigger = rescaleForGrams(corrected, 450);
    expect(bigger.calories * 0.8).toBeCloseTo(456, 0); // still consistent with 350 g
    expect(bigger.grams).toBe(450);
  });

  it("leaves name, unit and quantity alone: those are the user's own description", () => {
    const described = setQuantity(
      setText(setText(item(), "unit", "bowl"), "name", "Rice bowl"),
      "2",
    );
    const bigger = rescaleForGrams(described, 300);
    expect(bigger.name).toBe("Rice bowl");
    expect(bigger.unit).toBe("bowl");
    expect(bigger.quantity).toBe(2);
  });

  it("marks the item as edited, since a person changed it", () => {
    expect(rescaleForGrams(item(), 300).userEdited).toBe(true);
  });

  it("scales nothing when there is no basis to scale from", () => {
    const weightless = item({ grams: null, calories: 200 });
    const given = rescaleForGrams(weightless, 300);
    expect(given.grams).toBe(300);
    expect(given.calories).toBe(200);
  });

  it.each([[0], [null]])("scales nothing from a basis of %s grams", (basis) => {
    const odd = item({ grams: basis, calories: 200, protein_g: 4 });
    const given = rescaleForGrams(odd, 300);
    expect(given.calories).toBe(200);
    expect(given.protein_g).toBe(4);
  });

  it.each([[0], [null]])("scales nothing to %s grams, which has no ratio", (next) => {
    const unchanged = rescaleForGrams(item(), next);
    expect(unchanged.calories).toBe(200);
    expect(unchanged.grams).toBe(next);
  });

  it("is a no-op when the gram value does not actually change", () => {
    expect(rescaleForGrams(item(), 150).calories).toBe(200);
  });

  it("leaves a null nutrient null rather than inventing a zero", () => {
    const unknown = item({ fiber_g: null, sugar_g: null });
    const doubled = rescaleForGrams(unknown, 300);
    expect(doubled.fiber_g).toBeNull();
    expect(doubled.sugar_g).toBeNull();
  });

  it("rounds to the precision the columns store", () => {
    const third = rescaleForGrams(item({ grams: 150, calories: 100, protein_g: 10 }), 100);
    expect(third.calories).toBe(66.7);
    expect(third.protein_g).toBe(6.7);
  });
});

describe("setGrams", () => {
  it("scales when a number is typed", () => {
    expect(setGrams(item(), "300").calories).toBe(400);
  });

  it("clears the weight without scaling when the field is emptied", () => {
    const cleared = setGrams(item(), "");
    expect(cleared.grams).toBeNull();
    expect(cleared.calories).toBe(200);
  });

  it("ignores nonsense rather than turning it into NaN", () => {
    expect(setGrams(item(), "abc").grams).toBe(150);
  });

  it("refuses a negative weight", () => {
    expect(setGrams(item(), "-50").grams).toBe(0);
  });
});

describe("setQuantity", () => {
  // The bug: Portion changed, the item was marked "Edited by you", and Grams and every nutrient
  // stayed exactly where they were. A half cup saved as a whole cup, silently.
  const halfCup = reviewItemFromDraft({ ...DRAFT, quantity: 0.5, grams: 125, calories: 60 });

  it("scales the weight and the nutrients by the portion ratio", () => {
    const doubled = setQuantity(halfCup, "1");

    // 0.5 cup / 125 g / 60 kcal becomes 1 cup / 250 g / 120 kcal.
    expect(doubled.quantity).toBe(1);
    expect(doubled.grams).toBe(250);
    expect(doubled.calories).toBe(120);
  });

  it("lands on the same numbers a grams change would, because it is the same rule", () => {
    // Doubling the portion and doubling the grams are the same edit. If these ever disagree, one
    // of the two fields is describing a different plate from the other.
    const byPortion = setQuantity(halfCup, "1");
    const byGrams = setGrams(halfCup, "250");

    expect(byPortion.grams).toBe(byGrams.grams);
    expect(byPortion.calories).toBe(byGrams.calories);
    expect(byPortion.protein_g).toBe(byGrams.protein_g);
  });

  it("scales nothing when the portion is emptied, because there is no ratio", () => {
    const cleared = setQuantity(halfCup, "");

    expect(cleared.quantity).toBeNull();
    expect(cleared.grams).toBe(125);
    expect(cleared.calories).toBe(60);
  });

  it("scales nothing when there is no weight to scale", () => {
    const noWeight = reviewItemFromDraft({ ...DRAFT, quantity: 1, grams: null });
    const changed = setQuantity(noWeight, "2");

    expect(changed.quantity).toBe(2);
    expect(changed.grams).toBeNull();
    expect(changed.calories).toBe(DRAFT.calories);
  });

  it("still marks the item as edited, whichever branch it took", () => {
    expect(setQuantity(halfCup, "").userEdited).toBe(true);
    expect(setQuantity(halfCup, "1").userEdited).toBe(true);
  });
});

describe("setNutrient", () => {
  it("sets the field, marks the item edited, and touches nothing else", () => {
    const edited = setNutrient(item(), "protein_g", "12.5");
    expect(edited.protein_g).toBe(12.5);
    expect(edited.calories).toBe(200);
    expect(edited.carbs_g).toBe(44);
    expect(edited.userEdited).toBe(true);
  });

  it.each([["fiber_g"], ["sugar_g"], ["sodium_mg"]])("lets %s be emptied to unknown", (field) => {
    const edited = setNutrient(item(), field as "fiber_g", "  ");
    expect(edited[field as "fiber_g"]).toBeNull();
  });

  it.each([["calories"], ["protein_g"], ["carbs_g"], ["fat_g"]])(
    "refuses to empty %s, which is NOT NULL in the database",
    (field) => {
      // A zero is a lie, but an empty string reaching a NOT NULL numeric column would
      // be an error the user cannot act on.
      expect(setNutrient(item(), field as "calories", "")[field as "calories"]).toBe(0);
    },
  );

  it("ignores a partial entry rather than committing NaN", () => {
    expect(setNutrient(item(), "calories", "-").calories).toBe(200);
  });
});

describe("the derived flags", () => {
  it("clears the warning once the user corrects the numbers", () => {
    // 4 g protein is 16 kcal against a claimed 200: a mismatch the model flagged.
    const mismatched = item({ calories: 200, protein_g: 4, carbs_g: 0, fat_g: 0 });
    expect(flagsFor(mismatched).needsReview).toBe(true);
    expect(flagsFor(mismatched).reasons[0]).toContain("Calories do not match");

    const corrected = setNutrient(mismatched, "carbs_g", "46");
    expect(flagsFor(corrected).needsReview).toBe(false);
    expect(flagsFor(corrected).reasons).toEqual([]);
  });

  it("raises a warning when a bigger portion crosses the calorie ceiling", () => {
    const modest = item({ grams: 100, calories: 1500, protein_g: 100, carbs_g: 100, fat_g: 60 });
    expect(flagsFor(modest).needsReview).toBe(false);
    // 1500 kcal at 100 g, scaled to 400 g, is 6000 kcal in one item.
    const huge = rescaleForGrams(modest, 400);
    expect(huge.calories).toBe(6000);
    expect(flagsFor(huge).reasons.join(" ")).toContain("kcal for one item");
  });
});

describe("mealTotals", () => {
  it("sums the items", () => {
    const totals = mealTotals([item(), item({ calories: 100, protein_g: 6, fiber_g: null })]);
    expect(totals.calories).toBe(300);
    expect(totals.protein_g).toBe(10);
    // The second item's fibre is unknown, so it adds nothing to the first item's 0.6.
    expect(totals.fiber_g).toBe(0.6);
  });

  it("treats an unknown nutrient as contributing nothing", () => {
    expect(mealTotals([item({ sodium_mg: null })]).sodium_mg).toBe(0);
  });

  it("is all zeroes for an empty meal", () => {
    expect(mealTotals([]).calories).toBe(0);
  });
});

describe("remainingCalories", () => {
  // The first argument is what is left of the day *before* this meal, not the day's target.
  // These tests could not see the defect because they only ever fed it a target: on a day
  // with nothing logged the two are the same number, and the arithmetic is identical.
  it("subtracts the meal from what is left of today", () => {
    // The phone's own numbers: 408 left, a 130 kcal meal, 278 left.
    expect(remainingCalories(408, mealTotals([item({ calories: 130 })]))).toBe(278);
  });

  it("goes negative when the meal is bigger than what is left", () => {
    expect(remainingCalories(100, mealTotals([item({ calories: 250 })]))).toBe(-150);
  });
});

describe("converting a saved row for an edit, rather than a copy", () => {
  const row = {
    id: "row-1",
    name: "Chicken salad",
    quantity: null,
    unit: null,
    grams: 300,
    calories: 420,
    protein_g: 35,
    carbs_g: 12,
    fat_g: 24,
    fiber_g: 3,
    sugar_g: 2,
    sodium_mg: 600,
    confidence: 0.8,
    user_edited: false,
    llm_raw: { name: "Chicken salad", calories: 420 },
  };

  it("keeps what the model said, which the copy path deliberately drops", () => {
    const edited = reviewItemFromExisting(row);

    expect(edited.llmRaw).toEqual(row.llm_raw);
    expect(edited.userEdited).toBe(false);
  });

  it("remembers the row it came from, so the save can update rather than insert", () => {
    expect(reviewItemFromExisting(row).existingItemId).toBe("row-1");
  });

  it("keeps a correction the person made earlier marked as theirs", () => {
    expect(reviewItemFromExisting({ ...row, user_edited: true }).userEdited).toBe(true);
  });

  it("claims no row when the meal is being copied into a new one", () => {
    // The two converters look interchangeable and are not: a copy produces a new meal, so its
    // items must not name an existing row, and its numbers are the person's rather than the
    // model's.
    const copied = reviewItemFromSaved({ ...row, confidence: 0.8 });

    expect(copied.existingItemId).toBeNull();
    expect(copied.llmRaw).toBeNull();
    expect(copied.userEdited).toBe(true);
  });

  it("names the row it updates, and leaves the key out entirely for a new item", () => {
    const args = toSaveMealArgs({
      items: [
        { ...blankReviewItem(), id: "a", existingItemId: "row-1" },
        { ...blankReviewItem(), id: "b", existingItemId: null },
      ],
      mealType: "lunch",
      source: "photo",
      eatenAt: new Date("2026-10-02T12:00:00Z"),
      notes: null,
      photoPaths: [],
      photoHashes: [],
      inputFingerprint: "fp",
      idempotencyKey: "key",
    });

    expect(args._items[0]?.["existing_item_id"]).toBe("row-1");
    // Absent rather than null: the RPC distinguishes an item to update from one to insert by
    // whether the key is there, the same way it does for `llm_raw`.
    expect(args._items[1]).not.toHaveProperty("existing_item_id");
  });
});

describe("canSave", () => {
  it("needs at least one item", () => {
    expect(canSave([])).toBe(false);
    expect(canSave([item()])).toBe(true);
  });

  it("refuses an item without a name", () => {
    expect(canSave([item({ name: "   " })])).toBe(false);
  });
});

describe("toSaveMealArgs", () => {
  const base = {
    items: [item()],
    mealType: "lunch" as const,
    source: "photo" as const,
    eatenAt: new Date("2026-03-02T12:05:00.000Z"),
    notes: "half portion",
    photoPaths: ["user-1/a.jpg"],
    photoHashes: ["hash-a"],
    inputFingerprint: "fp-1",
    idempotencyKey: "6f1c2f9e-0000-4000-8000-000000000001",
  };

  it("builds the _meal argument the RPC reads", () => {
    expect(toSaveMealArgs(base)._meal).toEqual({
      eaten_at: "2026-03-02T12:05:00.000Z",
      meal_type: "lunch",
      source: "photo",
      notes: "half portion",
      photo_paths: ["user-1/a.jpg"],
      photo_hashes: ["hash-a"],
      input_fingerprint: "fp-1",
      idempotency_key: "6f1c2f9e-0000-4000-8000-000000000001",
    });
  });

  it("includes the raw model item so what the model claimed is on the record", () => {
    expect(toSaveMealArgs(base)._items[0]?.["llm_raw"]).toMatchObject({ name: "White rice" });
  });

  it("omits llm_raw for an item added by hand, so the column is a SQL null", () => {
    // The RPC reads it with `->`, and a JSON null would store a jsonb null instead.
    expect(toSaveMealArgs({ ...base, items: [blankReviewItem()] })._items[0]).not.toHaveProperty(
      "llm_raw",
    );
  });

  it("sends nulls, not empty strings, for the optional columns", () => {
    const row = toSaveMealArgs({
      ...base,
      items: [item({ quantity: null, unit: null, grams: null })],
    })._items[0];
    expect(row?.["quantity"]).toBeNull();
    expect(row?.["unit"]).toBeNull();
    expect(row?.["grams"]).toBeNull();
  });

  it("carries the user_edited flag the column holds", () => {
    expect(toSaveMealArgs(base)._items[0]?.["user_edited"]).toBe(false);
    expect(
      toSaveMealArgs({ ...base, items: [setNutrient(item(), "calories", "210")] })._items[0]?.[
        "user_edited"
      ],
    ).toBe(true);
  });

  it("never sends an empty name, which the column forbids", () => {
    expect(toSaveMealArgs({ ...base, items: [item({ name: "  " })] })._items[0]?.["name"]).toBe(
      "Unnamed item",
    );
  });

  it("caps the photos at three, as the column does", () => {
    const many = ["a", "b", "c", "d"].map((name) => `user-1/${name}.jpg`);
    expect(toSaveMealArgs({ ...base, photoPaths: many })._meal["photo_paths"]).toHaveLength(3);
  });
});

describe("remainingAfterEdit", () => {
  // The same wrong-basis shape as `remainingCalories`, one step further on. The day's remainder
  // is computed from `daily_summaries`, which sums every meal on the day *including this one*, so
  // this meal's stored calories are already inside the 408. Correcting 130 kcal to 200 must leave
  // 338: 408 + 130 - 200. Subtracting from the remainder directly would say 208.
  it("takes the correction off a day that already counts the original", () => {
    expect(remainingAfterEdit(408, 130, mealTotals([item({ calories: 200 })]))).toBe(338);
  });

  it("leaves the day's remainder alone when the numbers are left alone", () => {
    // The answer the ring already gives. A basis that forgot to add the stored total back would
    // produce 278 here, which looks plausible and is wrong.
    expect(remainingAfterEdit(408, 130, mealTotals([item({ calories: 130 })]))).toBe(408);
  });

  it("goes negative when the corrected meal is bigger than the day allowed for", () => {
    expect(remainingAfterEdit(100, 130, mealTotals([item({ calories: 900 })]))).toBe(-670);
  });
});

describe("toUpdateMealArgs", () => {
  /** An item that came from a stored row, which is the only kind an edit is given. */
  const stored = {
    ...blankReviewItem(),
    id: "row-1",
    existingItemId: "row-1",
    name: "Chicken salad",
    calories: 420,
    llmRaw: { name: "Chicken salad", calories: 420 },
  };

  const base = {
    items: [stored],
    mealType: "lunch" as const,
    eatenAt: new Date("2026-10-02T12:05:00.000Z"),
    notes: "half portion",
  };

  it("names the meal it rewrites, and sends only the fields an edit owns", () => {
    const args = toUpdateMealArgs("meal-1", base);

    expect(args._meal_id).toBe("meal-1");
    expect(args._meal).toEqual({
      eaten_at: "2026-10-02T12:05:00.000Z",
      meal_type: "lunch",
      notes: "half portion",
    });
  });

  it("carries no fingerprint, key, photos or source: an edit is not a capture", () => {
    // Asserted on the whole key set rather than field by field, so a field added to this payload
    // later has to be added here deliberately. These are the columns the RPC refuses to write,
    // and a payload that sent them would be describing a write that does not happen.
    expect(Object.keys(toUpdateMealArgs("meal-1", base)._meal).sort()).toEqual([
      "eaten_at",
      "meal_type",
      "notes",
    ]);
  });

  it("sends no model output for an item that is being updated", () => {
    const row = toUpdateMealArgs("meal-1", base)._items[0];

    expect(row?.["existing_item_id"]).toBe("row-1");
    // The item is holding the model's original reply and does not send it: the column is not
    // written on an update, so the copy already on the row is what survives.
    expect(row).not.toHaveProperty("llm_raw");
  });

  it("sends the model's output for an item that is being added", () => {
    const fresh = { ...blankReviewItem(), id: "new", name: "Olives", llmRaw: { name: "Olives" } };
    const row = toUpdateMealArgs("meal-1", { ...base, items: [fresh] })._items[0];

    expect(row).not.toHaveProperty("existing_item_id");
    expect(row?.["llm_raw"]).toMatchObject({ name: "Olives" });
  });

  it("describes an item exactly as the create payload does, minus the provenance", () => {
    // The two writers share one field list through `itemRow`. This is the assertion that fails if
    // a column is ever added to one of them and not the other, which would be a number that saves
    // when a meal is logged and quietly drops when it is corrected.
    const created = toSaveMealArgs({
      items: [stored],
      mealType: "lunch",
      source: "photo",
      eatenAt: base.eatenAt,
      notes: null,
      photoPaths: [],
      photoHashes: [],
      inputFingerprint: "fp-1",
      idempotencyKey: "6f1c2f9e-0000-4000-8000-000000000001",
    })._items[0];

    const withoutModelOutput = Object.fromEntries(
      Object.entries(created ?? {}).filter(([key]) => key !== "llm_raw"),
    );
    expect(toUpdateMealArgs("meal-1", base)._items[0]).toEqual(withoutModelOutput);
  });
});

describe("typing a decimal into a nutrient box", () => {
  // The box keeps the text while it has focus, but the model is given every keystroke, so these
  // are the strings it is handed on the way to 0.3.
  it("does not read the point as a finished number", () => {
    const zero = setNutrient(item(), "protein_g", "0");
    expect(zero.protein_g).toBe(0);

    // "0." is a number the moment it is typed, and the 3 that follows must land after the point.
    // Before, this string was read as 0 and the box was rewritten to "0".
    expect(setNutrient(zero, "protein_g", "0.").protein_g).toBe(0);
    expect(setNutrient(zero, "protein_g", "0.3").protein_g).toBe(0.3);
  });

  it("reads a comma as the decimal separator", () => {
    expect(setNutrient(item(), "fat_g", "0,5").fat_g).toBe(0.5);
    expect(setNutrient(item(), "fat_g", ",5").fat_g).toBe(0.5);
  });

  it("keeps the digits it was given rather than rounding to the box's one decimal", () => {
    expect(setNutrient(item(), "sodium_mg", "0.05").sodium_mg).toBe(0.05);
    expect(setNutrient(item(), "calories", "12.55").calories).toBe(12.55);
  });

  it("leaves the value alone while the box holds something that is not a number yet", () => {
    expect(setNutrient(item(), "protein_g", "-").protein_g).toBe(4);
    expect(setNutrient(item(), "protein_g", "1..").protein_g).toBe(4);
  });
});

describe("typing a decimal into the grams box", () => {
  it("scales from the density, and keeps the weight exact", () => {
    // 200 kcal at 150 g, so 150.5 g follows the density rather than the rounded weight.
    const scaled = setGrams(item(), "150.5");
    expect(scaled.grams).toBe(150.5);
    expect(scaled.calories).toBe(200.7);
  });

  it("accepts the comma the phone keypad shows", () => {
    expect(setGrams(item(), "75,5").grams).toBe(75.5);
  });
});

describe("typing a decimal portion over another one", () => {
  it("measures the rescale from the portion the edit started at", () => {
    // Typing "0.5" over "1" commits at every keystroke, so by the last one the item already says
    // quantity 0. The baseline is what the ratio is measured against.
    const from = { quantity: 1, grams: 150 };
    const half = setQuantity(item(), "0.5", from);

    expect(half.quantity).toBe(0.5);
    expect(half.grams).toBe(75);
    expect(half.calories).toBe(100);
  });

  it("still refuses a ratio when the starting portion was unknown", () => {
    const unknown = { ...item(), quantity: null };
    const after = setQuantity(unknown, "0.5");

    expect(after.quantity).toBe(0.5);
    expect(after.grams).toBe(150);
    expect(after.calories).toBe(200);
  });
});
