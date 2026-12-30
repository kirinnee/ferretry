/**
 * A STOP WHOSE ANSWER WAS LOST: the connection went away, or the phone slept, in the seconds a stop takes. That says nothing about the stop, and "was not
 * stopped" would be wrong most of the time. So the ferret is looked at, for as long as a stop can take, until it says stopped.
 */

import { FerretSummarySchema } from '../../../contract/index.ts';
import type { FerretsClient } from '../../lib/client.ts';

/** A stop of a program that hangs with others under it was seen to take 17 seconds: so many looks, this far apart. */
const LOOKS = 10;
const LOOK_MS = 2_000;

/** What the app's client puts on a call that died on the way: `delivery` is `unsent` when it surely never left. */
export const answerLost = (reason: unknown): boolean => {
  const { carrier, delivery } = (reason ?? {}) as { readonly carrier?: unknown; readonly delivery?: unknown };
  return carrier === true && delivery !== 'unsent';
};

/** `refused`: the machine answered no. `unknown`: no answer came, and no look in that time saw it stopped. */
export const whatCameOfStop = async (
  client: FerretsClient,
  ferret: string,
  reason: unknown,
  lookMs: number = LOOK_MS,
): Promise<'stopped' | 'refused' | 'unknown'> => {
  if (!answerLost(reason)) return 'refused';
  for (let look = 0; look < LOOKS; look += 1) {
    if (look > 0) await new Promise(resolve => setTimeout(resolve, lookMs));
    // A look that fails too says nothing: the connection may be on its way back.
    const seen = await client.call<unknown>('GET /v1/ferrets/:ferretId', { params: { ferretId: ferret } }).then(
      answer => FerretSummarySchema.parse(answer).state,
      () => undefined,
    );
    if (seen === 'stopped') return 'stopped';
  }
  return 'unknown';
};
