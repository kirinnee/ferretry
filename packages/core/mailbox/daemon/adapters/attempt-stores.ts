import { MAX_STATE_TAIL_BYTES, type StatePort } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { AttemptsFile } from '../../contract/attempts.state.ts';
import { KeyedSerialExecutor } from '../../contract/serial.ts';
import { lastAttempt } from '../lib/attempts/rules.ts';
import { AttemptStateStore, type AttemptState } from './attempt-store.ts';

interface Handle {
  closed: boolean;
  readonly io: KeyedSerialExecutor;
  readonly store: Promise<AttemptStateStore>;
}

/** The failure in its own words: the text a log line or a refusal keeps, so a reader can tell which step failed. */
const causeText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** An open that failed at one named step. The step, not the text, is what a repeat is recognised by: a text can name a temp file. */
class OpenFailure extends Error {
  constructor(
    readonly step: string,
    message: string,
    options?: { readonly cause: unknown },
  ) {
    super(message, options);
  }
}

/** Runs one step of opening a ledger; a failure keeps its own text and says which step it was. */
const step = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw new OpenFailure(what, `${what}: ${causeText(error)}`, { cause: error });
  }
};

const live = (handle: Handle): void => {
  if (handle.closed) throw new Error('the attempt ledger belongs to a purged ferret');
};

/** One store per ferret: a second reader must never compact a stale snapshot over a live writer. */
export class AttemptStores {
  private readonly handles = new Map<string, Handle>();
  /** One line per ferret AND step: a failure at another step is still said, a repeat at the same step is not. */
  private readonly warned = new Set<string>();
  private cleanup: Promise<void> | undefined;

  constructor(
    private readonly deps: {
      readonly state: StatePort;
      readonly purgeDone: (ferret: string) => Promise<boolean | undefined>;
      readonly yieldToLoop: () => Promise<void>;
      readonly closed?: (ferret: string) => void;
      readonly projectionChanged?: (ferret: string) => void;
      /** Prepared or handed work blocks purge only while the public row still grants Tail ownership. */
      readonly owns?: (ferret: string, sendId: string) => Promise<boolean>;
      readonly warn: (message: string) => void;
    },
  ) {}

  open(ferret: string): Promise<AttemptStateStore> {
    const held = this.handles.get(ferret);
    if (held !== undefined) {
      live(held);
      return held.store;
    }
    const handle: Handle = {
      closed: false,
      io: new KeyedSerialExecutor(),
      store: Promise.resolve().then(() => this.load(ferret, handle)),
    };
    this.handles.set(ferret, handle);
    void handle.store.catch((error: unknown) => {
      if (this.handles.get(ferret) === handle) this.handles.delete(ferret);
      const cause = causeText(error);
      const said = `${ferret}\n${error instanceof OpenFailure ? error.step : 'other'}`;
      if (!this.warned.has(said)) {
        this.warned.add(said);
        try {
          this.deps.warn(
            `the attempt ledger for ${ferret} could not be read (${cause}); its Tail sends and purge stay closed`,
          );
        } catch {
          /* Reporting must not turn an already handled storage refusal into a rejected promise. */
        }
      }
    });
    return handle.store;
  }

  async inUse(ferret: string): Promise<string | undefined> {
    try {
      const store = await this.open(ferret);
      const entries = (await store.snapshot()).entries;
      for (const entry of entries) {
        const phase = lastAttempt(entry)?.phase;
        if (phase !== 'prepared' && phase !== 'handed') continue;
        if (this.deps.owns !== undefined && !(await this.deps.owns(ferret, entry.sendId))) continue;
        return phase === 'prepared' ? 'a send is prepared' : 'a handed send has not answered';
      }
      return undefined;
    } catch {
      return 'its attempt ledger could not be read';
    }
  }

  /** The caller has positive evidence of a completed purge. Close old writers before deleting their file. */
  async removePurged(ferret: string): Promise<void> {
    const handle = this.handles.get(ferret);
    if (handle !== undefined) handle.closed = true;
    try {
      this.deps.closed?.(ferret);
    } finally {
      try {
        const remove = async () => await this.deps.state.remove(AttemptsFile, ferret);
        if (handle === undefined) await remove();
        else await handle.io.runExclusive(remove);
      } finally {
        if (this.handles.get(ferret) === handle) this.handles.delete(ferret);
      }
    }
  }

  /** Boot and ten-minute jobs share one pass. Unknown answers wait for the next bounded pass. */
  reconcile(signal: AbortSignal): Promise<void> {
    this.cleanup ??= this.reconcileOnce(signal).finally(() => {
      this.cleanup = undefined;
    });
    return this.cleanup;
  }

  private async reconcileOnce(signal: AbortSignal): Promise<void> {
    let names: readonly string[];
    try {
      names = await this.deps.state.list(AttemptsFile);
    } catch (error) {
      // Said ONCE per cause: this pass runs at boot and every ten minutes, and a refusal that does not change is not news.
      const cause = causeText(error);
      if (!this.warned.has(`list\n${cause}`)) {
        this.warned.add(`list\n${cause}`);
        this.deps.warn(`the Mailbox could not list attempt files for purge cleanup: ${cause}`);
      }
      return;
    }
    for (let at = 0; at < names.length; at += 1) {
      if (signal.aborted) return;
      const ferret = names[at] as string;
      try {
        const done = await this.deps.purgeDone(ferret);
        if (signal.aborted) return;
        if (done === true) await this.removePurged(ferret);
      } catch {
        this.deps.warn('the Mailbox could not reconcile an attempt file with a completed purge');
      }
      if (at % 8 === 7) await this.deps.yieldToLoop();
    }
  }

  private async load(ferret: string, handle: Handle): Promise<AttemptStateStore> {
    const purged = await this.deps.purgeDone(ferret);
    if (purged === undefined) throw new OpenFailure('purge status', 'its purge status is not known yet');
    if (purged) throw new OpenFailure('purged', 'the ferret is purged');
    live(handle);
    // A failed creation flush may have left a readable name. Establish its durability once per checked open before
    // any prepared/handed attempt can reach the executor. A failure evicts this promise and the next send retries.
    await step(
      'its file name could not be made durable',
      async () => await this.deps.state.makeDurable(AttemptsFile, ferret),
    );
    live(handle);
    let read = await step(
      'its file could not be read',
      async () => await this.deps.state.checkedRecords(AttemptsFile, { name: ferret, maxBytes: MAX_STATE_TAIL_BYTES }),
    );
    if (!read.ok && ((await this.deps.state.version(AttemptsFile, ferret))?.size ?? 0) > MAX_STATE_TAIL_BYTES) {
      // An intact file past the checked-read limit (no writer of this version makes one): read it whole once, check it
      // the same way, and let the open rewrite it from the live sends. It is never reported as merely unreadable.
      const whole = await this.deps.state.records(AttemptsFile, ferret);
      read = ok({
        records: whole.records,
        unreadable: whole.unreadable,
        ...(whole.tornTail === true ? { tornTail: true as const } : {}),
      });
    }
    if (!read.ok) throw new OpenFailure('read', `the attempt ledger could not be read: ${read.error.sentence}`);
    if (read.value !== undefined && read.value.unreadable - Number(read.value.tornTail === true) !== 0)
      throw new OpenFailure(
        'unreadable records',
        `the attempt ledger has ${read.value.unreadable - Number(read.value.tornTail === true)} unreadable records`,
      );
    live(handle);
    let durable = true;
    const writeChecked = <T>(work: () => Promise<T>): Promise<T> =>
      handle.io.runExclusive(async () => {
        live(handle);
        try {
          if (!durable) {
            await this.deps.state.makeDurable(AttemptsFile, ferret);
            live(handle);
            durable = true;
          }
          return await work();
        } catch (error) {
          // Keep the same event/store in memory, but never retry through a name left uncertified by that failure.
          durable = false;
          throw error;
        }
      });
    const state: AttemptState = {
      lines: this.deps.state.lines.bind(this.deps.state),
      append: (file, entry, name) => writeChecked(async () => await this.deps.state.append(file, entry, name)),
      write: (file, value, name) => writeChecked(async () => await this.deps.state.write(file, value, name)),
    };
    const store = await step(
      'its file could not be tidied at open',
      async () =>
        await AttemptStateStore.open(
          state,
          ferret,
          this.deps.projectionChanged === undefined
            ? {}
            : {
                trackProjection: true,
                changed: () => this.deps.projectionChanged?.(ferret),
              },
          read.value?.records ?? [],
        ),
    );
    live(handle);
    return store;
  }
}
