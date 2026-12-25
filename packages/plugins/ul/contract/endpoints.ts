import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { ShownWordsSchema, WordsChangeSchema } from './words.ts';

export const UlEndpoints = endpoints({
  words: endpoint('GET /v1/ul/words/:kind/:id', { response: ShownWordsSchema }),
  change: endpoint('PUT /v1/ul/words/:kind/:id', {
    request: WordsChangeSchema,
    maxBytes: 256 * 1024,
    response: ShownWordsSchema,
  }),
});
