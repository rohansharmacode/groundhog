import { describe, expect, it } from "vitest";
import { creditHue } from "../app/components/CreditMeter";

describe("creditHue", () => {
  it("is green when full, red when empty, amber in between", () => {
    expect(creditHue(1)).toBe(140);
    expect(creditHue(0)).toBe(0);
    expect(creditHue(0.3)).toBe(42);
  });
  it("clamps out of range values", () => {
    expect(creditHue(2)).toBe(140);
    expect(creditHue(-1)).toBe(0);
    expect(creditHue(Number.NaN)).toBe(0);
  });
});
