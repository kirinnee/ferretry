/**
 * ONE READ OF ONE LIST into the index, under limits: a page of time, a whole read of time, a count of pages and of rows.
 * Pages go in as they arrive and become visible together at the end; a read that fails leaves the older copy and says
 * the list failed. What a list throws is outside text too, so the sentence kept is this machine's own.
 */
import type { Cancel } from '@ferretry/kernel/contract';
import {
  REGISTRY_FIND_KEY_MAX_LENGTH,
  REGISTRY_FIND_NAME_MAX_LENGTH,
  REGISTRY_FIND_SUMMARY_MAX_LENGTH,
  REGISTRY_FIND_VERSION_MAX_LENGTH,
  type RegistryFindSource,
  type RegistryFindSourcePage,
} from '../../../contract/find.ts';
import { REGISTRY_PUBLISHED_KINDS } from '../../../contract/wire.ts';
import type { FindIndex, FindIndexRow, FindListHead } from './port.ts';
import { cleanLine } from './text.ts';

/** A list with its id: the key its plugin took on the sources hook, or a registry's own id. */
export interface FindListSource extends RegistryFindSource {
  readonly id: string;
  /** Internal identity: hook providers cannot replace a registry with the same public id. */
  readonly source?: string;
  /** Who signed this list's items, for a registry. */
  readonly publisher?: string;
}

export interface FindReadLimits {
  readonly rows: number;
  readonly pages: number;
  readonly pageMs: number;
  readonly readMs: number;
  /** Rows handed to the index at once. */
  readonly batch: number;
}

export const FIND_READ_LIMITS: FindReadLimits = {
  rows: 200_000,
  pages: 5_000,
  pageMs: 30_000,
  readMs: 10 * 60_000,
  // Small, so a search queued behind one batch being written waits a few tens of milliseconds at most.
  batch: 200,
};

export interface FindReadPorts {
  readonly index: Pick<FindIndex, 'begin' | 'add' | 'commit' | 'fail'>;
  readonly now: () => number;
  readonly after: (ms: number, run: () => void) => Cancel;
}

const LIST_NAME_MAX = 80;

/** One entry as the index keeps it, or undefined when it has no usable key, kind or name. */
export function findRow(entry: unknown, head: FindListHead): FindIndexRow | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const raw = entry as Record<string, unknown>;
  const { key } = raw;
  const kind = REGISTRY_PUBLISHED_KINDS.find(known => known === raw.kind);
  const name = cleanLine(raw.name, REGISTRY_FIND_NAME_MAX_LENGTH);
  // The key is kept as the list wrote it (it is how the list is asked again), so one with anything hidden is refused.
  if (typeof key !== 'string' || cleanLine(key, REGISTRY_FIND_KEY_MAX_LENGTH) !== key) return undefined;
  if (kind === undefined || name === undefined) return undefined;
  const summary = cleanLine(raw.summary, REGISTRY_FIND_SUMMARY_MAX_LENGTH);
  const version = cleanLine(raw.version, REGISTRY_FIND_VERSION_MAX_LENGTH);
  return {
    key,
    kind,
    name,
    ...(summary === undefined ? {} : { summary }),
    ...(version === undefined ? {} : { version }),
    screens: raw.screens === true,
    match: head.type === 'public' ? `public:${head.id}/${key}` : `registry:${head.id}/${key}`,
  };
}

class ReadTooSlow extends Error {}

/** `work`, unless `signal` aborts first: a list that ignores its signal is left behind, not waited for. */
const unlessAborted = async <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
  let abort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new ReadTooSlow());
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
};

export async function readFindList(
  source: FindListSource,
  ports: FindReadPorts,
  limits: FindReadLimits = FIND_READ_LIMITS,
  signal?: AbortSignal,
): Promise<void> {
  const head: FindListHead = {
    id: source.id,
    name: cleanLine(source.name, LIST_NAME_MAX) ?? source.id.slice(0, LIST_NAME_MAX),
    type: source.type,
    ...(source.source === undefined ? {} : { source: source.source }),
    ...(source.publisher === undefined ? {} : { publisher: source.publisher }),
  };
  const generation = await ports.index.begin(head);
  if (generation === 0) return;
  const identity = source.source ?? source.id;
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const deadline = ports.now() + limits.readMs;
  const check = () => {
    if (stop.signal.aborted || ports.now() >= deadline) throw new ReadTooSlow();
  };
  const whole = ports.after(limits.readMs, () => stop.abort());
  try {
    let cursor: string | undefined;
    let rows = 0;
    let note: string | undefined;
    const cursors = new Set<string>();
    for (let pages = 1; ; pages += 1) {
      // A list that answers at once would win the race below even after its time ran out.
      check();
      const slow = ports.after(limits.pageMs, () => stop.abort());
      let page: RegistryFindSourcePage;
      try {
        page = await unlessAborted(source.page(cursor, stop.signal), stop.signal);
      } finally {
        slow();
      }
      check();
      if (page.next !== undefined) {
        if (cursors.has(page.next)) throw new Error('repeated list cursor');
        cursors.add(page.next);
      }
      const room = limits.rows - rows;
      const taken = page.entries.slice(0, room);
      for (let at = 0; at < taken.length; at += limits.batch) {
        const batch = taken.slice(at, at + limits.batch).flatMap(entry => findRow(entry, head) ?? []);
        await ports.index.add(identity, generation, batch);
        check();
      }
      rows += taken.length;
      cursor = page.next;
      const more = cursor !== undefined || page.entries.length > room;
      if (!more) break;
      if (rows >= limits.rows || pages >= limits.pages) {
        note = `Only the first ${rows} items are searched.`;
        break;
      }
    }
    check();
    await ports.index.commit(identity, generation, new Date(ports.now()).toISOString(), note);
  } catch (error) {
    await ports.index.fail(
      identity,
      error instanceof ReadTooSlow ? 'The list took too long to answer.' : 'The list could not be read.',
      generation,
    );
  } finally {
    whole();
    signal?.removeEventListener('abort', abort);
  }
}
