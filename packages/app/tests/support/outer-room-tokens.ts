/**
 * WHICH TOKENS DRAW OUTSIDE A STYLE'S BOXES, AND WHAT EACH ROOM MUST HOLD. A control (a button, a chip, a field, a nav row)
 * paints its shadow tokens and its focus ring; a panel (a card, a bubble, a code block) paints the panel set. A popover or a
 * menu floats in a portal above everything, so no scroll box around a control cuts it, and it is not counted here.
 */
import { resolveToken } from './theme-tokens.ts';
import { hoverLift, lengthPx, type Measured, type Room, ringRoom, shadowRoom, widest } from './outer-room.ts';

export const CONTROL_SHADOW_TOKENS = ['shadow-control', 'shadow-sm', 'ghost-shadow', 'nav-sel-shadow'] as const;
export const PANEL_SHADOW_TOKENS = [
  'shadow-panel',
  'shadow-md',
  'bubble-shadow',
  'card-shadow',
  'md-code-shadow',
] as const;

export type RoomKind = 'control' | 'panel';

/** The room a style's resolved tokens say it draws for `kind`, or why that cannot be read. */
export function drawnRoom(map: ReadonlyMap<string, string>, kind: RoomKind, styleCss: string): Measured {
  const tokens = kind === 'control' ? CONTROL_SHADOW_TOKENS : PANEL_SHADOW_TOKENS;
  const rooms: Room[] = [];
  for (const name of tokens) {
    const resolved = resolveToken(map, name);
    if (!resolved.ok) return { ok: false, reason: resolved.reason };
    const measured = shadowRoom(resolved.value);
    if (!measured.ok) return { ok: false, reason: `--${name}: ${measured.reason}` };
    rooms.push(measured.room);
  }
  const width = resolveToken(map, 'focus-width');
  const offset = resolveToken(map, 'focus-offset');
  if (!width.ok) return { ok: false, reason: width.reason };
  if (!offset.ok) return { ok: false, reason: offset.reason };
  const ring = ringRoom(width.value, offset.value);
  if (!ring.ok) return ring;
  // A press moves the box into its shadow (right and down); a hover LIFTS it up and left, so it paints further past the top and left.
  const press = resolveToken(map, 'press-translate');
  const pressed = press.ok ? (lengthPx(press.value) ?? 0) : 0;
  const widestDrawn = widest([...rooms, ring.room, { top: 0, right: pressed, bottom: pressed, left: 0 }]);
  const lift = hoverLift(styleCss)[kind];
  return {
    ok: true,
    room: {
      top: widestDrawn.top + lift.top,
      right: widestDrawn.right,
      bottom: widestDrawn.bottom,
      left: widestDrawn.left + lift.left,
    },
  };
}
