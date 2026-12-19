/**
 * WHAT TO SAY WHEN A VOICE STREAM ENDS WITHOUT A SENTENCE OF ITS OWN. The machine closes with a code (the upgrade was refused,
 * it stopped hearing this device, the link dropped); the person is told in plain words which one it was. The voice mode panel
 * and "Hear it" share it, so one close reads the same wherever it is seen.
 */

/** What the thing that ended is called when its end is part of the sentence ("so voice mode ended"). */
export type EndedThing = 'voice mode';

export function refusalSentence(code: number, machine: string, ended?: EndedThing): string {
  const so = ended === undefined ? '' : `, so ${ended} ended`;
  if (code === 4408) return `${machine} stopped hearing this device${so}.`;
  if (code === 4429) return `${machine} is already serving voice chats.`;
  if (code === 4450) return `${machine} could not keep up${so}.`;
  if (code === 4401) return 'This device may no longer use voice on this machine.';
  if (code === 4403) return 'Voice mode also needs permission to talk to ferrets on this machine.';
  return ended === undefined
    ? `Lost ${machine} (closed ${code}).`
    : `Lost ${machine} (closed ${code}). Voice mode ended.`;
}

/** The codes `refusalSentence` has a sentence of its own for. */
const KNOWN_CODES: ReadonlySet<number> = new Set([4408, 4429, 4450, 4401, 4403]);

/** The stream closed before "Hear it" was spoken: the named closes say so, any other says only that it closed. */
export function closedBeforeSpeaking(code: number | undefined, machine: string): string {
  return code !== undefined && KNOWN_CODES.has(code)
    ? refusalSentence(code, machine)
    : `The connection to ${machine} closed before it spoke.`;
}
