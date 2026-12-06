// Fixed display-only ramp shared with MCP timeline visual: deep navy -> cobalt -> teal -> warm yellow -> cream.
// Keep the acoustic intensity range and tile cache independent of display colors.
const stops = [
  [11, 19, 43],
  [21, 63, 110],
  [20, 167, 182],
  [230, 207, 86],
  [255, 252, 223],
];
export const spectrumPalette = Array.from({ length: 256 }, (_, intensity) => {
  const position = intensity / 255 * (stops.length - 1);
  const index = Math.min(Math.floor(position), stops.length - 2);
  const fraction = position - index;
  return stops[index].map((channel, component) => Math.round(channel + (stops[index + 1][component] - channel) * fraction));
});
