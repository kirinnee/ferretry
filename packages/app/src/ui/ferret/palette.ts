/**
 * The ferret's colours, taken from the owner's painting. They are fixed on purpose: the ferret is a picture, not a
 * themed control, so it looks the same on every theme and reads on both a light and a dark page. (The one-colour
 * mark is the exception; it paints with `currentColor`.)
 */
export const INK = {
  navy: '#2b305a',
  ink: '#1c1a2e',
  fur: '#6d739f',
  furLow: '#5d6395',
  rim: '#474b81',
  deep: '#3b3f70',
  sheen: '#adc4d7',
  cream: '#f3ede1',
  white: '#fbf9f5',
  creamShade: '#dcc8be',
  mask: '#443f59',
  amber: '#de9843',
  gold: '#f3c971',
  iris1: '#e08a2c',
  iris2: '#f6bd45',
  blush: '#ec9a9b',
  nose: '#3a3245',
  noseShine: '#9a90a6',
  chest: '#94bcd0',
  chestDeep: '#6894b5',
  paw: '#494560',
  pawShade: '#333149',
  pawSheen: '#8f8aa7',
  tongue: '#e07f86',
} as const;
