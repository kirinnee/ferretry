/**
 * WHAT TO SAY WHEN A VOICE STREAM ENDS WITHOUT A SENTENCE OF ITS OWN. The machine closes with a code (the upgrade was refused,
 * it stopped hearing this device, the link dropped); the person is told in plain words which one it was. The voice mode panel
 * and "Hear it" share it, so one close reads the same wherever it is seen.
 */
import { STREAM_CLOSES } from '../../../contract/index.ts';
import { reconnectFailedSentence } from '../voice-mode/turn-loss.ts';

/** How a stream ended, as its page is told. */
export interface StreamEnd {
  readonly code: number | undefined;
  readonly reason: string;
  readonly sentence?: string | undefined;
}

/** What is said when a connection was refused because there are too many, on the link and not in the voice chats. */
export const TOO_MANY_CONNECTIONS = 'Too many connections just now.';

/**
 * Whether the LINK was full. The same code (4429) comes from the machine when its voice chats are taken, with a reason of its own, and
 * from the relay or the listener when too many connections were opened: only the first is about voice.
 */
export const tooManyConnections = ({ code, reason }: Pick<StreamEnd, 'code' | 'reason'>): boolean =>
  code === STREAM_CLOSES.busy.code && reason !== STREAM_CLOSES.busy.reason;

/** What the thing that ended is called when its end is part of the sentence ("so voice mode ended"). */
export type EndedThing = 'voice mode';

export function refusalSentence(code: number, machine: string, ended?: EndedThing): string {
  const so = ended === undefined ? '' : `, so ${ended} ended`;
  if (code === 4408) return `${machine} stopped hearing this device${so}.`;
  if (code === 4429) return `${machine} is already serving voice chats.`;
  if (code === 4450) return `${machine} could not keep up${so}.`;
  if (code === STREAM_CLOSES.noRoom.code) return `There is not enough free memory for voice on ${machine} right now.`;
  if (code === 4401) return 'This device may no longer use voice on this machine.';
  if (code === 4403) return 'Voice mode also needs permission to talk to ferrets on this machine.';
  return ended === undefined
    ? `Lost ${machine} (closed ${code}).`
    : `Lost ${machine} (closed ${code}). Voice mode ended.`;
}

/** {@link refusalSentence} for a whole close: a full link is told from a machine whose voice chats are taken. */
export const closeSentence = (
  ended: Pick<StreamEnd, 'reason'> & { readonly code: number },
  machine: string,
  thing?: EndedThing,
): string =>
  tooManyConnections(ended)
    ? `${TOO_MANY_CONNECTIONS} Try again in a minute.`
    : refusalSentence(ended.code, machine, thing);

/** The closes that have a sentence of their own (silent device, busy, too slow): said in words once the reopens have run out. */
const NAMED_CLOSES: ReadonlySet<number> = new Set([4408, 4429, 4450]);

/** What a call says once its last reopen has failed: the machine's own words, the named close, or that it is lost. */
export const gaveUpSentence = ({ code, reason, sentence }: StreamEnd, machine: string): string =>
  sentence ??
  (code !== undefined && NAMED_CLOSES.has(code)
    ? closeSentence({ code, reason }, machine, 'voice mode')
    : reconnectFailedSentence(machine));

/** The codes `refusalSentence` has a sentence of its own for. */
const KNOWN_CODES: ReadonlySet<number> = new Set([4408, 4429, 4450, 4401, 4403, 4413]);

/** The stream closed before "Hear it" was spoken: the named closes say so, any other says only that it closed. */
export function closedBeforeSpeaking({ code, reason }: StreamEnd, machine: string): string {
  return code !== undefined && KNOWN_CODES.has(code)
    ? closeSentence({ code, reason }, machine)
    : `The connection to ${machine} closed before it spoke.`;
}
