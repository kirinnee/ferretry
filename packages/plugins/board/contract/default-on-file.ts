import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BoardInstantSchema } from './refs.ts';

/**
 * `state/board/default-on.json`: since when a project's board is on without anybody switching it (`daemon/lib/projects/board-switch.ts`).
 * Written once, by the first start that knows the default, and never changed: work from before it is not reminded of the Board.
 */
const DefaultOnFileSchema = z.strictObject({ format: z.literal(1), since: BoardInstantSchema });
export type DefaultOnFile = z.infer<typeof DefaultOnFileSchema>;

export const DEFAULT_ON = defineState({
  name: 'default-on',
  path: 'default-on.json',
  store: 'json',
  format: 1,
  schema: DefaultOnFileSchema,
  maxBytes: 4_096,
  onDamaged: { narrower: 'a damaged file counts as "since this start", so a ferret that already runs is told nothing' },
});
