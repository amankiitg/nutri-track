/**
 * One item, every field editable.
 *
 * The two edit paths are deliberately different and the component does not hide that:
 * grams scales the nutrients, a nutrient changes only itself. Whichever one is used,
 * the flags are recomputed from the numbers on screen rather than carried over from
 * the model's reply.
 */
import { useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  flagsFor,
  formatFatEstimate,
  NUTRIENT_FIELDS,
  NUTRIENT_LABELS,
  setCookingFat,
  setGrams,
  setNutrient,
  setQuantity,
  setText,
  type NutrientField,
  type ReviewItem,
} from "@/lib/review";
import { formatDecimal } from "@shared/decimal";
import type { CookingFat } from "@shared/meal-parse";
import { ConfidenceDot } from "./ConfidenceDot";

/** The one-tap amounts. None removes the fat; a tablespoon is three teaspoons. */
const FAT_AMOUNTS: ReadonlyArray<{ label: string; tsp: number | null }> = [
  { label: "None", tsp: null },
  { label: "1 tsp", tsp: 1 },
  { label: "2 tsp", tsp: 2 },
  { label: "1 tbsp", tsp: 3 },
  { label: "2 tbsp", tsp: 6 },
];

/** The type toggle only offers the three fats with fixed values; dressing stays as the model set it. */
const FAT_TYPES = ["oil", "ghee", "butter"] as const;

/** Keeps the current type, changing only the amount. Dressing keeps its per-tsp values. */
function withAmount(item: ReviewItem, tsp: number | null): CookingFat | null {
  if (tsp === null) return null;
  const current = item.cooking_fat;
  return {
    type: (current?.type ?? "oil") as CookingFat["type"],
    amount_tsp: tsp,
    kcal_per_tsp: current?.type === "dressing" ? current.kcal_per_tsp : null,
    fat_per_tsp: current?.type === "dressing" ? current.fat_per_tsp : null,
  };
}

/** Changes the type to one of oil/ghee/butter, keeping the current amount. */
function withType(item: ReviewItem, type: "oil" | "ghee" | "butter"): CookingFat {
  return {
    type,
    amount_tsp: item.cooking_fat?.amount_tsp ?? 0,
    kcal_per_tsp: null,
    fat_per_tsp: null,
  };
}

export interface MealItemCardProps {
  item: ReviewItem;
  index: number;
  onChange: (item: ReviewItem) => void;
  onDelete: () => void;
}

/**
 * A numeric box that shows what was typed rather than a number converted back to text.
 *
 * This is the whole of the decimal bug. The value in the model is a `number`, so rendering it
 * meant that every keystroke was parsed and re-formatted before it was displayed: "0.3" went
 * "0" -> "0." -> back to "0" (the point could not survive a round trip through 0), and the 3
 * then landed on "0" to make 3. "0,5" was worse: it parses to NaN, so the key was dropped.
 *
 * The buffer holds the text while the box has focus, and is released on blur, so the person
 * types into their own string. The model is still updated on every keystroke, which is what
 * keeps the meal total and the remaining-calories line honest as the number grows, and what
 * the grams field is tested for. `format` is how the box reads when nobody is editing it.
 */
function DecimalInput({
  value,
  label,
  emphasis = false,
  onChange,
  onFocus,
  format = formatDecimal,
}: {
  value: number | null;
  label: string;
  /** The weight and the calories read as the item's own figures; the rest are details. */
  emphasis?: boolean;
  onChange: (raw: string) => void;
  onFocus?: () => void;
  format?: (value: number | null) => string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? format(value);
  return (
    <input
      inputMode="decimal"
      value={shown}
      onFocus={() => {
        setDraft(shown);
        onFocus?.();
      }}
      onBlur={() => setDraft(null)}
      onChange={(event) => {
        setDraft(event.target.value);
        onChange(event.target.value);
      }}
      aria-label={label}
      className={`h-9 w-full rounded-lg border border-input bg-background px-2 text-base ${emphasis ? "font-medium" : ""}`}
    />
  );
}

export function MealItemCard({ item, index, onChange, onDelete }: MealItemCardProps) {
  const flags = flagsFor(item);
  const cookingFat = item.cooking_fat;
  const [expanded, setExpanded] = useState(false);
  /**
   * Portion and weight as they were when the box was focused.
   *
   * Typing "0.5" over "1" commits at every keystroke, so by the last one the item already says
   * quantity 0: the ratio the portion rule needs would be 0.5 against 0, and no rescale would
   * happen. The snapshot is what the edit is measured from, however many keystrokes it takes.
   */
  const portionAt = useRef<{ quantity: number | null; grams: number | null } | null>(null);

  return (
    <li className="rounded-2xl border border-border bg-card p-3">
      <div className="flex items-center gap-2">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium">
          {index + 1}
        </span>
        <input
          value={item.name}
          onChange={(event) => onChange(setText(item, "name", event.target.value))}
          aria-label={`Name of item ${index + 1}`}
          placeholder="What was it?"
          className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 py-1 text-base font-medium hover:border-input focus:border-input focus:outline-none"
        />
        <ConfidenceDot confidence={item.confidence} />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Delete item ${index + 1}`}
          onClick={onDelete}
        >
          <Trash2 className="size-4" aria-hidden="true" />
        </Button>
      </div>

      {flags.needsReview && (
        <ul className="mt-2 space-y-1 rounded-xl bg-amber-500/10 p-2">
          {flags.reasons.map((reason) => (
            <li key={reason} className="text-xs text-amber-700 dark:text-amber-400">
              {reason}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 grid grid-cols-3 gap-2">
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">Portion</span>
          <DecimalInput
            value={item.quantity}
            onFocus={() => {
              portionAt.current = { quantity: item.quantity, grams: item.grams };
            }}
            onChange={(raw) => onChange(setQuantity(item, raw, portionAt.current ?? undefined))}
            label={`Portion of item ${index + 1}`}
          />
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">Unit</span>
          <input
            value={item.unit ?? ""}
            onChange={(event) => onChange(setText(item, "unit", event.target.value))}
            aria-label={`Unit of item ${index + 1}`}
            placeholder="cup"
            className="h-9 w-full rounded-lg border border-input bg-background px-2 text-base"
          />
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">Grams</span>
          <DecimalInput
            value={item.grams}
            onChange={(raw) => onChange(setGrams(item, raw))}
            label={`Grams of item ${index + 1}`}
            emphasis
          />
        </label>
      </div>

      <p className="mt-2 text-[11px] text-muted-foreground">
        Changing portion or grams rescales everything below. Editing a nutrient changes only that
        nutrient.
      </p>

      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {NUTRIENT_FIELDS.map((field) => (
          <label key={field} className="space-y-1 text-xs">
            <span className="text-muted-foreground">{NUTRIENT_LABELS[field]}</span>
            {/*
              Calories read as whole kcal because a rescale leaves them at a tenth (245.3); the
              stored value keeps the tenth, and the rounding is only how the box reads while
              nobody is typing in it. Every other nutrient shows what it holds.
            */}
            <DecimalInput
              value={item[field]}
              onChange={(raw) => onChange(setNutrient(item, field as NutrientField, raw))}
              label={`${NUTRIENT_LABELS[field]} for item ${index + 1}`}
              format={
                field === "calories" ? (value) => String(Math.round(value ?? 0)) : formatDecimal
              }
            />
          </label>
        ))}
      </div>

      {(cookingFat !== null || item.cookingFatNone) && (
        <div className="mt-3 rounded-xl bg-muted/30 p-2">
          <div className="flex min-h-6 items-center justify-between gap-2">
            <p className="min-w-0 text-base text-muted-foreground">
              {cookingFat === null
                ? "No added fat"
                : `Includes ${formatFatEstimate(cookingFat)} (estimated)`}
            </p>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
              className="shrink-0 text-base font-medium text-primary underline-offset-2 hover:underline"
            >
              Adjust
            </button>
          </div>
          {expanded && (
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap gap-1">
                {FAT_AMOUNTS.map((option) => {
                  const active =
                    option.tsp === null
                      ? cookingFat === null
                      : cookingFat?.amount_tsp === option.tsp;
                  return (
                    <button
                      key={option.label}
                      type="button"
                      aria-pressed={active}
                      className={`rounded-full border px-2.5 py-1 text-[11px] ${
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input bg-background text-muted-foreground"
                      }`}
                      onClick={() => {
                        onChange(setCookingFat(item, withAmount(item, option.tsp)));
                        setExpanded(false);
                      }}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-1">
                {FAT_TYPES.map((type) => {
                  const active = cookingFat?.type === type;
                  return (
                    <button
                      key={type}
                      type="button"
                      aria-pressed={active}
                      className={`rounded-full border px-2.5 py-1 text-[11px] ${
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input bg-background text-muted-foreground"
                      }`}
                      onClick={() => {
                        // Type changes re-highlight in place; only an amount (or None) closes the panel.
                        onChange(setCookingFat(item, withType(item, type)));
                      }}
                    >
                      {type.charAt(0).toUpperCase() + type.slice(1)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {item.userEdited && <p className="mt-2 text-[11px] text-muted-foreground">Edited by you</p>}
    </li>
  );
}
