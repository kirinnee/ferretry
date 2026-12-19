/**
 * Reads WHY one ferret is where it is, and keeps reading while the tab is visible. A stopped ferret reads its newest stop cause;
 * a running one reads its ladder step from the Warden's status. Every read that fails leaves the last answer — or none — in place:
 * a header chip is never an error.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { FerretSummarySchema } from '@ferretry/core-ferrets/contract';
import { every as repeatEvery } from '../../lib/every.ts';
import { wardenClientOf } from '../../lib/warden-client.ts';
import type { FerretWhy } from './ferret-why.tsx';
import { CausesAnswerSchema, latestStop, ladderStepOf, stepChip, stoppedChip } from './ferret-why-model.ts';

const FERRETS_ROUTE = 'GET /v1/ferrets' as const;
const CAUSES_ROUTE = 'GET /v1/ferrets/:ferretId/causes' as const;
const FerretsSchema = z.array(FerretSummarySchema);

/** A header chip changes on a ferret's own pace, seconds apart at the quickest. */
const WHY_POLL_MS = 15_000;

/** One read: the ferret's state, then the cause or the step that goes with it. `null` is nothing to say. */
export async function readFerretWhy(client: PluginClient, ferret: string): Promise<FerretWhy | null> {
  const state = FerretsSchema.parse(await client.call<unknown>(FERRETS_ROUTE)).find(row => row.id === ferret)?.state;
  if (state === undefined) return null;
  if (state === 'stopped') {
    const answer = CausesAnswerSchema.parse(await client.call<unknown>(CAUSES_ROUTE, { params: { ferretId: ferret } }));
    const stop = latestStop(answer.causes);
    return stop === undefined ? null : { kind: 'stopped', actor: stop.actor.kind, chip: stoppedChip(stop) };
  }
  const step = ladderStepOf((await wardenClientOf(client).status()).ladder, ferret);
  return step === undefined ? null : { kind: 'step', step, chip: stepChip(step) };
}

const documentHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

/** `every` and `isHidden` are the shell's clock and the document's own visibility unless a test drives them; keep their identity stable. */
export function useFerretWhy(
  client: PluginClient,
  ferret: string,
  options: { readonly every?: typeof repeatEvery; readonly isHidden?: () => boolean } = {},
): FerretWhy | null {
  const { every = repeatEvery, isHidden = documentHidden } = options;
  const [held, setHeld] = useState<{ readonly ferret: string; readonly why: FerretWhy | null } | null>(null);
  const poll = useMemo(() => ({ client, ferret }), [client, ferret]);
  useEffect(() => {
    if (poll.ferret === '') return;
    let live = true;
    const read = (): void => {
      if (isHidden()) return;
      readFerretWhy(poll.client, poll.ferret).then(
        why => {
          if (live) setHeld({ ferret: poll.ferret, why });
        },
        () => undefined,
      );
    };
    read();
    const stop = every(read, WHY_POLL_MS);
    return () => {
      live = false;
      stop();
    };
  }, [poll, every, isHidden]);
  return held !== null && held.ferret === ferret ? held.why : null;
}
