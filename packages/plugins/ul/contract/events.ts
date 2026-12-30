import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { WritableKindSchema } from './words.ts';

/**
 * The words of an item or a topic were written, published after the write landed. A wake-up for open pages and nothing else: it carries
 * no word, and the truth is `GET /v1/ul/words/:kind/:id`.
 */
export const UlWordsChanged = defineEvent(
  'ul.words-changed',
  z.strictObject({ kind: WritableKindSchema, id: z.string().min(1) }),
);
