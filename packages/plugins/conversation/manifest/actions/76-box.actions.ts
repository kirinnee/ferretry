/** What stands unsent in a ferret's own message box, for the person whose message waits behind it. */
import { cap } from '../../contract/index.ts';
import { route } from '@ferretry/kernel/manifest';
import { fragment, PERSON, READ } from '../kit.ts';

export default fragment({
  routes: [
    // The rights of `POST …/composer`, which sends or clears this very text and acts only while the box still holds exactly it.
    route('GET /v1/ferrets/:ferretId/box', {
      ...PERSON,
      capability: cap('terminal', 'use'),
      ...READ,
      guard: {
        none: 'the text in the message box, person caller only, served raw: sending or clearing it must name it exactly',
      },
    }),
  ],
});
