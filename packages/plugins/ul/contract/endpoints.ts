import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { ShownWordsSchema, WordsChangeSchema } from './words.ts';

export const UlEndpoints = endpoints({
  /** The words that hold where a text stands. `:kind` is item | topic | task | ferret | project. */
  words: endpoint('GET /v1/ul/words/:kind/:id', { response: ShownWordsSchema }),
  /** Only an item's and a topic's words are written. */
  change: endpoint('PUT /v1/ul/words/:kind/:id', {
    request: WordsChangeSchema,
    maxBytes: 256 * 1024,
    response: ShownWordsSchema,
  }),
});
