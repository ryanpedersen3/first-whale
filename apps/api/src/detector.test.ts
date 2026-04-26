import { describe, expect, it } from "vitest";
import { shouldCreateWhaleAlert } from "@first-whale/shared";

describe("first-time whale detection threshold", () => {
  it("flags notional equal to threshold", () => {
    expect(shouldCreateWhaleAlert("10000", 10000)).toBe(true);
  });

  it("flags notional above threshold", () => {
    expect(shouldCreateWhaleAlert("15000.25", 10000)).toBe(true);
  });

  it("does not flag notional below threshold", () => {
    expect(shouldCreateWhaleAlert("9999.99", 10000)).toBe(false);
  });
});
