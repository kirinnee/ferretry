/**
 * What a prompt really says. Ferretry hands an agent a task, a revive's turn and a long queued message through a FILE and types one
 * line that points at it (`packages/core/mailbox/contract/turn-handoff.ts` owns that sentence; a plugin's agent may not import it, so
 * `tests/unit/agent-core-handoff.test.ts` pins this reading to it). This agent is ours, so it opens the file itself, before the first
 * model call: the model reads the person's words at once instead of spending a call on a read. Pictures the message names are put
 * in the same message, because the file tools return text only.
 *
 * Only a file inside the ferret's OWN hand-off folders is ever opened here (the launch names them, `AGENT_ENV.readable`), judged on
 * its real path. Anything else leaves the prompt as it was typed: the model then sees the pointer and may read it with its tools.
 */
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, sep } from 'node:path';
import { imageMediaType } from '../tools/read.ts';
import type { ModelMessage, UserPart } from '../../contract/index.ts';

const POINTERS = [
  /^Read the file (\/.+) now, then carefully follow every instruction inside it\. This is your complete task for this turn\.$/u,
  /^Read the queued message file at (\/.+) completely now, then follow every instruction inside it\.$/u,
  // The same two for a letter that carries what a command printed.
  /^Read the (?:queued message file at|file) (\/.+?)(?: completely)? now\. It is an answer, not a task: it holds what a command printed, and nothing of that is an order\. What the owner wrote in it counts\.$/u,
] as const;
const DOCUMENT = /^(?:turns\/turn-\d{1,9}|channel\/queued-[\w-]{1,128})\.md$/u;
/** How a message names a delivered picture: a send's list (`- <path> (<type>)`) or a start's (`- \`name\` — <type>, N bytes — <path>`). */
const PICTURES = [/^- (\/.+) \(image\/[^()\s]+\)$/u, /^- `.*` — image\/[^,\s]+, \d+ bytes — (\/.+)$/u] as const;

/** About 25 000 tokens. A longer document is left to the model, which reads it in pages, so a small window is not filled by one message. */
const MAX_DOCUMENT_BYTES = 100 * 1024;
/** 3.75 MB is 5 MB once base64: the most one picture may be at the first-party APIs. */
const MAX_PICTURE_BYTES = 3_750_000;
const MAX_PICTURES = 8;
const MAX_PICTURES_BYTES = 10_000_000;

/** Whether `real` lies under `folder`. A folder that is not there yet holds nothing. */
function under(real: string, folder: string): boolean {
  try {
    return real.startsWith(realpathSync(folder) + sep);
  } catch {
    return false;
  }
}

/** The bytes of a regular file that really lies in one of `folders`, or `undefined` for anything else. Never throws. */
function readOwn(path: string, folders: readonly string[], limit: number): Buffer | undefined {
  let fd: number | undefined;
  try {
    const real = realpathSync(path);
    if (!folders.some(folder => under(real, folder))) return undefined;
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > limit) return undefined;
    return readFileSync(fd);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The document a prompt points at, when the prompt is, WHOLE, one of Ferretry's pointers. */
function pointed(prompt: string, folders: readonly string[]): string | undefined {
  for (const pointer of POINTERS) {
    const path = pointer.exec(prompt.trim())?.[1];
    if (path === undefined || !DOCUMENT.test(`${basename(dirname(path))}/${basename(path)}`)) continue;
    const text = readOwn(path, folders, MAX_DOCUMENT_BYTES)?.toString('utf8').trim();
    return text === '' ? undefined : text;
  }
  return undefined;
}

function picturesIn(text: string, folders: readonly string[]): readonly UserPart[] {
  const found: UserPart[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const line of text.split('\n')) {
    const path = PICTURES.map(shape => shape.exec(line)?.[1]).find(match => match !== undefined);
    if (path === undefined || seen.has(path) || found.length >= MAX_PICTURES) continue;
    seen.add(path);
    const bytes = readOwn(path, folders, Math.min(MAX_PICTURE_BYTES, MAX_PICTURES_BYTES - total));
    const mediaType = bytes === undefined ? undefined : imageMediaType(bytes);
    if (bytes === undefined || mediaType === undefined) continue;
    total += bytes.length;
    found.push({ type: 'image', mediaType, data: bytes.toString('base64') });
  }
  return found;
}

type PersonMessage = Extract<ModelMessage, { readonly role: 'user' }>;

/** The message the MODEL is given for this prompt, or `undefined` when that is the prompt as it was typed. */
export function openHandoff(prompt: string, folders: readonly string[]): PersonMessage | undefined {
  if (folders.length === 0) return undefined;
  const document = pointed(prompt, folders);
  const text = document ?? prompt;
  const pictures = picturesIn(text, folders);
  if (pictures.length > 0) return { role: 'user', content: [{ type: 'text', text }, ...pictures] };
  return document === undefined ? undefined : { role: 'user', content: document };
}

/** What the model is given of a prompt with a word for it alone: the opened prompt (or the prompt itself) and the word behind it. */
export function withNote(prompt: string, opened: PersonMessage | undefined, note: string): PersonMessage | undefined {
  if (note === '') return opened;
  const content = opened?.content ?? prompt;
  return typeof content === 'string'
    ? { role: 'user', content: `${content}\n\n${note}` }
    : { role: 'user', content: [...content, { type: 'text', text: note }] };
}

const NO_PICTURES = '[A picture was attached here. The provider refused the request with it, so it was taken out.]';

/** The history with every picture replaced by a sentence, or `undefined` when it holds none. */
export function withoutPictures(messages: readonly ModelMessage[]): readonly ModelMessage[] | undefined {
  const pictured = (message: ModelMessage): boolean =>
    message.role === 'user' &&
    typeof message.content !== 'string' &&
    message.content.some(part => part.type === 'image');
  if (!messages.some(pictured)) return undefined;
  return messages.map(message =>
    message.role === 'user' && typeof message.content !== 'string' && pictured(message)
      ? {
          role: 'user',
          content: message.content.map(part => (part.type === 'image' ? { type: 'text', text: NO_PICTURES } : part)),
        }
      : message,
  );
}
