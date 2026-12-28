import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { z } from 'zod';
import type { ReadPress } from '@ferretry/app/ui';
import { FsSaveAnswerSchema, FsSaveChangedSchema, type FsSaveAnswer } from '../../../contract/file-save.ts';
import { callFailure } from '../../lib/client.ts';
import { grantRefusalSentence } from './refusal-words.ts';
import { type FilesScope, scopeKey } from './scope.ts';
import { isMarkdownPath } from './files-model.ts';
import {
  type FsChanges,
  FsChangesSchema,
  type FsFile,
  FsFileSchema,
  type FsFollow,
  FsFollowSchema,
  type FsListing,
  FsListingSchema,
} from './wire.ts';

// The wire shapes are `wire.ts`'s. These names stay because the views already speak them.
export type { FsChanges, FsFile, FsListing };

/** A read this page could not trust: the daemon answered with a body that is not the shape the route declares. */
export class UnreadableAnswerError extends Error {
  readonly status = 502;
  constructor() {
    super('the daemon answered with a body this page cannot read');
    this.name = 'UnreadableAnswerError';
  }
}

/** Route keys, as the manifest declares them. */
const LIST = 'GET /v1/ferrets/:ferretId/fs';
const FILE = 'GET /v1/ferrets/:ferretId/fs/file';
const CHANGES = 'GET /v1/ferrets/:ferretId/fs/changes';
const DIFF = 'GET /v1/ferrets/:ferretId/fs/diff';
const SAVE = 'PUT /v1/ferrets/:ferretId/fs/file';

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');

/**
 * One file-surface read through the half's own client, by route key. A caller that stopped waiting (`signal`) never
 * sees a late answer: the client call itself cannot be cancelled, so the answer is dropped here.
 */
const read = async (
  scope: FilesScope,
  route: string,
  query: Readonly<Record<string, string>> | undefined,
  signal: AbortSignal | undefined,
  press: ReadPress = {},
): Promise<unknown> => {
  if (signal?.aborted) throw abortReason(signal);
  const answer = await scope.client.call<unknown>(route, {
    params: { ferretId: scope.ferretId },
    ...(query === undefined ? {} : { query }),
    ...press,
  });
  if (signal?.aborted) throw abortReason(signal);
  return answer;
};

/**
 * What a read of a Markdown file adds to its query: `ignored=markdown` says this page can show such a file when Git ignores it
 * (read only, with the note). A daemon that does not know it ignores it and refuses as before; the daemon never shows an ignored
 * file to a reader that did not ask. Not for a revision.
 */
const shownIgnored = (path: string, rev: 'head' | undefined): Record<string, string> =>
  rev === undefined && isMarkdownPath(path) ? { ignored: 'markdown' } : {};

const pathQuery = (path: string, extra?: Record<string, string>): Record<string, string> | undefined => {
  const query: Record<string, string> = { ...extra };
  if (path) query.path = path;
  return Object.keys(query).length === 0 ? undefined : query;
};

/** A JSON answer, PARSED. A listing decides which entries are offered as openable, so a cast would let any body promote a path. */
const readJson = async <Schema extends z.ZodType>(
  schema: Schema,
  scope: FilesScope,
  route: string,
  query: Readonly<Record<string, string>> | undefined,
  signal: AbortSignal | undefined,
  press: ReadPress = {},
): Promise<z.output<Schema>> => {
  const parsed = schema.safeParse(await read(scope, route, query, signal, press));
  if (!parsed.success) throw new UnreadableAnswerError();
  return parsed.data;
};

/**
 * A "has it changed?" question that has not been answered in this long fails (so the asking backs off and asks again): the page
 * stopping its clock does not end a call, and a question stuck behind a sleeping relay must not stop the following for good.
 */
const FOLLOW_DEADLINE_MS = 20_000;

/** A save waits this long for an answer: long enough for a passkey prompt, short enough that a machine asleep behind a relay frees the file. */
const SAVE_DEADLINE_MS = 60_000;
const NO_ANSWER = Symbol('no answer');
const NO_ANSWER_WORDS =
  'The machine did not answer in time. Your text is kept. Press Save to try again: the machine checks the version first, so a repeat cannot overwrite anything.';

/** The call's answer, or `NO_ANSWER` once `ms` pass (the call itself is not cancelled: its late answer is ignored, and a repeat is safe). */
const withDeadline = <T>(call: Promise<T>, ms: number): Promise<T | typeof NO_ANSWER> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(NO_ANSWER), ms);
    call.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

export const fsApi = {
  list: (scope: FilesScope, path: string, signal: AbortSignal | undefined, press?: ReadPress): Promise<FsListing> =>
    readJson(FsListingSchema, scope, LIST, pathQuery(path), signal, press),
  file: (
    scope: FilesScope,
    path: string,
    rev: 'head' | undefined,
    signal: AbortSignal | undefined,
    press?: ReadPress,
  ): Promise<FsFile> =>
    readJson(
      FsFileSchema,
      scope,
      FILE,
      pathQuery(path, { ...(rev ? { rev } : {}), ...shownIgnored(path, rev) }),
      signal,
      press,
    ),
  /**
   * "Has it changed?": the file read again, with the version this page holds. The machine answers without the text while the
   * file still has that version. Always quiet: it is the page's own question and never opens a passkey prompt.
   */
  follow: async (
    scope: FilesScope,
    path: string,
    known: string,
    signal: AbortSignal | undefined,
    deadlineMs: number = FOLLOW_DEADLINE_MS,
  ): Promise<FsFollow> => {
    const answer = await withDeadline(
      readJson(FsFollowSchema, scope, FILE, pathQuery(path, { known, ...shownIgnored(path, undefined) }), signal, {
        quiet: true,
      }),
      deadlineMs,
    );
    if (answer === NO_ANSWER) throw new Error('The machine did not answer the question about this file in time.');
    return answer;
  },
  /** The bounded byte representation, for a rich preview: the SAME route and the same daemon-side gates as `file`. */
  preview: (
    scope: FilesScope,
    path: string,
    signal: AbortSignal | undefined,
    press?: ReadPress,
    rev?: 'head',
  ): Promise<FsFile> =>
    readJson(
      FsFileSchema,
      scope,
      FILE,
      pathQuery(path, { format: 'base64', ...(rev === undefined ? {} : { rev }) }),
      signal,
      press,
    ),
  /**
   * A person's save: the whole new text and the version it was made from. Never quiet (a person pressed it, so a passkey
   * step-up opens), and never retried here: a repeat is the person's press, and the daemon's version check makes it safe.
   */
  save: async (
    scope: FilesScope,
    path: string,
    content: string,
    version: string,
    deadlineMs: number = SAVE_DEADLINE_MS,
  ): Promise<SaveOutcome> => {
    try {
      const answer = await withDeadline(
        scope.client.call<unknown>(SAVE, {
          params: { ferretId: scope.ferretId },
          query: { path },
          body: { content, version },
        }),
        deadlineMs,
      );
      if (answer === NO_ANSWER) return { kind: 'offline', note: NO_ANSWER_WORDS };
      const parsed = FsSaveAnswerSchema.safeParse(answer);
      if (!parsed.success)
        return {
          kind: 'refused',
          note: 'The daemon answered a save in a way this page cannot read. Read the file again before saving.',
        };
      return { kind: 'saved', version: (parsed.data as FsSaveAnswer).version };
    } catch (error) {
      return classifySaveFailure(error);
    }
  },
  changes: (scope: FilesScope, signal: AbortSignal | undefined, press?: ReadPress): Promise<FsChanges> =>
    readJson(FsChangesSchema, scope, CHANGES, undefined, signal, press),
  /** The one text answer: a unified diff. An empty diff arrives as no body at all. */
  diff: async (
    scope: FilesScope,
    path: string,
    signal: AbortSignal | undefined,
    press?: ReadPress,
  ): Promise<string> => {
    const body = await read(scope, DIFF, pathQuery(path), signal, press);
    if (body === undefined) return '';
    if (typeof body !== 'string') throw new UnreadableAnswerError();
    return body;
  },
};

/**
 * What a save came to, as a value: every answer the daemon can give is one of these, so the editor's state machine never
 * reads a status code. Nothing here ever drops text: each failure is a reason the person's text is still on screen.
 */
export type SaveOutcome =
  | { readonly kind: 'saved'; readonly version: string }
  /** `409 changed`: the file is not the version the text was made from. `current` is what is there now, when the daemon could hand it over. */
  | { readonly kind: 'changed'; readonly current: { readonly content: string; readonly version: string } | null }
  | { readonly kind: 'gone' }
  | { readonly kind: 'refused'; readonly note: string }
  /** The request may not have arrived. A repeat is safe: the daemon compares the version, and a save it already made answers 200. */
  | { readonly kind: 'offline'; readonly note: string };

const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  holds_secret: 'This file now holds a private value, so it cannot be saved from here.',
  too_large: 'The text is over the 1 MB limit for saving a file here.',
  not_text: 'This file is not plain text, so it cannot be saved from here.',
  invalid_content: 'The text holds a character that cannot be saved (a NUL, or a lone surrogate).',
  denied: 'This file is on the daemon’s denylist, so it cannot be saved.',
  ignored: 'This file is gitignored, so it cannot be saved from here.',
  not_a_file: 'This is not a regular file, so it cannot be saved.',
  invalid_path: 'This path cannot be saved.',
};

/** Sorts a failed save. Pure: the thrown value in, an outcome out. */
export const classifySaveFailure = (error: unknown): SaveOutcome => {
  const failure = callFailure(error);
  const code = typeof failure?.code === 'string' ? failure.code : '';
  if (failure?.status === 409 && code === 'changed') {
    const body = (error as { body?: unknown }).body;
    const parsed = FsSaveChangedSchema.safeParse(body);
    return { kind: 'changed', current: parsed.success ? (parsed.data.current ?? null) : null };
  }
  if (failure?.status === 404 && code !== 'unknown_route') return { kind: 'gone' };
  // The carrier died before an answer: the request may or may not have reached the daemon.
  if ((error as { carrier?: unknown }).carrier === true || error instanceof TypeError)
    return { kind: 'offline', note: 'Could not reach the daemon. Your text is kept; try Save again.' };
  const grant = grantRefusalSentence(error);
  // A save is a CHANGE: the grant sentence names the use axis, a save needs configure.
  if (grant !== null)
    return { kind: 'refused', note: `${grant.replaceAll('--use', '--configure')} Your text is kept.` };
  const words = REFUSAL_WORDS[code];
  if (words !== undefined) return { kind: 'refused', note: `${words} Your text is kept.` };
  return { kind: 'refused', note: `${describeFsError(error)}. Your text is kept; try Save again.` };
};

export const isAbort = (error: unknown): boolean =>
  error instanceof DOMException ? error.name === 'AbortError' : (error as { name?: string })?.name === 'AbortError';

/** The daemon has no such route (a daemon without Ferrets' file browser): the tab is simply not offered. */
export const isUnknownRoute = (error: unknown): boolean => {
  const failure = callFailure(error);
  return failure?.status === 404 && failure.code === 'unknown_route';
};

/**
 * The daemon cannot serve this surface on the machine it runs on (the root walk is not bound, or the platform lacks
 * it) — a condition no retry changes. Matched on the CODE rather than the status, because 501 and 503 are shapes a
 * proxy or a tunnel can also produce, and prose is not a contract.
 */
const isUnsupported = (error: unknown): boolean => {
  const failure = callFailure(error);
  // `unsupported`: the machine lacks the mechanism. `plugin_unavailable` (503): the daemon's root walk is not bound yet.
  return failure?.code === 'unsupported' || (failure?.status === 503 && failure.code === 'plugin_unavailable');
};

/**
 * The sentence a failed file read shows.
 *
 * A GRANT REFUSAL IS WORDED AS ONE: the operator switched `filesystem` off, a passkey confirmation is needed, or the
 * daemon cannot read its own decision. A pane that showed only "HTTP 403" would send a person to look at the network
 * for a limit somebody chose on purpose.
 */
export const describeFsError = (error: unknown): string => {
  const grant = grantRefusalSentence(error);
  if (grant !== null) return grant;
  return error instanceof TypeError
    ? 'could not reach the daemon'
    : error instanceof Error
      ? error.message
      : String(error);
};

/**
 * `absent` is a daemon with no such route; `unsupported` is a daemon that HAS the route and cannot serve it on its
 * machine. They earn different surfaces: the first hides the tab, the second states a reason once and offers nothing
 * to retry.
 */
export type FsProbeState = 'probing' | 'ready' | 'absent' | 'error' | 'unsupported';
export interface FsProbeSnapshot {
  state: FsProbeState;
  changes: FsChanges | null;
  error: string | null;
  refreshing: boolean;
}
interface ProbeRecord {
  snapshot: FsProbeSnapshot;
  listeners: Set<() => void>;
  seq: number;
  inflight: boolean;
}
const initial: FsProbeSnapshot = { state: 'probing', changes: null, error: null, refreshing: false };
const probes = new Map<string, ProbeRecord>();
const recordFor = (scope: FilesScope): ProbeRecord => {
  const key = scopeKey(scope);
  let record = probes.get(key);
  if (!record) {
    record = { snapshot: initial, listeners: new Set(), seq: 0, inflight: false };
    probes.set(key, record);
  }
  return record;
};
const publish = (record: ProbeRecord, next: Partial<FsProbeSnapshot>) => {
  record.snapshot = { ...record.snapshot, ...next };
  for (const listener of record.listeners) listener();
};
export const loadFsChanges = async (scope: FilesScope, force = false): Promise<void> => {
  const record = recordFor(scope);
  if (record.inflight && !force) return;
  // `unsupported` settles with `absent`: both are facts about the daemon rather than a moment, so re-asking only spends
  // a request to be told the same thing.
  if (!force && ['ready', 'absent', 'unsupported'].includes(record.snapshot.state)) return;
  const seq = ++record.seq;
  record.inflight = true;
  publish(record, record.snapshot.changes ? { refreshing: true, error: null } : { state: 'probing', error: null });
  try {
    const changes = await fsApi.changes(scope, undefined);
    if (record.seq === seq) publish(record, { state: 'ready', changes, error: null, refreshing: false });
  } catch (error) {
    if (record.seq !== seq) return;
    // The daemon's own words are KEPT for `unsupported`: they are the only place the reason is stated, and the pane
    // shows them under a disclosure rather than dropping them.
    publish(
      record,
      isUnknownRoute(error)
        ? { state: 'absent', changes: null, error: null, refreshing: false }
        : isUnsupported(error)
          ? { state: 'unsupported', changes: null, error: describeFsError(error), refreshing: false }
          : { state: 'error', error: describeFsError(error), refreshing: false },
    );
  } finally {
    if (record.seq === seq) record.inflight = false;
  }
};
export const readFsProbe = (scope: FilesScope): FsProbeSnapshot => recordFor(scope).snapshot;
export const resetFsProbes = (): void => {
  probes.clear();
};
/**
 * `unsupported` KEEPS the tab. A daemon that refuses the whole surface is a thing a reader has to be told once;
 * silently dropping the tab leaves them hunting for a feature they were promised.
 */
export const fsTabAvailable = (state: FsProbeState): boolean =>
  state === 'ready' || state === 'error' || state === 'unsupported';
export interface FsProbe extends FsProbeSnapshot {
  refresh: () => void;
}
export const useFsProbe = (scope: FilesScope): FsProbe => {
  const subscribe = useCallback(
    (listener: () => void) => {
      const record = recordFor(scope);
      record.listeners.add(listener);
      return () => record.listeners.delete(listener);
    },
    [scope],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    () => recordFor(scope).snapshot,
    () => recordFor(scope).snapshot,
  );
  useEffect(() => {
    if (recordFor(scope).snapshot.state === 'probing' && !recordFor(scope).inflight) void loadFsChanges(scope);
  }, [scope]);
  return { ...snapshot, refresh: () => void loadFsChanges(scope, true) };
};
