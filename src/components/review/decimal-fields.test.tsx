/**
 * Typing a decimal into the edit card, one key at a time.
 *
 * The defect was in the sequence, not in any single value: every valid number along the way was
 * correct and the box still would not hold a point. So this drives keystrokes rather than calls
 * the setters, which `src/lib/review.test.ts` already covers.
 */
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MealItemCard } from "./MealItemCard";
import { reviewItemFromDraft, type ReviewItem } from "@/lib/review";

const DRAFT = {
  name: "Toast with butter",
  quantity: 1,
  unit: "slice",
  grams: 100,
  calories: 200,
  protein_g: 4,
  carbs_g: 24,
  fat_g: 9,
  fiber_g: 2,
  sugar_g: 3,
  sodium_mg: 300,
  confidence: 0.8,
};

function Harness({ onChange }: { onChange: (item: ReviewItem) => void }) {
  const [item, setItem] = useState<ReviewItem>(() => reviewItemFromDraft(DRAFT as never));
  return (
    <MealItemCard
      item={item}
      index={0}
      onChange={(next) => {
        onChange(next);
        setItem(next);
      }}
      onDelete={() => undefined}
    />
  );
}

describe("a decimal typed into a nutrient box", () => {
  it("keeps the point on screen while the fraction is still being typed", async () => {
    const user = userEvent.setup();
    const seen: ReviewItem[] = [];
    render(<Harness onChange={(item) => seen.push(item)} />);

    const protein = screen.getByLabelText("Protein (g) for item 1");
    await user.clear(protein);
    await user.type(protein, "0.3");

    // The box shows the text as typed. Rendering the parsed number instead is what turned "0."
    // back into "0" and made the 3 land on it, so the field read 3.
    expect(protein).toHaveValue("0.3");
    expect(seen.at(-1)?.protein_g).toBe(0.3);

    await user.tab();
    expect(protein).toHaveValue("0.3");
  });

  it("takes a comma from a phone keypad", async () => {
    const user = userEvent.setup();
    const seen: ReviewItem[] = [];
    render(<Harness onChange={(item) => seen.push(item)} />);

    const fat = screen.getByLabelText("Fat (g) for item 1");
    await user.clear(fat);
    await user.type(fat, "0,5");

    expect(fat).toHaveValue("0,5");
    expect(seen.at(-1)?.fat_g).toBe(0.5);

    // Leaving the field is when the value is read back, in the form the model holds it.
    await user.tab();
    expect(fat).toHaveValue("0.5");
  });
});
