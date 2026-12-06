import { describe, expect, it } from "vitest";
import { alignmentPalettes, colorRamp, defaultRampColors, defaultRampRange } from "./alignment-colors";
import { categoricalColors } from "./categorical-colors";

describe("categorical palettes", () => {
  it("keeps the 12 ColorBrewer Paired colors at the start of the Explore palette", () => {
    expect(categoricalColors.slice(0, 12)).toEqual([
      "#a6cee3", "#1f78b4", "#b2df8a", "#33a02c", "#fb9a99", "#e31a1c",
      "#fdbf6f", "#ff7f00", "#cab2d6", "#6a3d9a", "#ffff99", "#b15928",
    ]);
  });

  it("keeps supplemental colors visible against both plot backgrounds", () => {
    const dark = luminance("#151d28");
    for (const color of categoricalColors.slice(12)) {
      const level = luminance(color);
      expect((level + .05) / (dark + .05), color).toBeGreaterThanOrEqual(3);
      expect(1.05 / (level + .05), color).toBeGreaterThanOrEqual(3);
    }
  });

  it.each([
    ["Explore", categoricalColors],
    ["Clear alignment", alignmentPalettes.clear],
    ["Soft alignment", alignmentPalettes.soft],
  ] as const)(
    "%s assigns a unique color to all 512 categories and missing values",
    (_, palette) => {
      expect(palette).toHaveLength(513);
      expect(new Set(palette).size).toBe(513);
    },
  );
});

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
