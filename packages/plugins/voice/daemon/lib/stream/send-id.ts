/**
 * The id a message of a voice stream is sent under: stable, so a retry, a race or a double tap is ONE message. `heard` is the note of what was
 * heard of a cut reply, `stop` the machine's own stop. Dashes, never a colon: a long message to a busy ferret goes by a file named after its
 * send id (a-z, 0-9, `_`, `-`), and an id that can name no file is held in the queue until the ferret is free.
 */
export const sendIdOf = (streamId: string, turn: number, kind?: 'heard' | 'stop'): string =>
  kind === undefined ? `${streamId}-${turn}` : `${streamId}-${kind}-${turn}`;
