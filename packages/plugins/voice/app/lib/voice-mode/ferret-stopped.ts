/**
 * A STOPPED FERRET CANNOT BE TALKED TO. The machine refuses to hand it a message (`send_refused`), and a voice mode that
 * said "Listening." over that would hear the person out and send nothing. So voice mode asks Ferrets for the ferret's own
 * state first (`GET /v1/ferrets/:ferretId`) and, when it is stopped, says so in one sentence with a Resume button (Ferrets' own
 * resume, `POST /v1/ferrets/:ferretId/resume`), and starts once the ferret is back.
 *
 * A ferret that cannot be read is NOT taken for a stopped one: voice mode goes on as it always did.
 */
import { z } from 'zod';
import type { TurnOutcome } from '../../../contract/index.ts';
import type { VoicePluginClient } from '../../shell-voice.ts';
import type { VoiceModeStore } from './voice-mode-state.ts';

/** What the notice says. */
export const STOPPED_SENTENCE = 'This ferret is stopped';

/** The one field of a ferret's summary this reads. */
const StateOnly = z.object({ state: z.string() });

type CallClient = Pick<VoicePluginClient, 'call'>;

/** Whether Ferrets says this ferret is stopped. A refusal, a missing ferret or an unreadable answer is "not known to be". */
export async function ferretIsStopped(client: CallClient, ferretId: string): Promise<boolean> {
  try {
    const read = StateOnly.safeParse(await client.call('GET /v1/ferrets/:ferretId', { params: { ferretId } }));
    return read.success && read.data.state === 'stopped';
  } catch {
    return false;
  }
}

/** Resumes a stopped ferret on the same conversation. Rejects when the machine refuses. */
export async function resumeFerret(client: CallClient, ferretId: string): Promise<void> {
  await client.call('POST /v1/ferrets/:ferretId/resume', { params: { ferretId }, body: {} });
}

/**
 * Looks into a turn the machine could not send (`send_refused`), once per turn however many snapshots repeat it: a stopped
 * ferret ends voice mode with the stopped notice and its Resume button; a running one is left exactly as it was.
 */
export function createRefusalWatch(
  client: Partial<CallClient>,
  ferretId: string,
  store: VoiceModeStore,
  disposed: () => boolean,
): (last: TurnOutcome | undefined) => void {
  let looked = -1;
  return last => {
    if (last?.code !== 'send_refused' || last.turn === looked || client.call === undefined) return;
    looked = last.turn;
    void ferretIsStopped({ call: client.call }, ferretId).then(stopped => {
      if (stopped && !disposed()) store.end(ferretId, STOPPED_SENTENCE, undefined, undefined, true);
    });
  };
}
