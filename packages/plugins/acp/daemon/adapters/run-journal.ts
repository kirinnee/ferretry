import type { Cancel, Clock, FerretId, Redaction, StatePort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  ACP_RUNS,
  ACP_TRANSCRIPTS,
  type AcpRecord,
  type AcpRun,
  AcpRunSchema,
  RunDoesNotFitError,
  type RunJournal,
  type RunJournals,
  type RunOpening,
  RunTornError,
} from '../../contract/index.ts';
import { scrubber, type Scrubber } from '../lib/scrub.ts';
import type { RunSecrets } from './run-secrets.ts';
import type { TranscriptFiles } from './transcripts.ts';

/** The pauses between tries of a step the disk refused; the last one repeats. */
const RETRY_DELAYS_MS: readonly number[] = [250, 1_000, 4_000, 15_000, 30_000];

export interface RunJournalRetry {
  /** The daemon's timer; absent: the clock's own. */
  readonly after?: (ms: number, run: () => void) => Cancel;
  readonly delaysMs?: readonly number[];
}

export interface RunJournalDeps {
  readonly state: StatePort;
  readonly transcripts: TranscriptFiles;
  readonly secrets: RunSecrets;
  readonly redaction: Redaction;
  readonly clock: Clock;
  readonly retry?: RunJournalRetry;
}

/** The ferret a run belongs to: the front of its chat file's name (`<ferret>.<digest>`). */
const ferretOf = (run: AcpRun): FerretId => run.transcript.split('.')[0] as FerretId;

/** A failure of the disk is a code (`ENOSPC`); anything without one is our own refusal of a value that does not fit. */
const diskCode = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]{2,15}$/u.test(code) ? code : undefined;
};

/** What the file `runs/<ferret>.json` holds. */
interface Stored {
  readonly run: AcpRun;
  readonly length: number;
  readonly intent?: { readonly at: number; readonly bytes: number; readonly after: AcpRun };
}

/** The run file, written whole (the stored form's own arrays are plain, ours are read-only: the same fields). */
const writeRun = async (state: StatePort, ferret: FerretId, file: Stored): Promise<void> =>
  await state.write(ACP_RUNS, file as never, ferret);

/**
 * The runs of the held agents, on disk. The chat file's format stays as it is (no extra field in it); the run file says "at length L
 * I add N bytes, then the run is THIS" BEFORE the bytes are added, so after a crash the length of the chat file has three answers:
 * L = not written, L + N = written, anything else = torn (a short write, or somebody else wrote). One write of the run file per step:
 * the next step's intent settles the one before.
 */
export class StateRunJournals implements RunJournals {
  readonly #open = new Map<FerretId, StateRunJournal>();
  /** Runs being made right now: their sealed values stand before their run file does, and the sweep must not take them. */
  readonly #creating = new Set<FerretId>();
  readonly #chains = new Map<FerretId, Promise<unknown>>();

  constructor(private readonly deps: RunJournalDeps) {}

  /** One chain per ferret for create, open, end and forget: one that starts waits for the one before it, so a removal still on its way cannot take a newer run. */
  #serial<T>(ferret: FerretId, task: () => Promise<T>): Promise<T> {
    const run = (this.#chains.get(ferret) ?? Promise.resolve()).then(task, task);
    this.#chains.set(
      ferret,
      run.catch(() => undefined),
    );
    return run;
  }

  create(run: AcpRun, secrets: readonly string[]): Promise<RunJournal | 'unavailable'> {
    return this.#serial(ferretOf(run), () => this.#create(run, secrets));
  }

  open(ferret: FerretId): Promise<RunOpening> {
    return this.#serial(ferret, () => this.#openRun(ferret));
  }

  forget(ferret: FerretId): Promise<void> {
    return this.#serial(ferret, () => this.#forget(ferret));
  }

  async #create(run: AcpRun, secrets: readonly string[]): Promise<RunJournal | 'unavailable'> {
    const ferret = ferretOf(run);
    if (!AcpRunSchema.safeParse(run).success) return 'unavailable';
    // The old journal is let go and its step on its way is over BEFORE anything of the new run is written: it can no longer write the
    // old run file over the new one, or put one back.
    await this.#open.get(ferret)?.retire();
    this.#creating.add(ferret);
    try {
      // Records the transcripts still hold for this name (a retry on its timer) land first, or they would land beside the journal.
      await this.#drained(run.transcript);
      // The old run goes BEFORE the new values are sealed over its values: cut in between, the old run file never stands with new values.
      try {
        await this.deps.state.remove(ACP_RUNS, ferret);
      } catch {
        return 'unavailable';
      }
      // The values go in the Vault's sealed document BEFORE the run exists: a run file without them reads as closed.
      if (!(await this.deps.secrets.keep(ferret, secrets))) return 'unavailable';
      try {
        const end = (await this.deps.state.appendAll(ACP_TRANSCRIPTS, [], run.transcript)).end;
        await writeRun(this.deps.state, ferret, stored(run, end));
        return this.#journal(ferret, run, end, secrets, false);
      } catch {
        await this.deps.state.remove(ACP_RUNS, ferret).catch(() => undefined);
        await this.deps.secrets.forget(ferret);
        return 'unavailable';
      }
    } finally {
      this.#creating.delete(ferret);
    }
  }

  /** The transcripts' own pending records for a name are in, or a bounded wait has passed (a file that cannot be written holds them for ever). */
  async #drained(name: string): Promise<void> {
    let cancel: Cancel | undefined;
    const bound = new Promise<void>(resolve => {
      cancel = this.deps.clock.after(milliseconds(2_000), resolve);
    });
    await Promise.race([this.deps.transcripts.settled(name), bound]);
    cancel?.();
  }

  async #openRun(ferret: FerretId): Promise<RunOpening> {
    await this.#open.get(ferret)?.retire();
    const read = await this.deps.state.read(ACP_RUNS, ferret).catch(() => undefined);
    if (read === undefined || !read.ok) return { kind: 'unreadable' };
    const file = read.value;
    if (file === undefined) return { kind: 'none' };
    // The values come first and are handed back for masking before a byte of the agent's output is read. The Vault must be open
    // (the kernel's masker needs it too) and the entry there.
    const values = await this.deps.secrets.read(ferret);
    const vault = await this.deps.redaction.read(async () => true).catch(() => false);
    if (values === undefined || !vault) return { kind: 'closed' };
    const run = file.run as AcpRun;
    const size = (await this.deps.state.version(ACP_TRANSCRIPTS, run.transcript).catch(() => undefined))?.size ?? 0;
    const intent = file.intent as { at: number; bytes: number; after: AcpRun } | undefined;
    let current = run;
    let end = file.length;
    if (intent === undefined) {
      if (size !== file.length) return { kind: 'torn' };
    } else if (size === intent.at && size === file.length) {
      // not written: the old run stands, the step is read again from its place
    } else if (size === intent.at + intent.bytes && intent.at === file.length) {
      current = intent.after;
      end = size;
    } else return { kind: 'torn' };
    const journal = this.#journal(ferret, current, end, values, intent !== undefined);
    // The step the crash left is settled now, so the next one starts from a file that says only what is true.
    if (
      intent !== undefined &&
      (await journal.settled().then(
        () => true,
        () => false,
      )) === false
    )
      return { kind: 'closed' };
    return { kind: 'open', journal, secrets: values };
  }

  async list(): Promise<readonly FerretId[]> {
    // The names are read FIRST: a value sealed after this look is not in the sweep. A folder that cannot be read sweeps nothing (and
    // is not "no runs": the caller is told).
    const sealed = await this.deps.secrets.names();
    const runs = (await this.deps.state.list(ACP_RUNS)) as readonly FerretId[];
    // No sealed value without its run file: an entry left by a crash (or by a run that ended while no daemon was there) goes; one
    // whose run is being made right now stays.
    if (sealed !== undefined)
      for (const name of sealed)
        if (!runs.includes(name as FerretId) && !this.#creating.has(name as FerretId))
          await this.deps.secrets.forget(name as FerretId);
    return runs;
  }

  async #forget(ferret: FerretId): Promise<void> {
    await this.#open.get(ferret)?.retire();
    await this.deps.state.remove(ACP_RUNS, ferret).catch(() => undefined);
    await this.deps.secrets.forget(ferret);
  }

  #journal(ferret: FerretId, run: AcpRun, end: number, values: readonly string[], dirty: boolean): StateRunJournal {
    const journal = new StateRunJournal(
      this.deps,
      ferret,
      run,
      end,
      values,
      dirty,
      () => this.#open.get(ferret) === journal,
      () => this.#open.delete(ferret),
      task => this.#serial(ferret, task),
    );
    this.#open.set(ferret, journal);
    this.deps.transcripts.route(run.transcript, records => journal.commit(records, same));
    return journal;
  }
}

const same = (run: AcpRun): AcpRun => run;

const stored = (run: AcpRun, length: number, intent?: Stored['intent']): Stored => ({
  run,
  length,
  ...(intent === undefined ? {} : { intent }),
});

class StateRunJournal implements RunJournal {
  #run: AcpRun;
  /** The chat file's length after the last step that is in it. */
  #end: number;
  /** The run file still holds an intent or an older run than `#run`. */
  #dirty: boolean;
  #scrub: Scrubber;
  #values: readonly string[];
  #queue: Promise<unknown> = Promise.resolve();
  /** The sealing of renewed values, one after the other: two read-then-write would drop the first one's values. */
  #sealing: Promise<unknown> = Promise.resolve();
  #over = false;
  #torn = false;
  #waiting: Cancel | undefined;
  #wake: (() => void) | undefined;

  constructor(
    private readonly deps: RunJournalDeps,
    private readonly ferret: FerretId,
    run: AcpRun,
    end: number,
    values: readonly string[],
    dirty: boolean,
    /** Whether this is still THE journal of its ferret: one that was replaced touches nothing of the new run. */
    private readonly owns: () => boolean,
    private readonly onClose: () => void,
    /** The ferret's chain of create, open, end and forget. */
    private readonly chain: <T>(task: () => Promise<T>) => Promise<T>,
  ) {
    this.#run = run;
    this.#end = end;
    this.#dirty = dirty;
    this.#values = longestFirst(values);
    this.#scrub = scrubber(this.#values);
  }

  get run(): AcpRun {
    return this.#run;
  }

  /** No more steps: the journal is replaced or forgotten (the run file and the values are the caller's to remove). */
  close(): void {
    this.#over = true;
    this.#waiting?.();
    this.#wake?.();
    if (!this.owns()) return;
    this.deps.transcripts.route(this.#run.transcript, undefined);
    this.deps.transcripts.setFailure(this.#run.transcript, undefined);
    this.onClose();
  }

  /** Closed, and the step that was on its way is over (it can write nothing more): what the next run of this ferret waits for. */
  async retire(): Promise<void> {
    this.close();
    await this.#queue;
    // A sealing of renewed values on its way (it never rejects) is over before a new run seals its own over it.
    await this.#sealing;
  }

  commit(records: readonly AcpRecord[], change: (run: AcpRun) => AcpRun): Promise<void> {
    const step = this.#queue.then(() => this.#step(records, change));
    this.#queue = step.catch(() => undefined);
    return step;
  }

  async addSecrets(values: readonly string[]): Promise<boolean> {
    // Masked from this moment, whether or not they could be sealed.
    this.#values = longestFirst([...this.#values, ...values]);
    this.#scrub = scrubber(this.#values);
    const sealed = this.#sealing
      .then(async () => (this.#over ? false : (await this.deps.secrets.add(this.ferret, values)) !== undefined))
      .catch(() => false);
    this.#sealing = sealed;
    return await sealed;
  }

  async settled(): Promise<number> {
    await this.#queue;
    if (this.#dirty && !this.#over) {
      await writeRun(this.deps.state, this.ferret, stored(this.#run, this.#end));
      this.#dirty = false;
    }
    return this.#run.place;
  }

  async end(): Promise<void> {
    // On the ferret's chain, after a create that started before it: a journal that was replaced is not the run any more and removes
    // nothing of the new one.
    await this.chain(async () => {
      const mine = this.owns();
      await this.retire();
      if (!mine) return;
      // The run file goes first: a value without its run is swept, a run without its value would only end and resume.
      await this.deps.state.remove(ACP_RUNS, this.ferret).catch(() => undefined);
      await this.deps.secrets.forget(this.ferret);
    });
  }

  async #step(records: readonly AcpRecord[], change: (run: AcpRun) => AcpRun): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      if (this.#torn) throw new RunTornError();
      if (this.#over || this.deps.transcripts.stopped) throw new Error('the run is over');
      const next = change(this.#run);
      // A run that does not fit its stored form never will: no waiting, the runner ends that agent and resumes.
      if (!AcpRunSchema.safeParse(next).success) throw new RunDoesNotFitError();
      const failure = await this.#attempt(records, next);
      if (failure === undefined) {
        this.deps.transcripts.setFailure(this.#run.transcript, undefined);
        return;
      }
      this.deps.transcripts.setFailure(this.#run.transcript, failure);
      await this.#pause(tries);
    }
  }

  /** One try of a step: `undefined` when it is in, else why not (a code, or `masks unavailable`). Throws what must not be tried again. */
  async #attempt(records: readonly AcpRecord[], next: AcpRun): Promise<string | undefined> {
    const { state, transcripts } = this.deps;
    const name = this.#run.transcript;
    if (records.length === 0) {
      if (next === this.#run) return undefined;
      this.#alive();
      return await this.#writeRun(stored(next, this.#end), () => {
        this.#run = next;
        this.#dirty = false;
      });
    }
    const wanted = records.map(record => {
      const masked = this.#scrub.record(record);
      return 'id' in record ? ({ ...masked, id: record.id } as AcpRecord) : masked;
    });
    const prepared = await transcripts.prepare(wanted);
    if (prepared === undefined) return 'masks unavailable';
    const lines = fitted(state, prepared);
    this.#alive();
    let start: number;
    try {
      // Closes or cuts a last line a failed try left, and says where the file ends: that is where this step starts.
      start = (await state.appendAll(ACP_TRANSCRIPTS, [], name)).end;
    } catch (error) {
      return this.#disk(error);
    }
    if (start !== this.#end) return this.#tear();
    const bytes = state.encodedBytes(ACP_TRANSCRIPTS, lines);
    const intent = { at: start, bytes, after: next };
    this.#alive();
    const wrote = await this.#writeRun(stored(this.#run, start, intent), () => undefined);
    if (wrote !== undefined) return wrote;
    this.#alive();
    try {
      const placed = await state.appendAll(ACP_TRANSCRIPTS, lines, name);
      if (placed.offset !== start || placed.end !== start + bytes) return this.#tear();
    } catch (error) {
      return this.#disk(error);
    }
    this.#run = next;
    this.#end = start + bytes;
    this.#dirty = true;
    await transcripts.keepSeqOf(name, lines);
    return undefined;
  }

  async #writeRun(file: Stored, done: () => void): Promise<string | undefined> {
    try {
      await writeRun(this.deps.state, this.ferret, file);
    } catch (error) {
      return this.#disk(error);
    }
    done();
    return undefined;
  }

  /** Nothing is written for a journal that was let go, whatever step it was in the middle of. */
  #alive(): void {
    if (this.#over) throw new Error('the run is over');
  }

  /** A refusal by the disk is tried again; one that is not a disk's is our own value not fitting, and never will. */
  #disk(error: unknown): string {
    const code = diskCode(error);
    if (code === undefined) throw new RunDoesNotFitError();
    return code;
  }

  /** The file is not what the last step left (a short write, or another writer): the run ends safely. */
  #tear(): never {
    this.#torn = true;
    throw new RunTornError();
  }

  #pause(tries: number): Promise<void> {
    const delays = this.deps.retry?.delaysMs ?? RETRY_DELAYS_MS;
    const pause = delays[Math.min(tries - 1, delays.length - 1)] ?? 1_000;
    return new Promise(resolve => {
      const run = (): void => {
        this.#waiting = undefined;
        this.#wake = undefined;
        resolve();
      };
      this.#wake = run;
      this.#waiting = this.deps.retry?.after?.(pause, run) ?? this.deps.clock.after(milliseconds(pause), run);
    });
  }
}

const longestFirst = (values: readonly string[]): readonly string[] =>
  [...new Set(values)].filter(value => value !== '').sort((left, right) => right.length - left.length);

/**
 * The records a file can take: one that its file refuses (over the record cap, or not the shape) is said as a gap in its place, so a
 * record that will never fit cannot hold the rest for ever.
 */
function fitted(state: StatePort, records: readonly AcpRecord[]): readonly AcpRecord[] {
  return records.map((record): AcpRecord => {
    try {
      state.encodedBytes(ACP_TRANSCRIPTS, [record]);
      return record;
    } catch {
      return {
        v: 1,
        at: record.at,
        kind: 'gap',
        missing: 1,
        bytes: JSON.stringify(record).length,
        ...(record.seq === undefined ? {} : { seq: record.seq }),
      };
    }
  });
}
