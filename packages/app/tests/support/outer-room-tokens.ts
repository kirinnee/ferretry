/**
 * WHICH TOKENS DRAW OUTSIDE A STYLE'S BOXES, AND WHAT EACH ROOM MUST HOLD. A control (a button, a chip, a field, a nav row)
 * paints its shadow tokens and its focus ring; a panel (a card, a bubble, a code block) paints the panel set. A popover or a
 * menu floats in a portal above everything, so no scroll box around a control cuts it, and it is not counted here.
 */
import { resolveToken } from './theme-tokens.ts';
import { type Measured, type Room, ringRoom, shadowRoom, widest } from './outer-room.ts';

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
export function drawnRoom(map: ReadonlyMap<string, string>, kind: RoomKind): Measured {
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
  return { ok: true, room: widest([...rooms, ring.room]) };
}
