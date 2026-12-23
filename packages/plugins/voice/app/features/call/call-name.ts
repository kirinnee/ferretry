/**
 * WHO A CALL IS WITH, in words (owner, 2026-12-22: the bar read "Mwbn0003-5e55c4ee"). The rule is the chat's own
 * (`session-chat-page.tsx`): the ferret's callsign, else its task's name, else its id as it is.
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
): Promise<CallNameFacts | undefined> {
  try {
    const read = CallNameFacts.safeParse(await client.call('GET /v1/ferrets/:ferretId', { params: { ferretId } }));
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}
