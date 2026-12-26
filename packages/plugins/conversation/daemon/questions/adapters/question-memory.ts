import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { QUESTION_ANSWERED_STATE, QUESTION_STATE } from '../../../contract/index.ts';

/** What the question watch holds in memory for one ferret: the two files only this plugin's own daemon process writes. */
export interface RememberedQuestionFiles {
  /** The state port to hand to everything that reads or writes those two files: the same port, with a memory in front of them. */
  readonly state: StatePort;
  /** The ferret is gone or stopped: nothing is held for it any more, and the next read goes to the file. */
  forget(ferret: string): void;
}

/** One remembered file: the value a good read of it gave (`undefined` is a file that is absent). */
interface Held {
  readonly value: unknown;
}

/** The memory of each port: the port it wraps, and the wrapping port itself. */
const memories = new WeakMap<object, RememberedQuestionFiles>();

const remembers = (file: StateFileDef, name: string | undefined): name is string =>
  name !== undefined && (file.name === QUESTION_STATE.name || file.name === QUESTION_ANSWERED_STATE.name);

/**
 * A memory in front of `question.json` and `question-answered.json`, per ferret, so the question watch's idle look does
 * not read them from disk on every beat. These two files are written by this daemon process alone (the question writer,
 * the exact-id clear, the withdrawal and the answer stamp, all through one port); nothing outside it writes them while
 * it runs. So:
 * - a GOOD read is remembered (an absent file included); a failed or damaged read never is;
 * - a write, remove or update drops the entry before and after it (it never puts a value in): the next read goes to the file;
 * - a read that was in flight while a write began is not remembered (it may have seen the old file);
 * - it lives in this process only: a restart starts empty, and {@link RememberedQuestionFiles.forget} drops a ferret's.
 * Every other file passes straight through to the port.
 */
export function rememberQuestionFiles(state: StatePort): RememberedQuestionFiles {
  // One memory per port: a second wrapper over the same port would miss the first one's writes. A port that already is one
  // (and the port it wraps) answers the same memory.
  const already = memories.get(state);
  if (already !== undefined) return already;
  const held = new Map<string, Held>();
  /** Moves at every write, remove and forget: a read started before a move is never remembered. */
  let moved = 0;
  const keyOf = (file: StateFileDef, name: string): string => `${file.name}\u0000${name}`;
  const copy = (value: unknown): unknown => (value === undefined ? undefined : structuredClone(value));

  const read = (async (file: StateFileDef, name?: string) => {
    if (!remembers(file, name)) return await state.read(file, name);
    const key = keyOf(file, name);
    const hit = held.get(key);
    if (hit !== undefined) return ok(copy(hit.value));
    const before = moved;
    const answer = await state.read(file, name);
    if (answer.ok && moved === before) held.set(key, { value: copy(answer.value) });
    return answer;
  }) as StatePort['read'];

  /**
   * A write, a remove or an update of one of the two files: the entry is dropped before the call and again after it, whether
   * it worked or not, so the next read goes to the file. The memory only ever holds what a good read of the file said: what
   * was handed to a write is not surely what a read gives back, and two writes that overlap can finish in another order than
   * the file does.
   */
  const dropping =
    <Args extends [StateFileDef, ...unknown[]], Result>(call: (...args: Args) => Promise<Result>, nameAt: number) =>
    async (...args: Args): Promise<Result> => {
      const name = args[nameAt] as string | undefined;
      if (!remembers(args[0], name)) return await call(...args);
      const key = keyOf(args[0], name);
      moved += 1;
      held.delete(key);
      try {
        return await call(...args);
      } finally {
        moved += 1;
        held.delete(key);
      }
    };
  const write = dropping(
    (file: StateFileDef, value: unknown, name?: string) => state.write(file, value as never, name),
    2,
  );
  const remove = dropping((file: StateFileDef, name?: string) => state.remove(file, name), 1);
  const update = dropping((file: StateFileDef, fn: never, name?: string) => state.update(file, fn, name), 2);

  const overrides: Readonly<Record<string, unknown>> = { read, write, remove, update };
  const port = new Proxy(state, {
    get: (target, property) => {
      if (typeof property === 'string' && property in overrides) return overrides[property];
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });

  const remembered: RememberedQuestionFiles = {
    state: port,
    forget: ferret => {
      moved += 1;
      held.delete(keyOf(QUESTION_STATE, ferret));
      held.delete(keyOf(QUESTION_ANSWERED_STATE, ferret));
    },
  };
  memories.set(state, remembered);
  memories.set(port, remembered);
  return remembered;
}
