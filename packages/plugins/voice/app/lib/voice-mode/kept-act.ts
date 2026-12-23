/**
 * SEND AND DROP FOR KEPT WORDS (V-5), the one way both places that offer them act: the line beside the composer (`kept-words.tsx`)
 * and the call bar (`call-notes.tsx`). Send reuses the turn's own send id on the machine, so a double tap, or a tap the answer to which
 * was lost, is ONE message. Never sent for the person: it only runs when they tap.
 */
import type { VoicePluginClient } from '../../shell-voice.ts';
import type { KeptHeld } from './voice-mode-state.ts';

export const KEPT_SEND_ROUTE = 'POST /v1/voice/kept/:turn/send';
export const KEPT_DROP_ROUTE = 'POST /v1/voice/kept/:turn/drop';

/** What came of a tap: the words are settled (sent, dropped, or no longer held by the machine) or the machine said why not. */
export type KeptResult = { readonly settled: true } | { readonly settled: false; readonly problem: string };

const sentenceOf = (error: unknown): string => {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message !== '' ? message : 'The machine did not answer.';
};

export async function actOnKept(
  client: Pick<VoicePluginClient, 'call'>,
  ferretId: string,
  held: KeptHeld,
  route: typeof KEPT_SEND_ROUTE | typeof KEPT_DROP_ROUTE,
): Promise<KeptResult> {
  try {
    await client.call(route, { params: { turn: String(held.turn) }, body: { ferretId, streamId: held.streamId } });
    return { settled: true };
  } catch (error) {
    // A 404 says the machine no longer has them (ten minutes, or a restart); a `kept_changed` 409 says what it holds now is
    // another stream's or turn's words. Either way these are not on offer any more (a newer offer arrives in its own stream).
    const refusal = error as { status?: unknown; code?: unknown } | null;
    if (refusal?.status === 404 || refusal?.code === 'kept_changed') return { settled: true };
    return { settled: false, problem: sentenceOf(error) };
  }
}
