/**
 * The coats of the landing page's pack: the SAME ferret in another colour. A coat moves only the fur, the outline's
 * blue and the chest wash (hue, saturation, lightness); the face, the mask, the eyes and the props stay as they are.
 * It is a pure text rewrite of a drawn svg, so one drawing makes every coat and nothing in the app bundle knows it.
 */
import { INK } from '../src/ui/ferret/palette.ts';

export type CoatName = 'teal' | 'plum' | 'cinnamon' | 'silver' | 'night' | 'moss';

/** Per coat: [hue degrees, saturation factor, lightness factor] for the fur colours and for the chest colours. */
const COATS: Readonly<Record<CoatName, { readonly fur: Triple; readonly chest: Triple }>> = {
  teal: { fur: [193, 1.05, 1], chest: [165, 0.6, 1.08] },
  plum: { fur: [292, 0.95, 1], chest: [335, 0.8, 1.12] },
  cinnamon: { fur: [20, 1.35, 1.02], chest: [38, 1.25, 1.16] },
  silver: { fur: [225, 0.32, 1.22], chest: [215, 0.35, 1.18] },
  night: { fur: [236, 1.15, 0.78], chest: [200, 0.9, 1] },
  moss: { fur: [130, 0.6, 0.98], chest: [70, 0.6, 1.1] },
};

type Triple = readonly [number, number, number];

/** Every fur colour the drawing uses (its gradients included) and every chest colour (the wash included). */
const FUR: readonly string[] = [
  '#757ba7',
  '#666c9c',
  '#4c5088',
  '#43487b',
  '#393d6e',
  '#6a719f',
  '#5f6698',
  '#6870a0',
  '#4d5287',
  '#474b7e',
  '#7d84b0',
  INK.navy,
  INK.fur,
  INK.furLow,
  INK.rim,
  INK.deep,
  INK.sheen,
];
const CHESTS: readonly string[] = [
  INK.chest,
  INK.chestDeep,
  '#afcfdb',
  '#abccd9',
  '#a4c8d6',
  '#a0c6d5',
  '#9cc3d3',
  '#86b0c9',
  '#83adc7',
  '#86b1c9',
];

const hsl = (hex: string): readonly [number, number, number] => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
};

const toHex = (h: number, s: number, l: number): string => {
  const sat = Math.min(1, s);
  const light = Math.min(0.97, l);
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12;
    const value = light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
};

const recolour = (colours: readonly string[], [hue, sat, light]: Triple): ReadonlyMap<string, string> =>
  new Map(
    colours.map(colour => {
      const [, s, l] = hsl(colour);
      return [colour, toHex(hue, s * sat, l * light)] as const;
    }),
  );

/** A drawn svg in another coat. Only the hex colours the two lists name change. */
export function wearCoat(svg: string, coat: CoatName): string {
  const { fur, chest } = COATS[coat];
  const map = new Map([...recolour(FUR, fur), ...recolour(CHESTS, chest)]);
  return svg.replace(/#[0-9a-f]{6}/g, match => map.get(match) ?? match);
}
