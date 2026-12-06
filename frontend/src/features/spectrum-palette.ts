// Fixed display-only Teal ramp (deep teal-black -> teal -> ice cyan -> soft warm-white peak).
// Keep the acoustic intensity range and tile cache independent of display colors.
const stops = [
  [7, 17, 19],
  [11, 41, 43],
  [13, 92, 92],
  [18, 165, 148],
  [94, 234, 212],
  [242, 250, 224],
];
export const spectrumPalette = Array.from({ length: 256 }, (_, intensity) => {
  const position = intensity / 255 * (stops.length - 1);
  const index = Math.min(Math.floor(position), stops.length - 2);
  const fraction = position - index;
  return stops[index].map((channel, component) => Math.round(channel + (stops[index + 1][component] - channel) * fraction));
});
