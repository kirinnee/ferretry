/**
 * Reads WHY one ferret is where it is, and keeps reading while the tab is visible. A stopped ferret reads its newest stop cause;
 * a running one reads its ladder step from the Warden's status. A single read that fails leaves the last answer — or none —
 * in place; two in a row clear it, since a chip nobody can re-prove is a guess. A header chip is never an error.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { endedWhy, FerretSummarySchema } from '@ferretry/core-ferrets/contract';
import { every as repeatEvery } from '../../lib/every.ts';
import { wardenClientOf } from '../../lib/warden-client.ts';
import type { FerretWhy } from './ferret-why.tsx';
import {
  CausesAnswerSchema,
  endedChip,
  latestStop,
  ladderStepOf,
  stepChip,
  stoppedBy,
  stoppedChip,
} from './ferret-why-model.ts';

/** The one ferret the header is about: read every few seconds, so never the list of them all, which grows with the machine. */
const FERRET_ROUTE = 'GET /v1/ferrets/:ferretId' as const;
const CAUSES_ROUTE = 'GET /v1/ferrets/:ferretId/causes' as const;
/** A header chip changes on a ferret's own pace, seconds apart at the quickest. */
const WHY_POLL_MS = 15_000;

/** One failed read is a blip and the last chip stays; this many in a row and it is stale, so it goes. */
const FAILED_READS_BEFORE_CLEAR = 2;

const isNotThere = (failure: unknown): boolean => (failure as { readonly status?: unknown } | null)?.status === 404;

/** One read: the ferret's state, then the cause or the step that goes with it. `null` is nothing to say. */
export async function readFerretWhy(client: PluginClient, ferret: string): Promise<FerretWhy | null> {
  const params = { ferretId: ferret };
  const row = await client.call<unknown>(FERRET_ROUTE, { params }).then(
    answer => FerretSummarySchema.parse(answer),
    (failure: unknown) => {
      if (isNotThere(failure)) return undefined;
      throw failure;
    },
  );
  if (row === undefined) return null;
  if (row.state === 'stopped') {
    // It never got going, and the chat under this header says so with the reason: a sentence that long is not said twice.
    if (row.cause?.kind === 'start_failed') return null;
    const answer = CausesAnswerSchema.parse(await client.call<unknown>(CAUSES_ROUTE, { params }));
    // A stop that is the NEWEST line still holds (it can follow a clean exit, or a stop that threw): it is the answer. Otherwise an
    // end nobody chose (a crash, a signal) is the ferret's latest end and outranks an older stop from before a revive.
    const ended = answer.causes.at(-1)?.act === 'stop' ? undefined : endedWhy(row.cause);
    if (ended !== undefined) return { kind: 'stopped', actor: 'ended', chip: endedChip(ended) };
    const stop = latestStop(answer.causes);
    if (stop === undefined) return null;
    const subject = { ferret, parent: row.parent };
    return { kind: 'stopped', actor: stoppedBy(stop, subject), chip: stoppedChip(stop, subject) };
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
    let failed = 0;
    const read = (): void => {
      if (isHidden()) return;
      readFerretWhy(poll.client, poll.ferret).then(
        why => {
          failed = 0;
          if (live) setHeld({ ferret: poll.ferret, why });
        },
        () => {
          failed += 1;
          if (live && failed >= FAILED_READS_BEFORE_CLEAR) setHeld({ ferret: poll.ferret, why: null });
        },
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
