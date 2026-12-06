import type { CSSProperties } from "react";

const rgb = (hex: string) => {
  const n = parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};
const lum = ([r, g, b]: readonly number[]) => {
  const f = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
};

/**
 * CSS variables that theme a page after one company's colour.
 * --brand: the colour as-is (fills, glows). --brand-hi: lifted until it reads on the night
 * background (lines, text). --brand-ink: black or white, whichever reads on a --brand fill.
 */
export function brandTheme(hex: string): CSSProperties {
  const c = rgb(hex);
  let hi = [...c];
  for (let i = 0; i < 12 && lum(hi) < 0.28; i++) hi = hi.map((v) => Math.round(v + (255 - v) * 0.18));
  const ink = lum(c) > 0.32 ? "#0b0b0b" : "#ffffff";
  return {
    "--brand": hex,
    "--brand-rgb": c.join(" "),
    "--brand-hi": `rgb(${hi.join(" ")})`,
    "--brand-ink": ink,
  } as CSSProperties;
}

export const brandHi = (hex: string) => (brandTheme(hex) as Record<string, string>)["--brand-hi"]!;
