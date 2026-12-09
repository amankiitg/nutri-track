import { describe, expect, it } from "vitest";
import { formatDecimal, parseDecimal } from "./decimal";

describe("parseDecimal", () => {
  it("reads a plain number, and keeps every digit it was given", () => {
    expect(parseDecimal("0.05")).toEqual({ ok: true, value: 0.05 });
    expect(parseDecimal("12.5")).toEqual({ ok: true, value: 12.5 });
    expect(parseDecimal("  3 ")).toEqual({ ok: true, value: 3 });
  });

  it("reads a decimal point that has just been typed", () => {
    // The keystroke that used to be swallowed: Number("0.") is 0, so the point vanished as it
    // arrived and the next digit landed on the whole number instead of the fraction.
    expect(parseDecimal("0.")).toEqual({ ok: true, value: 0 });
    expect(parseDecimal(".5")).toEqual({ ok: true, value: 0.5 });
  });

  it("reads a comma as the decimal separator", () => {
    expect(parseDecimal("0,5")).toEqual({ ok: true, value: 0.5 });
    expect(parseDecimal("0,05")).toEqual({ ok: true, value: 0.05 });
    // Never a thousands separator: this app's numbers are not large enough to want one.
    expect(parseDecimal("1,250")).toEqual({ ok: true, value: 1.25 });
  });

  it("calls an empty box empty rather than zero", () => {
    expect(parseDecimal("")).toEqual({ ok: true, value: null });
    expect(parseDecimal("   ")).toEqual({ ok: true, value: null });
  });

  it("refuses what is not a number yet, so the caller keeps the old value", () => {
    expect(parseDecimal("-")).toEqual({ ok: false });
    expect(parseDecimal("1.2.3")).toEqual({ ok: false });
    expect(parseDecimal("5x")).toEqual({ ok: false });
    expect(parseDecimal(",,")).toEqual({ ok: false });
  });

  it("accepts a negative number and leaves the decision to the caller", () => {
    expect(parseDecimal("-5")).toEqual({ ok: true, value: -5 });
  });
});

describe("formatDecimal", () => {
  it("shows an unknown value as an empty box, not as zero", () => {
    expect(formatDecimal(null)).toBe("");
    expect(formatDecimal(0.5)).toBe("0.5");
  });
});
