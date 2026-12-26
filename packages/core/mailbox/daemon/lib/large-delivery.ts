import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { AttachmentSource } from '../../contract/host.ts';
import { SessionSendError } from './delivery/mounts/session-send.ts';
import { type DeliveredAttachment, deliveredFilename } from './attachments-delivery.ts';

/**
 * FILES ABOVE 32 MiB ARE NOT COPIED. A stored file that says it is large already lies once, in the ferret's own
 * `attachments/large/<id>/<name>`: the agent is handed that path as it is, proved through the folder's no-link scope, and
 * nothing is read or written. The rest of the ids go the ordinary way (a copy of the stored original under the file's own name).
 */
export async function splitLarge(
  source: AttachmentSource,
  ferrets: Pick<FerretsApi, 'turns'>,
  ferret: string,
  ids: readonly string[],
): Promise<{
  readonly delivered: readonly DeliveredAttachment[];
  /** The large ones by id, so the caller can put every file back in the order the person gave. */
  readonly byId: ReadonlyMap<string, DeliveredAttachment>;
  readonly rest: readonly string[];
}> {
  const delivered: DeliveredAttachment[] = [];
  const byId = new Map<string, DeliveredAttachment>();
  const rest: string[] = [];
  for (const id of ids) {
    const found = await source.lookup(ferret, id).catch(() => undefined);
    if (found?.large !== true) {
      rest.push(id);
      continue;
    }
    const turns = await ferrets.turns?.(ferret as FerretId);
    const path = await turns?.attachmentFile?.(id, deliveredFilename(found.filename));
    if (path === undefined)
      throw new SessionSendError(
        'invalid',
        'an attached file could not be handed to the agent: it is not on this computer any more',
      );
    const file = { path, mime: found.mime };
    delivered.push(file);
    byId.set(id, file);
  }
  return { delivered, byId, rest };
}

/**
 * Every delivered file where the person named it. `written` holds the copies of `restIds` in the same order; a large file is
 * handed by its own path (`byId`). Large files used to come first, which put them out of the person's order.
 */
export function inTheOrderGiven(
  wanted: readonly string[],
  byId: ReadonlyMap<string, DeliveredAttachment>,
  restIds: readonly string[],
  written: readonly DeliveredAttachment[],
): readonly DeliveredAttachment[] {
  const copies = new Map(restIds.map((id, at) => [id, written[at]] as const));
  return wanted.flatMap(id => {
    const file = byId.get(id) ?? copies.get(id);
    return file === undefined ? [] : [file];
  });
}

/** The most files a send adds because its words name them (the ones attached are not counted). */
export const NAMED_FILES_MOST = 20;

const NAMED_TOKEN = /%attachment:(att_[a-f0-9]{64})\/[^\s]+/gu;

/** The ids of the different files the words name by an `%attachment:` token, in the order named, without the `already` ones. */
export function namedFileIds(words: string, already: readonly string[]): readonly string[] {
  const seen = new Set(already);
  const found: string[] = [];
  for (const match of words.matchAll(NAMED_TOKEN)) {
    const id = match[1] as string;
    if (seen.has(id)) continue;
    seen.add(id);
    found.push(id);
  }
  return found;
}

/**
 * The files only NAMED in the words, handed over like attached ones: one per different file, never one already attached, at most
 * {@link NAMED_FILES_MOST}, only files `lookup` finds (this ferret's own, really there). Nothing here ever refuses: a token that
 * finds nothing, or a file that cannot be handed over, is left as plain text and the send goes on without it.
 */
export async function deliverNamed(input: {
  readonly words: string;
  readonly attached: readonly string[];
  readonly lookup: (id: string) => Promise<unknown>;
  readonly deliver: (ids: readonly string[]) => Promise<readonly DeliveredAttachment[]>;
}): Promise<readonly DeliveredAttachment[]> {
  const named: string[] = [];
  for (const id of namedFileIds(input.words, input.attached)) {
    if (named.length >= NAMED_FILES_MOST) break;
    if ((await input.lookup(id).catch(() => undefined)) !== undefined) named.push(id);
  }
  if (named.length === 0) return [];
  return await input.deliver(named).catch(() => []);
}
