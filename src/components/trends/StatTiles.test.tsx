/**
 * The Days logged tile while today is still in progress.
 *
 * The tiles count complete days only, so a rolling week with today open has a denominator of 6
 * beside a chart of 7 bars. The tile says which days it is counting.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { PeriodTotals } from "@/lib/trends";
import { StatTiles } from "./StatTiles";

const TOTALS: PeriodTotals = {
  days_logged: 0,
  days_judged: 0,
  days_on_track: 0,
  adherence_pct: null,
  avg_calories: null,
  avg_target_calories: null,
  avg_protein_g: null,
  avg_target_protein_g: null,
  avg_carbs_g: null,
  avg_fat_g: null,
  avg_fiber_g: null,
  avg_target_fiber_g: null,
  protein_kcal: null,
  carbs_kcal: null,
  fat_kcal: null,
  total_meals: 0,
};

describe("the Days logged tile with today in progress", () => {
  it("says 0 of 6 complete days logged when only today has data", () => {
    render(<StatTiles totals={TOTALS} windowDays={6} inProgress />);

    // One day logged today: nothing has settled yet, so the count is 0 out of 6 complete days.
    expect(screen.getByText("0 of 6")).toBeTruthy();
    expect(screen.getByText("complete days logged · today in progress")).toBeTruthy();
  });

  it("says 6 of 6 complete days logged for a rolling week with every day filled", () => {
    render(<StatTiles totals={{ ...TOTALS, days_logged: 6 }} windowDays={6} inProgress />);

    expect(screen.getByText("6 of 6")).toBeTruthy();
    expect(screen.getByText("complete days logged · today in progress")).toBeTruthy();
  });

  it("keeps the plain count for a finished period, which has no today in it", () => {
    render(<StatTiles totals={{ ...TOTALS, days_logged: 4 }} windowDays={7} />);

    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getByText("of 7 days")).toBeTruthy();
    expect(screen.queryByText(/today in progress/)).toBeNull();
  });
});
