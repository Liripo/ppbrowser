import { categoricalColors } from "./categorical-colors";

type ColorInterval = [number, number];
export type ColorRampStops = readonly [string, string, ...string[]];

function extendAlignmentPalette(preset: string[]) {
  const extension = categoricalColors.filter(color => !preset.includes(color));
  return [...preset, ...extension].slice(0, categoricalColors.length);
}

export const alignmentPalettes = {
  clear: extendAlignmentPalette([
    "#f6df67", "#50d0e2", "#e46fc5", "#70dfb0", "#8f9efb", "#ff9964",
    "#bce66e", "#f18191", "#48bafa", "#a98ceb", "#f4afde", "#289f9d",
  ]),
  soft: extendAlignmentPalette([
    "#e2c77b", "#7dbec5", "#cc8fb9", "#89c5a7", "#889dd8", "#e4a688",
    "#b3c886", "#ce8497", "#79accf", "#ae98c6", "#d4adbb", "#6ca8a3",
  ]),
};

export const defaultRampColors: ColorRampStops = [
  "#365783", "#3b6ea0", "#32879f", "#46a69d", "#8cbd88", "#d3c675", "#f3c75e",
];
export const defaultRampRange: ColorInterval = [0, 100];

export function colorExtent(values: Float32Array | null): ColorInterval | null {
  if (!values) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    min = Math.min(value, min);
    max = Math.max(value, max);
  }
  return min < max ? [min, max] : null;
}

export function colorRamp(stops: ColorRampStops, [start, end]: ColorInterval): string[] {
  const rgb = (color: string) => [1, 3, 5].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16));
  const samples = stops.map(rgb);
  const segments = samples.length - 1;
  // Encode the selected range in the gradient so the renderer can keep its data buffers.
  return Array.from({ length: 128 }, (_, index) => {
    const position = index * 100 / 127;
    const offset = segments * Math.max(0, Math.min(1, (position - start) / Math.max(1, end - start)));
    const segment = Math.min(segments - 1, Math.floor(offset));
    const weight = offset - segment;
    const first = samples[segment], last = samples[segment + 1];
    return `#${first.map((channel, i) => Math.round(channel + (last[i] - channel) * weight).toString(16).padStart(2, "0")).join("")}`;
  });
}
