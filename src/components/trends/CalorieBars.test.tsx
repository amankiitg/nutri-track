/**
 * The dashed target line, at 1, 2 and 7 days.
 *
 * Recharts is real here and only `ResponsiveContainer` is replaced: jsdom has no layout, so it
 * would measure zero and draw nothing. Handing the chart a fixed width lets the SVG paths be
 * read, which is what the assertion is about — the target line's own x extent, not a prop.
 *
 * The bug was a one-day period: the target was a `Line` over one point, so it had no width and
 * rendered as a dot that read as a spinner. The line now spans the plot at every length.
 */
import { cloneElement, isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { PeriodBucket } from "@/lib/trends";

vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement }) => (
      <div>
        {isValidElement(children)
          ? cloneElement(children as ReactElement<{ width?: number; height?: number }>, {
              width: 360,
              height: 200,
            })
          : children}
      </div>
    ),
  };
});

import { CalorieBars } from "./CalorieBars";

const WIDTH = 360;

function day(index: number): PeriodBucket {
  const dayOfMonth = String(8 + index).padStart(2, "0");
  return {
    bucket_start: `2026-12-${dayOfMonth}`,
    bucket_end: `2026-12-${dayOfMonth}`,
    bucket_days: 1,
    days_logged: 1,
    meal_count: 2,
    calories: 1800,
    protein_kcal: 400,
    carbs_kcal: 900,
    fat_kcal: 500,
    target_calories: 2000,
    avg_calories: 1800,
    avg_target_calories: 2000,
    avg_protein_g: 100,
    avg_carbs_g: 225,
    avg_fat_g: 55,
    avg_fiber_g: 25,
    avg_target_fiber_g: 30,
    status: "on",
  };
}

function targetLine(container: HTMLElement): SVGLineElement {
  const line = container.querySelector<SVGLineElement>(".recharts-reference-line-line");
  if (line === null) throw new Error("no target reference line was drawn");
  return line;
}

describe("the dashed target line", () => {
  it.each([1, 2, 7])(
    "spans the plot with %i day(s)",
    (days) => {
      const buckets = Array.from({ length: days }, (_, index) => day(index));
      const { container } = render(<CalorieBars buckets={buckets} bucket="day" excluded={null} />);

      const line = targetLine(container);
      const x1 = Number(line.getAttribute("x1"));
      const x2 = Number(line.getAttribute("x2"));
      const y1 = Number(line.getAttribute("y1"));
      const y2 = Number(line.getAttribute("y2"));

      // Horizontal, at the target's height, and as wide as the plot allows: the chart is 360 px
      // with an 8 px right margin, so the line ends 8 px short of the edge rather than at the
      // single bar's centre.
      expect(y1).toBe(y2);
      expect(x2 - x1).toBeGreaterThan(WIDTH * 0.7);
      expect(x2).toBeCloseTo(WIDTH - 8, 0);
    },
    15_000,
  );

  it("ends at the same right edge whatever the number of days", () => {
    const widths = [1, 2, 7].map((days) => {
      const buckets = Array.from({ length: days }, (_, index) => day(index));
      const { container } = render(<CalorieBars buckets={buckets} bucket="day" excluded={null} />);
      const line = targetLine(container);
      const x1 = Number(line.getAttribute("x1"));
      const x2 = Number(line.getAttribute("x2"));
      return x2 - x1;
    });

    // Within a pixel of each other: not "grows with the number of days", one width.
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  }, 15_000);

  it("draws no single-point step line when there is one day", () => {
    // The dot that started this: a step line with one point has no segment to draw and leaves
    // a mark at the centre. The reference line replaces it.
    const { container } = render(<CalorieBars buckets={[day(0)]} bucket="day" excluded={null} />);

    expect(container.querySelectorAll(".recharts-line").length).toBe(0);
  });

  it("still steps per bucket when the target changed inside the period", () => {
    const buckets = [
      { ...day(0), target_calories: 2000 },
      { ...day(1), target_calories: 1800 },
    ];
    const { container } = render(<CalorieBars buckets={buckets} bucket="day" excluded={null} />);

    expect(container.querySelectorAll(".recharts-reference-line-line").length).toBe(0);
    expect(container.querySelectorAll(".recharts-line").length).toBe(1);
  });
});
