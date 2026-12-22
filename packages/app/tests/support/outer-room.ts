/**
 * HOW FAR A STYLE DRAWS OUTSIDE ITS BOXES, READ FROM ITS TOKENS WITHOUT A BROWSER. A hard shadow, a blur, a glow and a focus
 * ring all paint beyond the border box, and a box around the control that cuts (`overflow`, `contain: paint`, `clip-path`) then
 * shaves them off. Each style DECLARES that outer room per side (`--room-control-*`, `--room-panel-*`, beside its shadows in
 * `style.css`) and `theme-outer-room.test.ts` fails when a declaration is smaller than what the style's own shadow and focus
 * tokens draw. This file is the measuring: pure, total, and it says "cannot measure" instead of guessing.
 *
 * What it measures: the OUTER layers of a `box-shadow` list (an `inset` layer paints inside and is skipped), as
 * spread + HALF the blur on every side (a soft edge fades out; the lead's rule, 2026-12-22), moved by the offset; and a focus ring, as its width plus a positive offset.
 * Also the hover lift (a style that moves a hovered box up and left, `hoverLift`) and the press (`--press-translate`).
 * What it does not: a tilt (a `rotate()` grows a box by an amount that depends on the box), a `filter: drop-shadow`, a pseudo-element
 * the style draws itself. Those stay in the browser check (`tests/support/browser/outer-room.ts`).
 */

export interface Room {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export type Measured = { readonly ok: true; readonly room: Room } | { readonly ok: false; readonly reason: string };

export const NO_ROOM: Room = { top: 0, right: 0, bottom: 0, left: 0 };

/** The largest of several rooms, side by side. */
export const widest = (rooms: readonly Room[]): Room => ({
  top: Math.max(0, ...rooms.map(room => room.top)),
  right: Math.max(0, ...rooms.map(room => room.right)),
  bottom: Math.max(0, ...rooms.map(room => room.bottom)),
  left: Math.max(0, ...rooms.map(room => room.left)),
});

/** `text` split at its top-level `separator` characters, never inside parentheses. */
function splitTop(text: string, separator: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (depth === 0 && separator.test(char)) {
      if (index > from) out.push(text.slice(from, index));
      from = index + 1;
    }
  }
  if (from < text.length) out.push(text.slice(from));
  return out.map(part => part.trim()).filter(part => part !== '');
}

/** A length in px: `0`, `3px`, `-2.5px`, or a `calc()` of those with `+ - * /`. `undefined` for anything else (a unit, a `var()`). */
export function lengthPx(text: string): number | undefined {
  const source = text.trim().replace(/\bcalc(?=\()/gu, '');
  const tokens = source.match(/-?\d*\.?\d+(?:px)?|[()+\-*/]/gu);
  if (tokens === null || tokens.join('') !== source.replace(/\s+/gu, '')) return undefined;
  let at = 0;
  const peek = (): string | undefined => tokens[at];
  const atom = (): number => {
    const token = tokens[at++];
    if (token === undefined) throw new Error('end');
    if (token === '(') {
      const inner = sum();
      if (tokens[at++] !== ')') throw new Error('close');
      return inner;
    }
    const value = Number.parseFloat(token);
    if (Number.isNaN(value)) throw new Error('number');
    return value;
  };
  const product = (): number => {
    let value = atom();
    while (peek() === '*' || peek() === '/') {
      const operator = tokens[at++];
      const right = atom();
      value = operator === '*' ? value * right : value / right;
    }
    return value;
  };
  function sum(): number {
    let value = product();
    while (peek() === '+' || peek() === '-') {
      const operator = tokens[at++];
      const right = product();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  }
  try {
    const value = sum();
    return at === tokens.length && Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The outer room of one resolved `box-shadow` value (`none` is none). */
export function shadowRoom(value: string): Measured {
  const text = value.trim();
  if (text === '' || text === 'none') return { ok: true, room: NO_ROOM };
  const rooms: Room[] = [];
  for (const layer of splitTop(text, /,/u)) {
    const parts = splitTop(layer, /\s/u);
    if (parts.some(part => part === 'inset')) continue;
    const lengths: number[] = [];
    for (const part of parts) {
      if (/^[-+.\d]/u.test(part) || part.startsWith('calc(')) {
        const px = lengthPx(part);
        if (px === undefined) return { ok: false, reason: `cannot read the length "${part}" in "${layer}"` };
        lengths.push(px);
      }
    }
    if (lengths.length < 2 || lengths.length > 4)
      return { ok: false, reason: `not an offset, blur and spread: "${layer}"` };
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
    if (blur < 0) return { ok: false, reason: `a negative blur in "${layer}"` };
    const reach = spread + blur / 2;
    rooms.push({
      top: Math.max(0, reach - y),
      right: Math.max(0, reach + x),
      bottom: Math.max(0, reach + y),
      left: Math.max(0, reach - x),
    });
  }
  return { ok: true, room: widest(rooms) };
}

/** The room a focus ring takes: its width plus a positive offset on every side (a negative offset draws inside the box). */
export function ringRoom(width: string, offset: string): Measured {
  const w = lengthPx(width);
  const o = lengthPx(offset);
  if (w === undefined || o === undefined)
    return { ok: false, reason: `cannot read the focus ring "${width}" / "${offset}"` };
  const reach = Math.max(0, w + o);
  return { ok: true, room: { top: reach, right: reach, bottom: reach, left: reach } };
}

/** A room as the four numbers a style declares, in px. */
export const SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type Side = (typeof SIDES)[number];

/** `css` without its comments. */
const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//gu, '');

/**
 * What a style's HOVER moves a box by, read from its rules (`translate: -2px -2px`, `transform: translate(-2px, -2px)` in a rule whose
 * selector says `:hover`): a box lifted up and to the left paints that much further past its top and left, shadow and all. Only the
 * negative parts count (the positive ones move into the shadow). A rule is a `control` unless its selector names a card, panel or bubble.
 */
export function hoverLift(css: string): { readonly control: Room; readonly panel: Room } {
  const controls: Room[] = [];
  const panels: Room[] = [];
  for (const rule of withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const selector = rule[1] as string;
    if (!selector.includes(':hover')) continue;
    const body = rule[2] as string;
    const both =
      /(?:^|[;\s])translate:\s*(-?[\d.]+)px\s+(-?[\d.]+)px/u.exec(body) ??
      /transform:\s*translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/u.exec(body);
    if (both === null) continue;
    const dx = Number(both[1]);
    const dy = Number(both[2]);
    const room: Room = { top: Math.max(0, -dy), right: 0, bottom: 0, left: Math.max(0, -dx) };
    (/card|panel|bubble/iu.test(selector) ? panels : controls).push(room);
  }
  return { control: widest(controls), panel: widest(panels) };
}
