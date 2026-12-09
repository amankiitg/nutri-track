/**
 * The review screen's model: the items being edited, the arithmetic that editing
 * does, and the payload `save_meal` is given.
 *
 * All pure functions, so the rules — especially what a grams change does to a number
 * the user typed — are unit tested rather than inferred from clicking around.
 */
import { parseDecimal } from "@shared/decimal";
import {
  MAX_PHOTOS,
  normalizeCookingFat,
  reviewReasonsFor,
  type CookingFat,
  type MealItemDraft,
  type MealSource,
  type MealType,
} from "@shared/meal-parse";

/**
 * What a jsonb column can hold. Typed rather than left as `unknown` so the payload can
 * be handed to `supabase.rpc` without a blanket cast: the RPC's arguments are `Json`.
 */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** One item on the review screen: what the model said, plus what the user did to it. */
export interface ReviewItem {
  /** Local to this screen. A stable React key and nothing else. */
  id: string;
  /**
   * The `meal_items` row this item came from, when it came from one.
   *
   * Its own field rather than overloading `id`, because the two answer different questions: `id`
   * is a React key that must be unique on this screen, and this is a claim that a row already
   * exists and should be updated rather than inserted. Null for an item the person has just added,
   * and for every item of a meal being created — including a meal copied from an earlier one,
   * which is a new row and not an edit of the old.
   */
  existingItemId: string | null;
  name: string;
  quantity: number | null;
  unit: string | null;
  grams: number | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
  confidence: number;
  /** The hidden cooking fat, or null when there is none. */
  cooking_fat: CookingFat | null;
  /**
   * True once the user has picked None for the cooking fat, so the line stays
   * visible as "No added fat" and can be undone. A null `cooking_fat` on a fresh
   * item means the model saw no fat, so the line is hidden instead.
   */
  cookingFatNone: boolean;
  /** True once a human has changed any field on this item. */
  userEdited: boolean;
  /**
   * The item exactly as the service returned it, before any editing. Saved to
   * `meal_items.llm_raw`, so what the model claimed is still there to compare against
   * what the user accepted. Null for an item added by hand.
   */
  llmRaw: JsonValue | null;
  /**
   * Each nutrient's value **per gram**: the unrounded basis a grams change scales from.
   *
   * Held separately because scaling the displayed values compounds their rounding. Each edit
   * rounds to a tenth and the next edit multiplies that tenth, so the answer depends on the route
   * taken to a grams value rather than on the grams value: measured, ten small increments to
   * 218 g left carbs at 74.7 where one jump to 218 g gave 74.9. From a density the displayed
   * value is computed once from an unrounded basis, so the route stops mattering.
   *
   * Per gram rather than per item, so an explicit nutrient edit survives correctly: typing
   * calories at 300 g is a correction to the food's density, so that becomes the density later
   * grams changes use. Absent, or missing a field, means no basis is known for it and the
   * displayed value is used instead.
   */
  perGram?: Partial<Record<NutrientField, number>>;
}

/** The nutrient fields, in the order the card shows them. */
export const NUTRIENT_FIELDS = [
  "calories",
  "protein_g",
  "carbs_g",
  "fat_g",
  "fiber_g",
  "sugar_g",
  "sodium_mg",
] as const;

export type NutrientField = (typeof NUTRIENT_FIELDS)[number];

export const NUTRIENT_LABELS: Record<NutrientField, string> = {
  calories: "Calories (kcal)",
  protein_g: "Protein (g)",
  carbs_g: "Carbs (g)",
  fat_g: "Fat (g)",
  fiber_g: "Fibre (g)",
  sugar_g: "Sugar (g)",
  sodium_mg: "Sodium (mg)",
};

/** Nullable in the database, so an unknown value stays unknown rather than becoming 0. */
const NULLABLE_NUTRIENTS = new Set<NutrientField>(["fiber_g", "sugar_g", "sodium_mg"]);

/** The nutrients a grams change scales. Name, unit and quantity are not nutrients. */
const SCALED_NUTRIENTS = NUTRIENT_FIELDS;

function roundTo(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * The density of these numbers at this weight: one value per gram, per nutrient.
 *
 * THE one derivation of "what a gram of this food is worth". Three callers need it, and they need
 * the same answer: the service's draft, a row being reopened for an edit, and an item being copied
 * from an earlier meal. Anywhere else that divided a nutrient by grams would be a second rule, and
 * a second rule is how the same meal ends up with two calorie counts.
 *
 * Undefined when there is no usable weight, because a density needs something to divide by.
 */
function densitiesAt(
  values: Partial<Record<NutrientField, number | null>>,
  grams: number | null,
): Partial<Record<NutrientField, number>> | undefined {
  if (grams === null || grams <= 0) return undefined;
  const perGram: Partial<Record<NutrientField, number>> = {};
  for (const field of SCALED_NUTRIENTS) {
    const value = values[field];
    if (value !== null && value !== undefined) perGram[field] = value / grams;
  }
  return perGram;
}

/** The same, as a spread, because an absent density is not the same as an undefined one. */
function withDensities(perGram: Partial<Record<NutrientField, number>> | undefined): {
  perGram?: Partial<Record<NutrientField, number>>;
} {
  return perGram === undefined ? {} : { perGram };
}

/** Builds a review item from what the service returned. */
export function reviewItemFromDraft(draft: MealItemDraft): ReviewItem {
  const perGram = densitiesAt(draft, draft.grams);

  return {
    id: crypto.randomUUID(),
    name: draft.name,
    quantity: draft.quantity,
    unit: draft.unit,
    grams: draft.grams,
    calories: draft.calories,
    protein_g: draft.protein_g,
    carbs_g: draft.carbs_g,
    fat_g: draft.fat_g,
    fiber_g: draft.fiber_g,
    sugar_g: draft.sugar_g,
    sodium_mg: draft.sodium_mg,
    confidence: draft.confidence,
    cooking_fat: draft.cooking_fat ?? null,
    cookingFatNone: false,
    userEdited: false,
    ...(perGram !== undefined ? { perGram } : {}),
    // The draft is a plain object that came out of JSON.parse and was then normalised,
    // so it is JSON by construction; the cast is because its interface is named.
    llmRaw: draft as unknown as JsonValue,
    // Fresh from the service: nothing of this meal is on record yet.
    existingItemId: null,
  };
}

/**
 * The densities with one field replaced, or dropped when it is no longer known.
 *
 * Used by an explicit edit: the number the user typed becomes the basis at the grams on screen,
 * which is what "this food is denser than the model thought" means.
 */
function withDensity(
  item: ReviewItem,
  field: NutrientField,
  value: number | null,
): Partial<Record<NutrientField, number>> {
  const perGram: Partial<Record<NutrientField, number>> = { ...(item.perGram ?? {}) };
  const grams = item.grams;
  if (value === null || grams === null || grams <= 0) {
    delete perGram[field];
  } else {
    perGram[field] = value / grams;
  }
  return perGram;
}

/** An empty item for the "add item" button. */
export function blankReviewItem(): ReviewItem {
  return {
    id: crypto.randomUUID(),
    name: "",
    quantity: null,
    unit: null,
    grams: null,
    calories: 0,
    protein_g: 0,
    carbs_g: 0,
    fat_g: 0,
    fiber_g: null,
    sugar_g: null,
    sodium_mg: null,
    confidence: 1,
    cooking_fat: null,
    cookingFatNone: false,
    userEdited: true,
    llmRaw: null,
    existingItemId: null,
  };
}

/**
 * The kcal and fat per teaspoon for the three fats with fixed values.
 *
 * Chosen from USDA-style reference values rather than measured. Dressing has no
 * constant because its calories depend on what it is; the model returns per-teaspoon
 * values for dressing instead.
 */
export const COOKING_FAT_PER_TSP = {
  oil: { kcal: 40, fat_g: 4.5 },
  ghee: { kcal: 45, fat_g: 5 },
  butter: { kcal: 34, fat_g: 3.8 },
} as const;

type FixedFatType = keyof typeof COOKING_FAT_PER_TSP;

/** The kcal and fat a teaspoon of this cooking fat is worth, or null when unknown. */
function fatPerTsp(cookingFat: CookingFat | null): { kcal: number; fat_g: number } | null {
  if (cookingFat === null) return null;
  if (cookingFat.type === "dressing") {
    if (cookingFat.kcal_per_tsp === null || cookingFat.fat_per_tsp === null) return null;
    return { kcal: cookingFat.kcal_per_tsp, fat_g: cookingFat.fat_per_tsp };
  }
  const fixed = COOKING_FAT_PER_TSP[cookingFat.type as FixedFatType];
  return fixed === undefined ? null : { kcal: fixed.kcal, fat_g: fixed.fat_g };
}

/**
 * Replaces an item's cooking fat and recomputes its calories and fat locally.
 *
 * The item's calories and fat already include the current cooking fat, so the old
 * contribution is removed first and the new one added. No model call, and "None"
 * (a null next) removes the fat but marks `cookingFatNone` so the line stays
 * visible as "No added fat" and can be undone.
 */
export function setCookingFat(item: ReviewItem, next: CookingFat | null): ReviewItem {
  let calories = item.calories;
  let fatG = item.fat_g;
  // The same change as a per gram amount, so the density moves with the numbers instead of
  // staying behind. It used to stay behind: a chip changed the calories and a later weight change
  // then scaled the density from before the fat, so one teaspoon of oil vanished from the meal
  // whenever the person corrected the portion after it.
  let kcalDelta = 0;
  let fatDelta = 0;

  const removing = fatPerTsp(item.cooking_fat);
  if (removing !== null && item.cooking_fat !== null) {
    kcalDelta -= removing.kcal * item.cooking_fat.amount_tsp;
    fatDelta -= removing.fat_g * item.cooking_fat.amount_tsp;
    calories += kcalDelta;
    fatG += fatDelta;
  }

  const adding = fatPerTsp(next);
  if (adding !== null && next !== null) {
    const addKcal = adding.kcal * next.amount_tsp;
    const addFat = adding.fat_g * next.amount_tsp;
    kcalDelta += addKcal;
    fatDelta += addFat;
    calories += addKcal;
    fatG += addFat;
  }

  const grams = item.grams;
  let perGram = item.perGram;
  if (grams !== null && grams > 0) {
    const basis = { ...(perGram ?? {}) };
    // An item with no density yet gets one from its displayed numbers, which is the same rule
    // every other edit uses; an item that has one is shifted without re-rounding it first.
    basis.calories = Math.max(0, (basis.calories ?? item.calories / grams) + kcalDelta / grams);
    basis.fat_g = Math.max(0, (basis.fat_g ?? item.fat_g / grams) + fatDelta / grams);
    perGram = basis;
  }

  return {
    ...item,
    cooking_fat: next,
    cookingFatNone: next === null,
    calories: roundTo(Math.max(0, calories)),
    fat_g: roundTo(Math.max(0, fatG)),
    ...withDensities(perGram),
    userEdited: true,
  };
}

/** "1 tsp", "2 tsp", "1 tbsp" for the "Assumes ..." line. */
export function formatFatAmount(tsp: number): string {
  if (tsp === 1) return "1 tsp";
  if (tsp === 2) return "2 tsp";
  if (tsp === 3) return "1 tbsp";
  return roundTo(tsp, 1) + " tsp";
}

/**
 * "~1 tbsp oil" for the quiet summary line. The model reports teaspoons and the
 * line speaks tablespoons, so a tablespoon is three teaspoons and an amount that
 * is not a whole number of tablespoons reads as a simple fraction.
 */
export function formatFatEstimate(cookingFat: CookingFat): string {
  return `~${tbspText(cookingFat.amount_tsp)} tbsp ${cookingFat.type}`;
}

/** A teaspoon count in tablespoons: whole when it divides, otherwise a simple fraction. */
function tbspText(tsp: number): string {
  if (tsp <= 0) return "0";
  const whole = Math.floor(tsp / 3);
  const remainder = tsp - whole * 3;
  if (Math.abs(remainder) < 1e-9) return String(whole);
  const fraction = TSP_FRACTIONS.find(([value]) => Math.abs(remainder - value) < 1e-9)?.[1];
  if (fraction !== undefined) return whole === 0 ? fraction : `${whole} ${fraction}`;
  return String(Math.round((tsp / 3) * 10) / 10);
}

/** The teaspoon remainders worth rendering as a fraction of a tablespoon. */
const TSP_FRACTIONS: ReadonlyArray<readonly [number, string]> = [
  [1, "1/3"],
  [1.5, "1/2"],
  [2, "2/3"],
];

/** What the screen says about where the numbers came from. */
export interface ReviewMeta {
  source: MealSource;
  /** Null when the items were copied from an earlier meal, so no call was made. */
  model: string | null;
  /** How many model calls produced these items. Zero for a copy. */
  attempts: number;
}

/**
 * A review item built from a meal that is already saved, for the "copy that meal
 * instead" path.
 *
 * `llmRaw` is null because these numbers came from the user's own earlier review, not
 * from the model on this capture, and claiming otherwise would put a model's name on
 * numbers it never produced. `userEdited` is true for the same reason: a person
 * checked them.
 */
export function reviewItemFromSaved(saved: {
  name: string;
  quantity: number | null;
  unit: string | null;
  grams: number | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
  confidence: number | null;
  user_edited: boolean;
}): ReviewItem {
  return {
    id: crypto.randomUUID(),
    name: saved.name,
    quantity: saved.quantity,
    unit: saved.unit,
    grams: saved.grams,
    calories: saved.calories,
    protein_g: saved.protein_g,
    carbs_g: saved.carbs_g,
    fat_g: saved.fat_g,
    fiber_g: saved.fiber_g,
    sugar_g: saved.sugar_g,
    sodium_mg: saved.sodium_mg,
    confidence: saved.confidence ?? 1,
    cooking_fat: null,
    cookingFatNone: false,
    userEdited: true,
    // The copy carries the same density as the meal it came from. Without it, an item copied at
    // 400 g and then weighed again would have no basis to scale from, and the numbers would be
    // anchored to the old weight instead of following the new one.
    ...withDensities(densitiesAt(saved, saved.grams)),
    llmRaw: null,
    existingItemId: null,
  };
}

/**
 * A review item built from a row of the meal being edited.
 *
 * Deliberately not `reviewItemFromSaved`, which is one function above and looks like it would do:
 * that one is for *copying* an earlier meal into a new one, so it records `userEdited: true` and
 * `llmRaw: null`, because those numbers came from a person's earlier review rather than from the
 * model on this capture. Editing the meal those numbers already belong to is the opposite case —
 * for most items the model did produce them — so the provenance is carried through unchanged. A
 * shared converter would relabel every edited item as hand-checked and forget what the model said.
 */
export function reviewItemFromExisting(row: {
  id: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  grams: number | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
  confidence: number | null;
  user_edited: boolean;
  llm_raw: JsonValue | null;
}): ReviewItem {
  return {
    id: row.id,
    existingItemId: row.id,
    name: row.name,
    quantity: row.quantity,
    unit: row.unit,
    grams: row.grams,
    calories: row.calories,
    protein_g: row.protein_g,
    carbs_g: row.carbs_g,
    fat_g: row.fat_g,
    fiber_g: row.fiber_g,
    sugar_g: row.sugar_g,
    sodium_mg: row.sodium_mg,
    confidence: row.confidence ?? 1,
    // The saved numbers ARE the basis: kcal per gram is the saved kcal over the saved grams, and
    // the same for every macro. Reopening used to start with no density at all, so a weight change
    // fell back to the displayed value over the previous grams. That looked equal until grams went
    // to zero and back: 300 kcal at 5 g became 60 kcal per gram, and 500 g became 30,000 kcal.
    // The fallback is still there for an item with no weight, which is the one case with no ratio.
    ...withDensities(densitiesAt(row, row.grams)),
    // The edited fat is not stored as its own column; the model's original is, in
    // llm_raw, so that is what the correction chips start from when a meal is reopened.
    cooking_fat: normalizeCookingFat(
      (row.llm_raw as { cooking_fat?: unknown } | null)?.cooking_fat,
    ),
    cookingFatNone: false,
    userEdited: row.user_edited,
    llmRaw: row.llm_raw,
  };
}

/**
 * The flags for an item as it stands now.
 *
 * Derived on every render rather than stored. A stored flag would describe the item
 * as the model returned it, so an item the user has just corrected would keep its
 * warning, and a portion scaled over the calorie ceiling would not raise one.
 */
export function flagsFor(item: ReviewItem): { needsReview: boolean; reasons: string[] } {
  const reasons = reviewReasonsFor(item);
  return { needsReview: reasons.length > 0, reasons };
}

/**
 * THE RULE FOR A GRAMS CHANGE.
 *
 * The item's `grams` is the basis: every nutrient is expressed *at that weight*. So a
 * portion change rescales each nutrient by `newGrams / oldGrams`, and the basis moves
 * with it.
 *
 * Editing a nutrient changes the number and NOT the basis. That is the whole of it:
 * if the model said 150 g / 200 kcal, the user set 300 g (400 kcal), then typed 380
 * kcal, the item now means "380 kcal at 300 g" — a correction to the food's density,
 * not to the portion. Changing grams to 450 g therefore gives 380 × 1.5 = 570 kcal.
 *
 * The alternative — freezing a nutrient the moment it is edited — would leave the card
 * describing two different portions at once: 380 kcal next to macros that had scaled
 * to 450 g. The numbers on one card have to describe one plate of food.
 *
 * A grams change with no usable basis on either side (null or zero) rescales nothing,
 * because there is no ratio to apply.
 */
export function rescaleForGrams(item: ReviewItem, nextGrams: number | null): ReviewItem {
  const previous = item.grams;
  /**
   * Whether the nutrients can be recomputed for `nextGrams`.
   *
   * A density is enough on its own, because it already says what a gram is worth. That matters
   * when the box has been emptied: clearing it commits `grams: null`, and without a density the
   * next digit typed would have no previous grams to form a ratio from, so the nutrients would
   * keep their old absolute values and 200 kcal would become anchored to 5 g. Typing on from there
   * multiplied that. The density removes the dependence on `previous` entirely.
   *
   * With no density the old requirement stands: both sides need a usable weight.
   */
  const hasDensity = SCALED_NUTRIENTS.some((field) => item.perGram?.[field] !== undefined);
  const canScale =
    nextGrams !== null &&
    nextGrams > 0 &&
    previous !== nextGrams &&
    (hasDensity || (previous !== null && previous > 0));

  const scaled: ReviewItem = { ...item, grams: nextGrams, userEdited: true };
  if (!canScale) return scaled;

  for (const field of SCALED_NUTRIENTS) {
    const current = item[field];
    if (current === null) continue;
    // Scale from the density when there is one. Falling back to the displayed value over the
    // previous grams is the same arithmetic and reproduces the old behaviour exactly, which is
    // what an item built by hand gets because it carries no density. The fallback needs a usable
    // previous grams, which the density path does not.
    const density =
      item.perGram?.[field] ?? (previous === null || previous <= 0 ? null : current / previous);
    if (density === null) continue;
    scaled[field] = roundTo(density * nextGrams);
  }
  return scaled;
}

/**
 * A direct edit to one nutrient field: changes that number and nothing else.
 *
 * The raw string is whatever is in the box, which while somebody is typing is often not a
 * finished number — "0.", "0,5", "-". `parseDecimal` decides whether it is one yet; a string
 * that is not a number yet leaves the item exactly as it was, so the character that made it
 * unreadable is the character the person is still in the middle of typing.
 *
 * The typed value is stored as typed rather than rounded to the one decimal place the box
 * shows: "0.05" is a real answer to "how much sodium", and rounding it here would move the
 * number the person just corrected.
 */
export function setNutrient(item: ReviewItem, field: NutrientField, raw: string): ReviewItem {
  const parsed = parseDecimal(raw);
  if (!parsed.ok) return item;
  if (parsed.value === null) {
    // Only a nullable field may be emptied; calories and the macros would become
    // NULL in a NOT NULL column.
    return NULLABLE_NUTRIENTS.has(field)
      ? { ...item, [field]: null, userEdited: true, perGram: withDensity(item, field, null) }
      : { ...item, [field]: 0, userEdited: true, perGram: withDensity(item, field, null) };
  }
  const clamped = Math.max(0, parsed.value);
  return {
    ...item,
    [field]: clamped,
    userEdited: true,
    perGram: withDensity(item, field, clamped),
  };
}

export function setGrams(item: ReviewItem, raw: string): ReviewItem {
  const parsed = parseDecimal(raw);
  if (!parsed.ok) return item;
  if (parsed.value === null) return rescaleForGrams(item, null);
  return rescaleForGrams(item, Math.max(0, parsed.value));
}

export function setText(item: ReviewItem, field: "name" | "unit", value: string): ReviewItem {
  return {
    ...item,
    [field]: value === "" ? (field === "unit" ? null : "") : value,
    userEdited: true,
  };
}

/**
 * A portion change is a portion change: when it goes from one known number to another, the weight
 * and every nutrient move with it, exactly as a grams change does.
 *
 * It did not, and that is the worst kind of bug this screen can have. The item was marked "Edited
 * by you" while its grams and nutrients still described the old portion, so the correction that
 * this field exists for ("it was one cup, not half") produced a meal whose numbers were wrong in
 * the direction the person had just tried to fix. Portion is also the field most likely to be
 * corrected, which made it the most expensive place to be inert.
 *
 * The ratio is applied to grams, and the rest is delegated to `rescaleForGrams`, so there is one
 * rule for scaling rather than two that can disagree. A portion that is emptied, or a change
 * where either side is unknown or zero, rescales nothing: there is no ratio, and inventing one
 * would be worse than leaving the numbers as they were. A missing weight is the same case: the
 * scaling rule needs something to scale to.
 */
export function setQuantity(
  item: ReviewItem,
  raw: string,
  from: { quantity: number | null; grams: number | null } = {
    quantity: item.quantity,
    grams: item.grams,
  },
): ReviewItem {
  const parsed = parseDecimal(raw);
  if (!parsed.ok) return item;
  if (parsed.value === null) return { ...item, quantity: null, userEdited: true };

  const next = Math.max(0, parsed.value);
  const updated: ReviewItem = { ...item, quantity: next, userEdited: true };

  if (
    from.quantity === null ||
    from.quantity <= 0 ||
    from.grams === null ||
    from.grams <= 0 ||
    next <= 0 ||
    from.quantity === next
  ) {
    return updated;
  }

  // The weight is the derived number, so it keeps the two-decimal rounding; the portion
  // itself is stored as typed, which is what the box will show when it loses focus.
  return rescaleForGrams(updated, roundTo((from.grams * next) / from.quantity));
}

export interface MealTotals {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g: number;
  sodium_mg: number;
}

/** Sums the meal. A null nutrient contributes nothing, rather than making the total null. */
export function mealTotals(items: readonly ReviewItem[]): MealTotals {
  const totals: MealTotals = {
    calories: 0,
    protein_g: 0,
    carbs_g: 0,
    fat_g: 0,
    fiber_g: 0,
    sugar_g: 0,
    sodium_mg: 0,
  };
  for (const item of items) {
    for (const field of NUTRIENT_FIELDS) {
      const value = item[field];
      if (value !== null) totals[field] += value;
    }
  }
  for (const field of NUTRIENT_FIELDS) totals[field] = roundTo(totals[field]);
  return totals;
}

/**
 * What is left of the day after this meal. Negative means over.
 *
 * `leftToday` is what is left of today *before* this meal — the number the dashboard's ring
 * shows — and not the day's target. Handing it the target is the bug this replaced: a phone
 * reported "1641 kcal left of today's 1771" for a 130 kcal meal on a day whose ring said 408
 * remaining, because 1771 - 130 ignores the 1,363 kcal already logged. Both inputs were
 * right and the arithmetic was right; the basis was the wrong number.
 */
export function remainingCalories(leftToday: number, totals: MealTotals): number {
  return roundTo(leftToday - totals.calories);
}

/**
 * What is left of the day once an edit is saved.
 *
 * The basis is not the same number, and this is the trap. `leftToday` is what the dashboard's
 * ring shows, which comes from `daily_summaries` — and that view sums every meal on the day,
 * *including the one being edited*. Subtracting the new totals from it directly would take this
 * meal off the day twice: a 130 kcal meal on a day with 408 left, corrected to 200 kcal, would
 * report 208 left (408 - 200) where the truth is 338, because the day already has the original
 * 130 counted in the 408.
 *
 * So the stored total is added back first, which asks the question the footer is actually about:
 * what would this day have left if this meal were not on it? Then the new numbers come off.
 *
 * `storedCalories` must be the total that `leftToday` was computed with. Passing a stale one —
 * the meal's calories from before it was corrected by someone else, or from a different day — is
 * the one way this goes wrong, and the caller is where those two numbers have to agree.
 */
export function remainingAfterEdit(
  leftToday: number,
  storedCalories: number,
  totals: MealTotals,
): number {
  return roundTo(leftToday + storedCalories - totals.calories);
}

export interface SaveMealInput {
  items: readonly ReviewItem[];
  mealType: MealType;
  source: MealSource;
  eatenAt: Date;
  notes: string | null;
  photoPaths: readonly string[];
  photoHashes: readonly string[];
  /** Computed when the capture was parsed, so a retry of the same meal matches it. */
  inputFingerprint: string;
  /** Generated when the review screen mounted, so a double-tap cannot log twice. */
  idempotencyKey: string;
}

/**
 * The fields an item payload carries, whether the row is being created or corrected.
 *
 * One function for both writers so the field list exists once. A column added to `meal_items` and
 * sent by only one of them would be written when a meal is logged and silently dropped when it is
 * edited, which is the kind of gap that shows up as a number that will not stay corrected.
 */
function itemRow(item: ReviewItem): { [key: string]: JsonValue } {
  return {
    // Only for an item that came from a row. The RPC matches on this to update the row rather
    // than insert a new one, and an absent key is how it knows an item is new — the same reason
    // `llm_raw` is omitted below for a hand-added item.
    ...(item.existingItemId === null ? {} : { existing_item_id: item.existingItemId }),
    name: item.name.trim() === "" ? "Unnamed item" : item.name.trim(),
    quantity: item.quantity,
    unit: item.unit,
    grams: item.grams,
    calories: item.calories,
    protein_g: item.protein_g,
    carbs_g: item.carbs_g,
    fat_g: item.fat_g,
    fiber_g: item.fiber_g,
    sugar_g: item.sugar_g,
    sodium_mg: item.sodium_mg,
    confidence: item.confidence,
    user_edited: item.userEdited,
  };
}

/**
 * The two arguments `save_meal` expects.
 *
 * `llm_raw` is omitted rather than sent as null for an item the user added by hand:
 * the RPC reads it with `->`, and a JSON null key would store a jsonb null instead of
 * a SQL NULL.
 */
export function toSaveMealArgs(input: SaveMealInput): {
  _meal: { [key: string]: JsonValue };
  _items: Array<{ [key: string]: JsonValue }>;
} {
  return {
    _meal: {
      eaten_at: input.eatenAt.toISOString(),
      meal_type: input.mealType,
      source: input.source,
      notes: input.notes,
      photo_paths: [...input.photoPaths].slice(0, MAX_PHOTOS),
      photo_hashes: [...input.photoHashes].slice(0, MAX_PHOTOS),
      input_fingerprint: input.inputFingerprint,
      idempotency_key: input.idempotencyKey,
    },
    _items: input.items.map((item) => {
      const row = itemRow(item);
      if (item.llmRaw !== null) row["llm_raw"] = item.llmRaw;
      return row;
    }),
  };
}

/** What an edit may change: the time, the meal type, the notes, and the items. */
export interface UpdateMealInput {
  items: readonly ReviewItem[];
  mealType: MealType;
  eatenAt: Date;
  notes: string | null;
}

/** What `update_meal` returns. */
export interface UpdateMealResult {
  meal_id: string;
  updated: boolean;
}

/**
 * The three arguments `update_meal` expects.
 *
 * Read `_meal` for what is missing as much as for what is there. No fingerprint, no idempotency
 * key, no photos and no source: those record how the meal came to exist, and an edit changes what
 * it says rather than how it was obtained. `update_meal` cannot write them either — its guard
 * fails if it ever names one — so sending them would describe a write that does not happen.
 */
export function toUpdateMealArgs(
  mealId: string,
  input: UpdateMealInput,
): {
  _meal_id: string;
  _meal: { [key: string]: JsonValue };
  _items: Array<{ [key: string]: JsonValue }>;
} {
  return {
    _meal_id: mealId,
    _meal: {
      eaten_at: input.eatenAt.toISOString(),
      meal_type: input.mealType,
      notes: input.notes,
    },
    _items: input.items.map((item) => {
      const row = itemRow(item);
      // Sent only with an item that is being inserted. An existing row keeps the reply it already
      // holds, because `update_meal` does not write that column on an update at all — so this
      // copy would describe a write that never happens, and it would make the value the column
      // ends up with a decision taken in two places instead of one.
      if (item.existingItemId === null && item.llmRaw !== null) row["llm_raw"] = item.llmRaw;
      return row;
    }),
  };
}

/** Saving needs at least one item, and every item needs a name. */
export function canSave(items: readonly ReviewItem[]): boolean {
  return items.length > 0 && items.every((item) => item.name.trim() !== "");
}

export interface SaveMealResult {
  meal_id: string;
  created: boolean;
}
