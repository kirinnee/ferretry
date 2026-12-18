import { z } from 'zod';

/**
 * The app's copy of the one wire shape it reads from a route another half serves (today's `protocol/src/lib`): which
 * part of a ferret's pane a snapshot reads (Ferrets' snapshot route). It is not in a frozen contract yet.
 */
const SnapshotScopeSchema = z.enum(['history', 'screen']);
export type SnapshotScope = z.infer<typeof SnapshotScopeSchema>;
