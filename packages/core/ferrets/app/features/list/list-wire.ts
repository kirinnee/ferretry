/**
 * READING THE FERRET LIST: `GET /v1/ferrets` through the half's own client, every element parsed with the contract's own
 * schema (parse, don't validate). The route is `keep: true`, so the device store holds the last list it answered and
 * the page draws it at once on a reopen ({@link peekFerretList}) before {@link readFerretList} asks the daemon "has it
 * changed?": a `304` keeps the held rows, a `200` replaces them. Nothing here keeps an etag or a body of its own.
 */

import type { ReadPress } from '@ferretry/app/ui';
import { heldRead, peekHeld } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { type FerretSummary, FerretSummarySchema } from '../../../contract/index.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';

const LIST_ROUTE = 'GET /v1/ferrets';

/** What one element that does not parse costs: the whole read, in these words. */
export const UNREADABLE_LIST = 'the daemon answered the ferret list with something this page cannot read';

const FerretListSchema = z.array(FerretSummarySchema);

const parse = (body: unknown): readonly FerretSummary[] => {
  const parsed = FerretListSchema.safeParse(body);
  if (!parsed.success) throw new Error(UNREADABLE_LIST);
  return parsed.data;
};

/**
 * One read of the list. `press` marks a Retry's read as the person's own; it is a plain read (no validator), since a
 * failed list holds nothing to match and the passkey prompt can only open on a call the person made.
 *
 * ONE read per client at a time: the side list and the first page's card both ask on opening, and they share the answer. A reader
 * that was TOLD something changed (`fresh`) never joins a read that began before it was told: it waits for that read to end and
 * takes the one that begins after (or joins that one: it began after the change too).
 */
export async function readFerretList(
  client: Pick<LiveFerretsClient, 'call' | 'conditional' | 'heldStore' | 'keeps'>,
  press: ReadPress = {},
  options: { readonly fresh?: boolean } = {},
): Promise<readonly FerretSummary[]> {
  if (client.conditional === undefined || press.quiet === false)
    return parse(await client.call<unknown>(LIST_ROUTE, press));
  const joined = reading.get(client);
  if (joined !== undefined && options.fresh === true) {
    await joined.then(
      () => undefined,
      () => undefined,
    );
    return await readFerretList(client, press);
  }
  if (joined !== undefined) return joined;
  const own = (async () => parse((await heldRead(client, LIST_ROUTE)).body))().finally(() => {
    if (reading.get(client) === own) reading.delete(client);
  });
  reading.set(client, own);
  return own;
}

/** The read of the list each client has out now. */
const reading = new WeakMap<object, Promise<readonly FerretSummary[]>>();

/**
 * The list this device holds, and when the store last saw the daemon say it: no request. A held body that is not a list
 * of ferrets (any page on this origin can write a row) is nothing, never an error.
 */
export async function peekFerretList(
  client: Pick<LiveFerretsClient, 'call' | 'conditional' | 'heldStore' | 'keeps'>,
): Promise<{ readonly ferrets: readonly FerretSummary[]; readonly savedAt: number } | undefined> {
  const held = await peekHeld(client, LIST_ROUTE);
  if (held === undefined) return undefined;
  const parsed = FerretListSchema.safeParse(held.body);
  return parsed.success ? { ferrets: parsed.data, savedAt: held.savedAt } : undefined;
}
