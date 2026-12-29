/** A harness hook's question about its own ferret: the one route a hook script reads an answer from. */
import { route } from '@ferretry/kernel/manifest';
import { FLEET_USE, fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('POST /v1/ferrets/hook-ask', {
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_USE,
      noStore: true,
      audit: {
        skip: 'a harness hook asks for a sentence about its own ferret, rate-limited per ferret, and records nothing',
      },
      guard: {
        none: 'takes one word and answers Ferretry’s own sentence and the titles of the ferret’s own tasks, never a message',
      },
      naturallyIdempotent: 'a read: it changes nothing, and a repeat answers how things stand then',
    }),
  ],
});
