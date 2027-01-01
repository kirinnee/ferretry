import { z } from 'zod';
import { AgendaListSnapshotSchema } from './agenda.ts';

/**
 * ONE FERRET'S LIST AS A READER TAKES IT: {@link AgendaListSnapshotSchema} with every check but its bound of twenty items. A ferret may hold
 * many more open notices than that (`MAX_OPEN_PER_FERRET`), and a reader that refused them said "Too big" about an act that had gone through.
 * How many come is the daemon's to bound; a reader has no number of its own.
 *
 * It has a door of its own (`@ferretry/core-asks/contract/list-read`) and stays out of the barrel: the barrel's shapes are the number an open
 * page is held by, so widening the shape there would close every part that reads it.
 */
export const AgendaListReadSchema = AgendaListSnapshotSchema.safeExtend({
  items: z.array(AgendaListSnapshotSchema.shape.items.element),
});
