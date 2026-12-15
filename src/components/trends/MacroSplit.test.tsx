/**
 * What the Macros card says when the period has only today in it.
 *
 * Recharts is stubbed for the same reason as the weight chart's test: jsdom has no layout, so a
 * real container measures zero. What is being checked is the copy and which numbers the donut
 * was given, not how recharts draws them.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { PeriodBucket, PeriodTotals } from "@/lib/trends";

vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    ResponsiveContainer: Pass,
    PieChart: Pass,
    BarChart: Pass,
    Pie: () => <div data-testid="donut" />,
    Bar: () => null,
    Cell: () => null,
    Legend: () => null,
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
  };
});

import { MacroSplit } from "./MacroSplit";

const TODAY = "2026-12-14";

const TODAY_BUCKET: PeriodBucket = {
  bucket_start: TODAY,
  bucket_end: TODAY,
  bucket_days: 1,
  days_logged: 1,
  meal_count: 2,
  calories: 900,
  protein_kcal: 200,
  carbs_kcal: 500,
  fat_kcal: 200,
  target_calories: 2000,
  avg_calories: 900,
  avg_target_calories: 2000,
  avg_protein_g: 50,
  avg_carbs_g: 125,
  avg_fat_g: 22,
  avg_fiber_g: 10,
  avg_target_fiber_g: 30,
  status: "under",
};

/** The settled-day totals when no day has settled yet: what the database sends with p_exclude. */
const NO_SETTLED: PeriodTotals = {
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

const EMPTY_BUCKET: PeriodBucket = {
  ...TODAY_BUCKET,
  days_logged: 0,
  meal_count: 0,
  calories: 0,
  protein_kcal: 0,
  carbs_kcal: 0,
  fat_kcal: 0,
  avg_calories: null,
  avg_protein_g: null,
  avg_carbs_g: null,
  avg_fat_g: null,
  avg_fiber_g: null,
  status: null,
};

describe("the Macros card with no complete days yet", () => {
  it("draws today's meals instead of saying nothing was logged", () => {
    // The reported inconsistency: the calorie and fibre cards drew today's bar while this card
    // said there was nothing to show.
    render(
      <MacroSplit totals={NO_SETTLED} buckets={[TODAY_BUCKET]} bucket="day" excluded={TODAY} />,
    );

    expect(screen.queryByText(/Nothing logged/)).toBeNull();
    expect(screen.getByTestId("donut")).toBeTruthy();
    // Marked in progress, like the calorie asterisk.
    expect(screen.getByText(/Today is still in progress/)).toBeTruthy();
  });

  it("says figures start tomorrow when nothing is logged yet, not 'Nothing logged'", () => {
    render(
      <MacroSplit totals={NO_SETTLED} buckets={[EMPTY_BUCKET]} bucket="day" excluded={TODAY} />,
    );

    expect(
      screen.getAllByText("Today is still in progress. Figures start tomorrow.").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/Nothing logged/)).toBeNull();
  });

  it("still says nothing was logged for a finished empty period", () => {
    render(
      <MacroSplit totals={NO_SETTLED} buckets={[EMPTY_BUCKET]} bucket="day" excluded={null} />,
    );

    expect(screen.getByText("Nothing logged in this period.")).toBeTruthy();
    expect(screen.queryByText(/still in progress/)).toBeNull();
  });
});
