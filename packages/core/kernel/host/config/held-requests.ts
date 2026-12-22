/**
 * THE HELD-EDIT REQUESTS: an edit that loosens what the machine allows is held for the owner, and until now nothing told
 * the owner. This raises ONE Request per held edit (`asks.raiseRequest`, place `request`) and ends it when the edit is
 * gone (confirmed, discarded or changed).
 *
 * - THE ASK APPROVES NOTHING. Nothing here calls `confirm` or `discard`: the Request is the owner's prompt, and Allow /
 *   Refuse are acts of a person on `POST /v1/config/confirm` and `POST /v1/config/discard` (Gate and the passkey judge
 *   them, as in Settings › Files). Answering the agenda item itself changes nothing.
 * - WHO made the edit comes from the session credential, never from anything a ferret wrote: the agent door tells
 *   {@link HeldRequests.writing} which ferret is writing which path, and the outcome's etag binds the two. An edit
 *   nobody claimed (a plugin's own write, a hand edit, one made before a restart) says its author is not known.
 * - WHAT changed is the daemon's own sentences, one line each and bounded; a sentence that looks like it carries a
 *   credential is replaced by a line that names no value. Never file text, never a value a ferret chose.
 * - ONE Request per edit: its problem key is a digest of `<path>@<etag>`, and it is the Request's raise key too, so the
 *   edit is found again after a restart (the boot sweep) and a second raise of it makes nothing new.
 * - The Asks port is the structural subset this needs ({@link HeldRequestAsks}); the kernel is a leaf and imports no
 *   plugin. A test in Asks parses what is built here with Asks' own schema, so the two cannot drift.
 */
import { createHash } from 'node:crypto';
import { rawTextHoldsSecret } from '@ferretry/std/credential-words';
import { definePort } from '../../contract/define.ts';
import type { HeldConfig as HeldConfigEdit, Log } from '../../contract/ports.ts';
import type { ConfigFileMove } from './state-change.ts';

/** What one Request line says of an option of the choice. */
interface HeldOption {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

/** The part of Asks' `RequestRaiseInput` this builds (Asks' own schema is the judge). */
export interface HeldRequestInput {
  readonly title: string;
  readonly premise: string;
  readonly context: string;
  readonly urgency: number;
  readonly round: {
    readonly action: {
      readonly type: 'choice';
      readonly options: HeldOption[];
      readonly recommended: string;
      readonly why: string;
    };
    readonly after: string;
  };
  readonly request: {
    readonly place: 'request';
    readonly cause: 'other';
    readonly kind: 'loosened-limit';
    readonly default: 'wait-for-reset';
    readonly problemKey: string;
    readonly yes: string[];
    readonly unlocks: string;
  };
  /** The key this Request is raised under, so a restart finds it again (per raiser: `kernel`). */
  readonly raiseKey: string;
}

/** The part of Asks' v2 API the raiser uses; Asks' own view is assignable to it. */
export interface HeldRequestAsks {
  raiseRequest?(input: HeldRequestInput, meta: { readonly requestId: string }): Promise<{ readonly id: string }>;
  endRequest?(
    ref: string,
    reason: 'resolved' | 'cleared',
    meta: { readonly requestId: string },
  ): Promise<{ readonly ended: boolean }>;
  find(query: {
    readonly key?: string;
    readonly keyPrefix?: string;
    readonly state: ('open' | 'answered' | 'dismissed' | 'archived')[];
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<{ readonly rows: readonly { readonly id: string }[]; readonly next: string | null }>;
  show(ref: string): Promise<{ readonly raiseKey?: string } | undefined>;
}

/** Asks as the kernel binds it (the same name Asks provides under; the kernel is the needer `kernel`). */
export const HeldRequestAsksPort = definePort<HeldRequestAsks>('asks.v2');

/** Every held-edit Request's key starts with this. */
export const HELD_KEY_PREFIX = 'config-held:';

/** The key of ONE held edit: a digest of its path and full etag, so a changed edit is another Request. */
export const heldKeyOf = (edit: Pick<HeldConfigEdit, 'path' | 'etag'>): string =>
  `${HELD_KEY_PREFIX}${createHash('sha256').update(`${edit.path}@${edit.etag}`).digest('hex').slice(0, 24)}`;

const MAX_SENTENCES = 12;
const MAX_SENTENCE = 240;
const MAX_PAGES = 25;
/** How long after a failed raise, end or sweep the next try is made (Asks may still be opening at boot). */
export const RETRY_MS = 30_000;
/** The authors kept at once (a path and an etag each); the oldest goes first. */
const MAX_AUTHORS = 200;

/** What a sentence that might carry a credential is replaced by: the fact that something did, never the value. */
export const HIDDEN_SENTENCE = 'a change that involves a credential (its value is not shown)';

/** One daemon sentence as one safe line: control characters gone, bounded, and no credential-looking text. */
export function heldSentence(sentence: string): string {
  const line = sentence.replaceAll(/[\p{C}\s]+/gu, ' ').trim();
  if (line === '') return 'a change this machine did not describe';
  if (rawTextHoldsSecret(line)) return HIDDEN_SENTENCE;
  return line.length > MAX_SENTENCE ? `${line.slice(0, MAX_SENTENCE - 1)}…` : line;
}

/** The lines of the bulleted list: at most {@link MAX_SENTENCES}, the rest counted. */
export function heldChanges(sentences: readonly string[]): readonly string[] {
  const shown = sentences.slice(0, MAX_SENTENCES).map(sentence => `- ${heldSentence(sentence)}`);
  const left = sentences.length - shown.length;
  return left > 0 ? [...shown, `- and ${String(left)} more`] : shown;
}

/** Who made the edit: the ferret its credential named, and whether the owner saved over it afterwards. */
export interface HeldAuthor {
  readonly ferret?: string;
  /** The owner saved the file after the ferret's edit was waiting, so the waiting version holds their own save too. */
  readonly withOwnSave?: true;
}

/** Who made the edit, in the Request's words. */
export function heldAuthorLine(author: HeldAuthor): string {
  if (author.ferret === undefined)
    return "Who made it is not known: it was made outside Ferretry's agent door, or before this daemon last started.";
  return author.withOwnSave === true
    ? `Made by the ferret :${author.ferret}, and your own save (the ferret's credential named it).`
    : `Made by the ferret :${author.ferret} (named by its session credential).`;
}

/** The Request for one held edit, in the daemon's words only. */
export function heldRequestOf(edit: HeldConfigEdit, author: HeldAuthor = {}): HeldRequestInput {
  const key = heldKeyOf(edit);
  const changes = heldChanges(edit.sentences);
  const what = edit.removal ? `the removal of ${edit.path}` : `a change to ${edit.path}`;
  return {
    title: `Held change to ${edit.path}`,
    premise: `${what[0]?.toUpperCase() ?? ''}${what.slice(1)} loosens what this machine allows, so it is held. The earlier version stays in effect until you decide.`,
    context: [
      'What it changes:',
      ...changes,
      '',
      heldAuthorLine(author),
      '',
      'Allow and Refuse act only from the Requests screen and from Settings › Files, which show the change as it is now. Answering this item anywhere else changes nothing.',
    ].join('\n'),
    urgency: 2,
    round: {
      action: {
        type: 'choice',
        options: [
          { id: 'allow', label: 'Allow', detail: 'Put the change into effect.' },
          { id: 'refuse', label: 'Refuse', detail: 'Drop the change; the earlier version stays.' },
        ],
        recommended: 'refuse',
        why: `It loosens what this machine allows (${edit.sentences.slice(0, 3).map(heldSentence).join('; ')}). Allow it only if you meant it.`.slice(
          0,
          2_000,
        ),
      },
      after:
        'Allow puts the change into effect; Refuse drops it. Only the Requests screen or Settings › Files does either: this answer changes nothing.',
    },
    request: {
      place: 'request',
      cause: 'other',
      kind: 'loosened-limit',
      // A Request that never expires has one default: it stays until its cause ends. Never a yes.
      default: 'wait-for-reset',
      problemKey: key,
      yes: ['allow'],
      unlocks: `Puts the change to ${edit.path} into effect.`.slice(0, 240),
    },
    raiseKey: key,
  };
}

/** What the rest of the daemon holds of this raiser. */
export interface HeldRequests {
  /**
   * The agent door is writing `path` as `ferret` (from its session credential). Answers the settle to call when the write
   * returns, with the etag when it was held: the Request for a new edit of `path` waits for it, so it names its author.
   */
  writing(ferret: string, path: string): (heldEtag?: string) => void;
  /** Whether the owner can be told: Asks is bound and takes Requests. */
  live(): boolean;
  /** The Request and the ferret of one held edit, for the status view. */
  about(edit: Pick<HeldConfigEdit, 'path' | 'etag'>): {
    readonly ask?: string;
    readonly madeBy?: string;
    readonly withOwnSave?: true;
  };
  /** Starts listening and reconciles once (the edits already held at boot). Answers the stop. */
  start(): () => void;
}

export interface HeldRequestsOptions {
  /** The held edits now (the writer's). Absent: none. */
  held(): readonly HeldConfigEdit[];
  /** Told each file whose state moved. */
  onStateChange(listener: (plugin: string, move: ConfigFileMove) => void): () => void;
  /** Asks as bound now; absent while it is not serving. */
  asks(): HeldRequestAsks | undefined;
  /** Calls `fn` once after `ms`; answers the cancel. Absent: a failed try waits for the next move or boot. */
  after?(ms: number, fn: () => void): () => void;
  readonly log: Log;
}

interface Tracked {
  readonly id: string;
  readonly path: string;
  /** The daemon's sentences the Request was raised for: a new etag that adds none of its own is the same change. */
  readonly sentences: readonly string[];
  readonly author: HeldAuthor;
}

/** Builds the raiser. Nothing runs until {@link HeldRequests.start}. */
export function heldRequests(options: HeldRequestsOptions): HeldRequests {
  const tracked = new Map<string, Tracked>();
  const authors = new Map<string, string>();
  const writes = new Map<string, Set<Promise<void>>>();
  let swept = false;
  let tail: Promise<void> = Promise.resolve();
  let said = false;
  /** Set by any try that failed since the last reconcile began: another is made after {@link RETRY_MS}. */
  let trouble = false;
  let cancelRetry: (() => void) | undefined;

  const authorKey = (edit: Pick<HeldConfigEdit, 'path' | 'etag'>): string => `${edit.path}@${edit.etag}`;
  const entryOf = (id: string, edit: Pick<HeldConfigEdit, 'path' | 'sentences'>, author: HeldAuthor): Tracked => ({
    id,
    path: edit.path,
    sentences: edit.sentences,
    author,
  });
  /** The ferret the agent door recorded for this very edit. */
  const authorOf = (edit: Pick<HeldConfigEdit, 'path' | 'etag'>): HeldAuthor => {
    const ferret = authors.get(authorKey(edit));
    return ferret === undefined ? {} : { ferret };
  };
  /**
   * Who made a waiting edit that replaced an earlier one of the same file: the ferret the door recorded for it, else the earlier
   * edit's ferret and the owner's own save over it (no door outcome fires for a save made by a person).
   */
  const carried = (edit: HeldConfigEdit, before: HeldAuthor | undefined): HeldAuthor => {
    const own = authorOf(edit);
    if (own.ferret !== undefined || before?.ferret === undefined) return own;
    return { ferret: before.ferret, withOwnSave: true };
  };

  const usable = (): (HeldRequestAsks & Required<Pick<HeldRequestAsks, 'raiseRequest' | 'endRequest'>>) | undefined => {
    const asks = options.asks();
    if (asks?.raiseRequest === undefined || asks.endRequest === undefined) return undefined;
    return asks as HeldRequestAsks & Required<Pick<HeldRequestAsks, 'raiseRequest' | 'endRequest'>>;
  };

  const end = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    key: string,
    entry: Tracked,
    reason: 'resolved' | 'cleared',
  ): Promise<void> => {
    try {
      await asks.endRequest(entry.id, reason, { requestId: `kernel.held.end:${entry.id}:${reason}` });
      tracked.delete(key);
    } catch {
      // Kept: the retry, the next move, or the next boot ends it. Only the path is named.
      trouble = true;
      options.log.warn('a held-change request could not be ended', { path: entry.path });
    }
  };

  /** The Requests an earlier run of the daemon left open: kept when their edit is still held, ended when it is gone. */
  const sweep = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    wanted: ReadonlyMap<string, HeldConfigEdit>,
  ): Promise<void> => {
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await asks.find({
        keyPrefix: HELD_KEY_PREFIX,
        state: ['open', 'answered'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const key = (await asks.show(row.id))?.raiseKey;
        if (key === undefined) continue;
        const edit = wanted.get(key);
        if (edit !== undefined) tracked.set(key, entryOf(row.id, edit, authorOf(edit)));
        else await end(asks, key, entryOf(row.id, { path: '', sentences: [] }, {}), 'cleared');
      }
      if (page.next === null) return;
      cursor = page.next;
    }
  };

  const raise = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    key: string,
    edit: HeldConfigEdit,
    before: HeldAuthor | undefined,
  ): Promise<void> => {
    // The agent door may still be writing this path: its outcome says which ferret made this edit.
    await Promise.all([...(writes.get(edit.path) ?? [])]);
    try {
      // A Request already made for this edit (open or closed) is not made again; the key names it for life.
      const found = await asks.find({
        key,
        state: ['open', 'answered', 'dismissed', 'archived'],
        limit: 1,
      });
      const made = found.rows[0]?.id;
      const author = carried(edit, before);
      const id =
        made ??
        (
          await asks.raiseRequest(heldRequestOf(edit, author), {
            requestId: `kernel.held.raise:${key}`,
          })
        ).id;
      tracked.set(key, entryOf(id, edit, author));
    } catch {
      // Raised again by the retry, the next move or boot. Only the path is named, never a sentence.
      trouble = true;
      options.log.warn('a held change could not be raised as a request', { path: edit.path });
    }
  };

  const reconcile = async (): Promise<void> => {
    const asks = usable();
    if (asks === undefined) {
      if (!said) options.log.info('held changes are not raised as requests: the agenda is not available');
      said = true;
      return;
    }
    said = false;
    trouble = false;
    const wanted = new Map(options.held().map(edit => [heldKeyOf(edit), edit] as const));
    if (!swept) {
      try {
        await sweep(asks, wanted);
        swept = true;
      } catch {
        trouble = true;
        options.log.warn('earlier held-change requests could not be listed');
      }
    }
    // An edit of a file that already has a Request, at another etag, has REPLACED the one the Request was raised for.
    const replaced = new Map<string, Tracked>();
    for (const [key, entry] of [...tracked]) {
      if (wanted.has(key)) continue;
      const next = [...wanted].find(([nextKey, edit]) => edit.path === entry.path && !tracked.has(nextKey));
      if (next === undefined) {
        // Confirmed, discarded, or saved so it no longer loosens: its cause ended. Settled, never refused.
        await end(asks, key, entry, 'resolved');
      } else if (next[1].sentences.every(sentence => entry.sentences.includes(sentence))) {
        // The same change, or part of it (a save beside it, or over part of it), at a new etag: ONE Request, now naming the
        // current edit. Nothing is raised or pushed again.
        tracked.delete(key);
        tracked.set(next[0], entryOf(entry.id, next[1], carried(next[1], entry.author)));
      } else {
        replaced.set(next[0], entry);
        await end(asks, key, entry, 'cleared');
      }
    }
    for (const [key, edit] of wanted) if (!tracked.has(key)) await raise(asks, key, edit, replaced.get(key)?.author);
    // An author is kept only while its edit is held.
    const keep = new Set([...wanted.values()].map(authorKey));
    for (const key of [...authors.keys()]) if (!keep.has(key)) authors.delete(key);
  };

  const schedule = (): void => {
    cancelRetry?.();
    cancelRetry = undefined;
    tail = tail
      .then(reconcile)
      .catch(() => {
        trouble = true;
        options.log.warn('held-change requests could not be reconciled');
      })
      .then(() => {
        if (trouble) cancelRetry = options.after?.(RETRY_MS, schedule);
      });
  };

  return {
    writing: (ferret, path) => {
      const { promise: open, resolve: settle } = Promise.withResolvers<void>();
      const set = writes.get(path) ?? new Set<Promise<void>>();
      set.add(open);
      writes.set(path, set);
      return heldEtag => {
        if (heldEtag !== undefined) {
          authors.set(`${path}@${heldEtag}`, ferret);
          for (const key of authors.keys()) {
            if (authors.size <= MAX_AUTHORS) break;
            authors.delete(key);
          }
        }
        set.delete(open);
        if (set.size === 0) writes.delete(path);
        settle();
      };
    },
    live: () => usable() !== undefined,
    about: edit => {
      const entry = tracked.get(heldKeyOf(edit));
      const madeBy = entry?.author.ferret ?? authors.get(authorKey(edit));
      return {
        ...(entry === undefined ? {} : { ask: entry.id }),
        ...(madeBy === undefined ? {} : { madeBy }),
        ...(entry?.author.withOwnSave === true ? { withOwnSave: true as const } : {}),
      };
    },
    start: () => {
      const stop = options.onStateChange((_plugin, move) => {
        // Any move of a file that is held, or that holds a Request, can change what is wanted.
        if (move.change.state === 'held' || [...tracked.values()].some(entry => entry.path === move.path)) schedule();
      });
      schedule();
      return () => {
        stop();
        cancelRetry?.();
        cancelRetry = undefined;
      };
    },
  };
}
