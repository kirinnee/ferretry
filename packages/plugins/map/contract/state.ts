import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** What one ferret keeps on its map itself: a step is one line, a note is a promise or a page it lives by. */
export const MAP_LIMITS = { step: 120, note: 200, notes: 100, steps: 1_000, ended: 1_000 } as const;

const Instant = z.iso.datetime();

const MapFileSchema = z.strictObject({
  /** The next step of a thing, by the thing's own id, and when it was said. */
  steps: z.record(z.string(), z.strictObject({ text: z.string(), at: Instant })),
  /** The number the last note got: an id is never used twice. */
  lastNote: z.number().int().nonnegative(),
  notes: z.array(z.strictObject({ id: z.string(), text: z.string(), at: Instant })),
  /** Per ferret, up to when nothing is owed to it any more, or its end was taken note of. */
  ended: z.record(z.string(), Instant),
});
export type MapFile = z.infer<typeof MapFileSchema>;

export const NO_MAP_FILE: MapFile = { steps: {}, lastNote: 0, notes: [], ended: {} };

/** `state/map/ferrets/<ferret>.json`: only what the ferret said itself. Everything else on a map is read from its owner at each build. */
export const MAP_STATE = defineState({
  name: 'ferrets',
  path: 'ferrets/*.json',
  store: 'json',
  format: 1,
  schema: MapFileSchema,
  // 1,000 steps and 100 notes of at most 200 letters, 1,000 ends: far below this.
  maxBytes: 2 * 1024 * 1024,
  onDamaged: { narrower: 'the steps and notes are named as missing on the map, and the file is never written over' },
});
