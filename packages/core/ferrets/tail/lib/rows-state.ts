/**
 * WHAT THE ROWS TAP KEEPS BETWEEN LOOKS, saved in the tail's own checkpoint beside the translator's cursor and never inside it:
 * the translator's cursor says what the HARNESS's events have been taken; this says where the HOST's read of the database is.
 * Ids and times only, never words (the runtime checks the saved envelope against the masks like any cursor).
 *
 * - `scan`: the exact continuation key of each timed table, the last row the forward read took (see `daemon/lib/tail-rows/read.ts`).
 */
import { z } from 'zod';
import type { Scan } from '../../daemon/lib/tail-rows/read.ts';

const key = z
  .array(z.union([z.string().max(400), z.number().finite()]))
  .min(1)
  .max(8);
const schema = z.strictObject({ v: z.literal(1), m: key.optional(), p: key.optional() });

export interface ReaderState {
  readonly scan: Scan;
}

export const EMPTY_READER: ReaderState = { scan: {} };

export const encodeReader = (state: ReaderState): string =>
  JSON.stringify({
    v: 1,
    ...(state.scan.messages === undefined ? {} : { m: state.scan.messages }),
    ...(state.scan.parts === undefined ? {} : { p: state.scan.parts }),
  });

/** The state a string holds, or an empty one for none or one this reader did not write (the read then starts from the first row). */
export function decodeReader(text: string | undefined): ReaderState {
  if (text === undefined) return EMPTY_READER;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) return EMPTY_READER;
    const { m, p } = parsed.data;
    return { scan: { ...(m === undefined ? {} : { messages: m }), ...(p === undefined ? {} : { parts: p }) } };
  } catch {
    return EMPTY_READER;
  }
}
