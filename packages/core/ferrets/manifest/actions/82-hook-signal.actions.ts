/** A harness hook's report about its own ferret: the one route a hook script posts to. */
import { route } from '@ferretry/kernel/manifest';
import { FLEET_USE, fragment } from '../kit.ts';

export default fragment({
  routes: [
    // Not `POST /v1/ferrets/:ferretId/signal` (a ferret's own words, and a person's for any ferret): this one takes NO
    // ferret from the path or the body, only the caller's own credential's, so it can never be about another ferret.
    route('POST /v1/ferrets/hook-event', {
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_USE,
      noStore: true,
      audit: { skip: 'a harness hook report is a fact about the ferret, rate-limited per ferret, and records nothing' },
      guard: { none: 'takes one kind word and answers none of the ferret’s text' },
      naturallyIdempotent: 'a repeat only brings a sweep forward again; sweeps coalesce and the rate limit bounds them',
    }),
  ],
});
