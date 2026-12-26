/** The owner looked at notices that only tell, or pressed one Got it for all the old ones (`daemon/lib/notices.ts`). */
import { ANSWER_RIGHT } from '@ferretry/core-asks/contract/v2';
import { manifestFragment, route } from '@ferretry/kernel/manifest';

export default manifestFragment({
  routes: [
    route('POST /v1/agenda/notices', {
      minimum: 'operator',
      caller: 'person',
      // The right a pressed Got it needs: a device that may not answer marks nothing as seen.
      capability: ANSWER_RIGHT,
      noStore: true,
      naturallyIdempotent:
        'a mark or a Got it for the words that were drawn; a repeat finds it made and changes nothing',
      audit: {
        skip: 'a Got it on a notice is an answer and stands in its own history; a look changes nothing but a seen mark',
      },
      guard: { none: 'answers ids only' },
    }),
  ],
});
