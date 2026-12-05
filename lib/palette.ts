export const VIVID_PALETTE = [
  "#0F62FE", // Electric Blue
  "#6929C4", // Deep Violet
  "#007D79", // Vivid Teal
  "#D02670", // Magenta Berry
  "#DA1E28", // Crimson Red
  "#0E6027", // Emerald Forest
  "#B28600", // Rich Amber
  "#00539A", // Cobalt Ocean
  "#8A3FFC", // Royal Purple
  "#BA4E00", // Burnt Tangerine
] as const;

export function pickPaletteColor(exclude?: string): string {
  const choices = exclude
    ? VIVID_PALETTE.filter((c) => c !== exclude)
    : [...VIVID_PALETTE];
  return choices[Math.floor(Math.random() * choices.length)];
}
