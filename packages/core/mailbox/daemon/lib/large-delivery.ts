import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { AttachmentSource } from '../../contract/host.ts';
import { SessionSendError } from './delivery/mounts/session-send.ts';
import { fileOfToken, type StoredFileName } from '../../contract/turn-handoff.ts';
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
  /** The name each of `ids` goes by in this message (same order); `''` or absent: its stored name. */
  names?: readonly string[],
): Promise<{
  readonly delivered: readonly DeliveredAttachment[];
  /** The large ones by their PLACE in `ids` (a file may stand twice, under two names), so the caller can put every file back in the order given. */
  readonly largeAt: ReadonlyMap<number, DeliveredAttachment>;
  readonly rest: readonly string[];
}> {
  const delivered: DeliveredAttachment[] = [];
  const largeAt = new Map<number, DeliveredAttachment>();
  const rest: string[] = [];
  for (const [at, id] of ids.entries()) {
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
    // A large file lies once, under its first name, and is never copied: when this message calls it by another number, its line says so.
    const called = names?.[at] ?? '';
    const named =
      called !== '' && deliveredFilename(called) !== deliveredFilename(found.filename)
        ? deliveredFilename(called)
        : undefined;
    const file = { path, mime: found.mime, ...(named === undefined ? {} : { named }) };
    delivered.push(file);
    largeAt.set(at, file);
  }
  return { delivered, largeAt, rest };
}

/**
 * Every delivered file where the person named it. `written` holds the copies of `restIds` in the same order; a large file is
 * handed by its own path (`byId`). Large files used to come first, which put them out of the person's order.
 */
export function inTheOrderGiven(
  wanted: readonly string[],
  big: Pick<Awaited<ReturnType<typeof splitLarge>>, 'largeAt' | 'rest'>,
  written: readonly DeliveredAttachment[],
): readonly DeliveredAttachment[] {
  // By place, not by id: the same file may stand twice (under two names), and `written` has one copy for each of them, in order.
  let next = 0;
  return wanted.flatMap((_id, at) => {
    const large = big.largeAt.get(at);
    if (large !== undefined) return [large];
    const file = written[next];
    next += 1;
    return file === undefined ? [] : [file];
  });
}

/** The most files a send adds because its words name them (the ones attached are not counted). */
export const NAMED_FILES_MOST = 20;

/** The most different tokens of one text looked at: a text of thousands of made-up tokens costs memory for this many, no more. */
export const NAMED_TOKENS_MOST = 500;

/**
 * `%attachment:<id>/<name>`: the id is `att_` (it may stand or not) and 8 to 64 hex digits, the name is the grammar's own (starts and
 * ends on a word character, so a full stop that ends a sentence is not the name's). The app writes the first 10 digits.
 */
const NAMED_TOKEN =
  /%attachment:(?:att_)?([0-9a-f]{8,64})\/([A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,126}[A-Za-z0-9_])?)(?![A-Za-z0-9_])/giu;

type Listed = StoredFileName;

/** The distinct `[digits, name]` of every token in the words, in the order named (at most {@link NAMED_TOKENS_MOST}). */
export function namedTokens(words: string): readonly (readonly [string, string])[] {
  const seen = new Set<string>();
  const found: [string, string][] = [];
  for (const match of words.matchAll(NAMED_TOKEN)) {
    const digits = (match[1] as string).toLowerCase();
    const name = match[2] as string;
    const key = `${digits}/${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push([digits, name]);
    if (found.length >= NAMED_TOKENS_MOST) break;
  }
  return found;
}

/**
 * The files only NAMED in the words, handed over like attached ones: one per different file, never one already attached, at most
 * {@link NAMED_FILES_MOST}. The list of THIS ferret's files is read ONCE, and only when the words hold a token; a token is looked up
 * there and nowhere else (never one read of the disk per token). Nothing here ever refuses: a token that fits none or two files, or a
 * file that cannot be handed over, is left as plain text and the send goes on without it.
 */
export async function deliverNamed(input: {
  readonly words: string;
  readonly attached: readonly string[];
  readonly list: () => Promise<readonly Listed[]>;
  readonly deliver: (ids: readonly string[], names?: readonly string[]) => Promise<readonly DeliveredAttachment[]>;
}): Promise<readonly DeliveredAttachment[]> {
  const tokens = namedTokens(input.words);
  if (tokens.length === 0) return [];
  const listed = await input.list().catch(() => [] as readonly Listed[]);
  const taken = new Set(input.attached);
  const named: string[] = [];
  // The name each file goes by is the one the token wrote (cleaned when it is written), so "[Picture 4]" and its file agree.
  const namedNames: string[] = [];
  for (const [digits, name] of tokens) {
    if (named.length >= NAMED_FILES_MOST) break;
    const file = fileOfToken(listed, digits, name);
    if (file === undefined || taken.has(file.id)) continue;
    taken.add(file.id);
    named.push(file.id);
    namedNames.push(name);
  }
  if (named.length === 0) return [];
  const together = await input.deliver(named, namedNames).then(
    files => files,
    () => undefined,
  );
  if (together !== undefined) return together;
  // One file that cannot be handed over (a large one gone from the disk) must not take the others with it.
  const each: DeliveredAttachment[] = [];
  for (const [at, id] of named.entries())
    each.push(...(await input.deliver([id], [namedNames[at] as string]).catch(() => [])));
  return each;
}

/**
 * The files a send hands over: `attached` first (what `deliver` refuses, refuses the send), then the files only named in the words.
 * No words, no extra read.
 */
export async function withNamedFiles(input: {
  readonly attached: readonly string[];
  /** The name each of `attached` goes by in this message (same order); `''` or absent: its stored name. */
  readonly attachedNames?: readonly string[];
  readonly words?: string;
  readonly list: () => Promise<readonly Listed[]>;
  readonly deliver: (ids: readonly string[], names?: readonly string[]) => Promise<readonly DeliveredAttachment[]>;
}): Promise<readonly DeliveredAttachment[]> {
  const delivered = await input.deliver(input.attached, input.attachedNames);
  if (input.words === undefined) return delivered;
  return [...delivered, ...(await deliverNamed({ ...input, words: input.words }))];
}
