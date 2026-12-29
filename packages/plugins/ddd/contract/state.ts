import { defineState } from '@ferretry/kernel/contract';
import { MarkFileSchema } from './contexts.ts';

/** One small file per thing: a damaged one takes only its own tag away. */
export const MARKS = defineState({
  name: 'marks',
  path: 'marks/*.json',
  store: 'json',
  format: 1,
  // Two contexts out of a file of at most 64 KiB and five short reasons stay far below this.
  maxBytes: 256 * 1024,
  onDamaged: {
    narrower:
      'this one task, topic or item shows no context and its ferret is told no border; every other one keeps its own',
  },
  schema: MarkFileSchema,
});
