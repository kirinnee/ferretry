/**
 * WHO A CALL IS WITH, in words: never a bare id where the ferret's callsign or its task's name exists. The rule is the
 * chat's own (`session-chat-page.tsx`): the ferret's callsign, else its task's name, else its id as it is.
 *
 * The facts come from Ferrets' own record of the ferret (`GET /v1/ferrets/:ferretId`), read over the call's own client, because
 * the bar stands on pages where that chat was never loaded. Only these three fields are read.
 */
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import type { VoicePluginClient } from '../../shell-voice.ts';

const CallNameFacts = z.object({
  name: z.string().optional(),
  title: z.string().optional(),
  /** Present only when no callsign could be made, so `name` is the ferret's own id. */
  unnamed: z.literal(true).optional(),
});

export type CallNameFacts = z.infer<typeof CallNameFacts>;

/** The words for a ferret: callsign, then task, then the id unchanged. */
export const callNameOf = (ferretId: string, facts?: CallNameFacts): string =>
  (facts?.unnamed === true ? '' : displayCallsign(facts?.name)) || (facts?.title ?? '').trim() || ferretId;

/** Reads the ferret's facts; `undefined` when the machine cannot say (a refusal, a missing ferret, an unreadable answer). */
export async function readCallNameFacts(
  client: Pick<VoicePluginClient, 'call'>,
  ferretId: string,
  signal?: AbortSignal,
): Promise<CallNameFacts | undefined> {
  try {
    // QUIET: the page reads this on its own (a seat, a poll), so a daemon asking for a passkey step-up answers with a refusal
    // and never raises a prompt in the middle of something the person is doing. A signal ends a read the call no longer needs.
    const read = CallNameFacts.safeParse(
      await client.call('GET /v1/ferrets/:ferretId', {
        params: { ferretId },
        quiet: true,
        ...(signal === undefined ? {} : { signal }),
      }),
    );
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}
