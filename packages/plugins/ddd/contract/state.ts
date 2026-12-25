import { defineState } from '@ferretry/kernel/contract';
import { MarkFileSchema } from './contexts.ts';

/** One small file per thing: a damaged one takes only its own tag away. */
export const MARKS = defineState({
  name: 'marks',
  path: 'marks/*.json',
  store: 'json',
  format: 1,
  onDamaged: {
    narrower:
      'this one task, topic or item shows no context and its ferret is told no border; every other one keeps its own',
  },
  schema: MarkFileSchema,
});
