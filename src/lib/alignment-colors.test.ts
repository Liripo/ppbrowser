import { describe, expect, it } from "vitest";
import { colorRamp, defaultRampColors, defaultRampRange } from "./alignment-colors";

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(offset => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

describe("default alignment ramp", () => {
  it("passes through aqua with increasing luminance from blue to gold", () => {
    const ramp = colorRamp(defaultRampColors, defaultRampRange);
    expect(ramp).toHaveLength(128);
    expect(ramp[0]).toBe("#365783");
    expect(ramp[63]).toBe("#46a59d");
    expect(ramp[127]).toBe("#f3c75e");
    const levels = ramp.map(luminance);
    expect(levels.every((level, index) => index === 0 || level >= levels[index - 1])).toBe(true);
  });
});
