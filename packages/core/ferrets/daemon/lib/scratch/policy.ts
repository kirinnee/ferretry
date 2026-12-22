import { createHash } from 'node:crypto';
import path from 'node:path';

/** A finished ferret's scratch stays where Claude made it this long, so a path quoted in a chat or a brief keeps working. */
export const SCRATCH_ENDED_KEEP_MS = 7 * 24 * 60 * 60_000;
/** Then it is held under a hidden name this long (restorable) before anything is deleted. */
export const SCRATCH_TRASH_KEEP_MS = 24 * 60 * 60_000;

type ScratchKind = 'conversation' | 'session';
export interface ScratchUnit {
  readonly kind: ScratchKind;
  /** The unit's own folder, absolute. */
  readonly path: string;
  /** The project slug of a conversation unit. */
  readonly slug?: string;
  /** The conversation id (a conversation unit) or the 12 digits (a session unit). */
  readonly name: string;
}

const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SLUG = /^-[A-Za-z0-9._-]{0,200}$/u;
const SESSION = /^[0-9]{12}$/u;

/** The longest slug Claude writes without a hash; a longer working folder is not matched (kept, never guessed). */
const MAX_SLUG = 200;

/** Claude's own spelling of a working folder as a project folder: a dash for every character that is not a letter or digit. */
export function slugOf(folder: string): string | undefined {
  const dashed = folder.replaceAll(/[^a-zA-Z0-9]/gu, '-');
  return dashed.length <= MAX_SLUG ? dashed : undefined;
}

/** The conversation unit a folder and conversation id name, or `undefined` when either is not in the shape Claude writes. */
export function conversationUnit(base: string, folder: string, conversation: string): ScratchUnit | undefined {
  const slug = slugOf(folder);
  if (slug === undefined || !SLUG.test(slug) || !CONVERSATION.test(conversation)) return undefined;
  return { kind: 'conversation', path: path.join(base, slug, conversation), slug, name: conversation };
}

/**
 * The unit an absolute path is, EXACTLY: `<base>/<slug>/<uuid>` or `<base>/s/<12 digits>`. A path that is the base, a slug folder,
 * `s`, anything inside a unit, a different shape or a spelling that is not already normal is `undefined`.
 */
export function unitOf(base: string, candidate: string): ScratchUnit | undefined {
  if (path.normalize(candidate) !== candidate || path.normalize(base) !== base || !path.isAbsolute(candidate))
    return undefined;
  const parts = path.relative(base, candidate).split(path.sep);
  if (parts.length !== 2 || parts.some(part => part === '' || part === '.' || part === '..')) return undefined;
  const [parent, name] = parts as [string, string];
  if (parent === 's') return SESSION.test(name) ? { kind: 'session', path: candidate, name } : undefined;
  return SLUG.test(parent) && CONVERSATION.test(name)
    ? { kind: 'conversation', path: candidate, slug: parent, name }
    : undefined;
}

/**
 * The `s/<id>` folder Claude makes for a conversation: the first 16 hex digits of sha256 of the conversation id, mod 10^12,
 * zero-padded (measured on every transcript of a month on the builder box; if Claude ever changes the formula nothing matches
 * and every session folder is kept). A session folder is a CONVERSATION's, so a row that does not name its own conversation by
 * this rule (a copy made by an account move or a fork, say) proves nothing.
 */
export const sessionNameOf = (conversation: string): string =>
  (BigInt(`0x${createHash('sha256').update(conversation).digest('hex').slice(0, 16)}`) % 10n ** 12n)
    .toString()
    .padStart(12, '0');

/** The hidden sibling a unit is held under: recoverable after a restart from the unit's path and its owner alone. */
export const heldPath = (unit: string, ferret: string, conversation: string): string =>
  path.join(
    path.dirname(unit),
    `.fy-remove-${createHash('sha256').update(`${unit}\0${ferret}\0${conversation}`).digest('hex')}`,
  );
