/** Later until something happens (`contract/waits.ts`): what an item can wait for, what waits, and the word before its Later. */
import { ANSWER_RIGHT } from '@ferretry/core-asks/contract/v2';
import { manifestFragment, route } from '@ferretry/kernel/manifest';

const read = {
  minimum: 'operator',
  caller: 'person',
  noStore: true,
  audit: { skip: 'a read of what items wait for' },
  guard: { none: 'names of ferrets, tasks and pull requests; no pane, page or vault text' },
} as const;

export default manifestFragment({
  routes: [
    route('GET /v1/agenda/waits', read),
    route('GET /v1/agenda/waits/:ask', read),
    route('PUT /v1/agenda/waits/:ask', {
      minimum: 'operator',
      caller: 'person',
      // The right a Later needs: a device that may not answer puts nothing off.
      capability: ANSWER_RIGHT,
      noStore: true,
      naturallyIdempotent: 'the same wait written again replaces itself; alone it puts nothing off',
      audit: { skip: 'it does nothing by itself: the Later that follows stands in the history of the item' },
      guard: { none: 'answers a fact, no text' },
    }),
  ],
});
