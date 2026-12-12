/**
 * How the phone hands a spoken turn to the ferret when the machine is not the one sending.
 *
 * On the machine's engine the MACHINE sends each utterance (`(voice) <words>`, a stable send id). On the phone's engine the
 * phone puts the same message in CONVERSATION'S durable outbox (`conversation.enqueue-send`), under an id of its own: the
 * outbox is the one writer of a message from this device, so it is saved on this device first, retried until the machine has
 * it, and sent under that id even after a reload. The id is `phone-<loopKey>:<n>`, the loop key random per loop instance, so
 * a repeat of one turn is ONE message and a new loop never reuses an old turn's id. There is no retry of the phone's own.
 */
import {
  CONVERSATION_ENQUEUE_SEND_HOOK,
  CONVERSATION_PROVIDED_APP_HOOKS,
  type EnqueueSendResult,
} from '@ferretry/plugin-conversation/contract';
import { useAppHook, useViewPlace } from '@ferretry/app';
import {
  ENTRY_RENEW_MS,
  NOTE_HEARD_WORDS,
  NOTE_UNHEARD_WORDS,
  noteText,
  type TextCut,
  type VoiceEntryRequest,
} from '../../../contract/index.ts';
import type { VoicePluginClient } from '../../shell-voice.ts';

const SPOKEN_PREFIX = '(voice) ';
const ENTRY_ROUTE = 'POST /v1/voice/entry';

/** The sentence when Conversation does not offer the outbox (not installed on this machine, or not loaded yet). */
const NO_OUTBOX = 'Voice mode needs Conversation on this machine to send what you say.';

/** Where a cut-off reply was left, waiting to go in front of the person's next words. */
export interface HeardNote {
  readonly heard: readonly string[];
  readonly notHeard: readonly string[];
  /** The note as the ferret reads it (`noteText`). */
  readonly text: string;
}

/**
 * The note for a cut at (`heard`, `notHeard`), joined with one that was still waiting (a second cut before the person spoke
 * again): what was not heard adds up, and the newer place wins when there is one. The machine does the same on its engine.
 */
export function joinNote(
  before: HeardNote | undefined,
  heard: readonly string[],
  notHeard: readonly string[],
): HeardNote {
  const allHeard = heard.length > 0 || before === undefined ? heard : before.heard;
  const allNotHeard = [...(before?.notHeard ?? []), ...notHeard].slice(0, NOTE_UNHEARD_WORDS + 1);
  const kept = allHeard.slice(-(NOTE_HEARD_WORDS + 1));
  return { heard: kept, notHeard: allNotHeard, text: noteText(kept, allNotHeard) };
}

/** The words of a text cut. */
export const wordsOfCut = (cut: TextCut): { readonly heard: string[]; readonly notHeard: string[] } => ({
  heard: cut.heard.split(/\s+/u).filter(word => word.length > 0),
  notHeard: cut.notHeard.split(/\s+/u).filter(word => word.length > 0),
});

/** One id for this voice loop, so no two loops (or devices) ever share a send id. */
export const newSessionKey = (): string => `phone-${globalThis.crypto.randomUUID()}`;

/** The send id of the nth turn of a loop. At most 128 characters, which the route enforces. */
export const sendIdOf = (sessionKey: string, turn: number): string => `${sessionKey}:${turn}`;

export type PhoneSendResult = { readonly ok: true } | { readonly ok: false; readonly sentence: string };

/** Conversation's `enqueue-send`: put one message in this device's durable outbox under the caller's own id. */
export type EnqueueSend = (ferretId: string, text: string, sendId: string) => Promise<EnqueueSendResult>;

/**
 * The outbox of the machine this view is drawn for, from Conversation's app hook (`undefined` while it is not offered). The
 * value is checked against the hook's own narrowing, so a provider with another shape is no provider. (The daemon is the
 * view's place: the `daemon` prop of a voice surface is only an identity stand-in.)
 */
export function useEnqueueSend(): EnqueueSend | undefined {
  const provided = useAppHook(useViewPlace()?.daemon, CONVERSATION_ENQUEUE_SEND_HOOK, 'conversation');
  if (!CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_ENQUEUE_SEND_HOOK](provided)) return undefined;
  return provided.enqueueSend;
}

/**
 * Hands one turn to the outbox. A refusal comes back as a sentence the panel can say (the machine's own, as a typed send's
 * refusal is); no transcript is in it.
 */
export async function sendSpoken(
  enqueue: EnqueueSend | undefined,
  ferretId: string,
  text: string,
  sendId: string,
  /** Where the person cut the reply off (`noteText`): goes in front of their words, as the machine's own send puts it. */
  note?: string,
): Promise<PhoneSendResult> {
  if (enqueue === undefined) return { ok: false, sentence: NO_OUTBOX };
  try {
    const result = await enqueue(ferretId, `${note === undefined ? '' : `${note} `}${SPOKEN_PREFIX}${text}`, sendId);
    return 'queued' in result ? { ok: true } : { ok: false, sentence: result.refused };
  } catch {
    return { ok: false, sentence: 'This device could not keep that message.' };
  }
}

/**
 * Voice mode is on, on this phone's own engine: asks the MACHINE to tell the ferret, which it does once per chat however many
 * tabs, devices or engines are in voice mode there (the chat's claim is the machine's, not this tab's). Called again every
 * {@link ENTRY_RENEW_MS} to keep the claim live. A failure is not shown: the person can still talk, and the ferret was taught
 * the grammar in its static instruction either way.
 */
export async function enterVoice(
  client: Pick<VoicePluginClient, 'call'>,
  ferretId: string,
  session: string,
): Promise<void> {
  const body: VoiceEntryRequest = { ferretId, session };
  try {
    await client.call(ENTRY_ROUTE, { body });
  } catch {
    // Not shown: see above.
  }
}
