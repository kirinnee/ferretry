import type { FerretId } from '@ferretry/kernel/contract';
import type { AcpRecord, AcpRun, RunJournal, RunJournals, RunOpening } from '../../contract/index.ts';

/**
 * RunJournals in memory, for tests of whoever uses them (the joining runner). It keeps what the real one keeps, in the same
 * order: the run, the records of every commit, the sealed values. It has no disk, so nothing is torn; a test sets `outcome` to
 * make `open` answer something else, and `holdWrites` to make a commit wait the way a chat file that cannot be written does.
 */
export class MemoryRunJournals implements RunJournals {
  /** Every run still held, by ferret. */
  readonly runs = new Map<FerretId, AcpRun>();
  /** Everything committed to each ferret's chat file, in order. */
  readonly chat = new Map<FerretId, AcpRecord[]>();
  readonly secrets = new Map<FerretId, readonly string[]>();
  /** What `open` answers instead of the run: `unreadable`, `closed`, `torn`. */
  readonly outcome = new Map<FerretId, 'unreadable' | 'closed' | 'torn'>();
  /** The folder of runs cannot be listed while this is set. */
  listFails = false;
  /** The last run each ferret had, kept after its end: a late look at `run` (a timer of the runner) gets it back, as the real journal gives it. */
  readonly #last = new Map<FerretId, AcpRun>();
  /** Creating a run answers `unavailable` while this is set. */
  unavailable = false;
  /** While set, a commit does not resolve until it is released. */
  holdWrites: PromiseWithResolvers<void> | undefined;
  /** Each step as it was committed: its records and the run it made. */
  readonly steps: { readonly ferret: FerretId; readonly records: readonly AcpRecord[]; readonly run: AcpRun }[] = [];

  async create(run: AcpRun, secrets: readonly string[]): Promise<RunJournal | 'unavailable'> {
    if (this.unavailable) return 'unavailable';
    const ferret = ferretOf(run);
    this.runs.set(ferret, run);
    this.#last.set(ferret, run);
    this.secrets.set(ferret, [...secrets]);
    this.chat.set(ferret, this.chat.get(ferret) ?? []);
    return this.#journal(ferret);
  }

  async open(ferret: FerretId): Promise<RunOpening> {
    const wrong = this.outcome.get(ferret);
    if (wrong !== undefined) return { kind: wrong };
    if (!this.runs.has(ferret)) return { kind: 'none' };
    return { kind: 'open', journal: this.#journal(ferret), secrets: this.secrets.get(ferret) ?? [] };
  }

  async list(): Promise<readonly FerretId[]> {
    if (this.listFails) throw new Error('the folder of runs cannot be read');
    return [...this.runs.keys()];
  }

  async forget(ferret: FerretId): Promise<void> {
    this.runs.delete(ferret);
    this.secrets.delete(ferret);
    this.outcome.delete(ferret);
  }

  #journal(ferret: FerretId): RunJournal {
    const runs = this.runs;
    const chat = this.chat;
    const hold = (): Promise<void> | undefined => this.holdWrites?.promise;
    const steps = this.steps;
    const last = this.#last;
    const secrets = this.secrets;
    const forget = async (): Promise<void> => await this.forget(ferret);
    return {
      get run(): AcpRun {
        const run = runs.get(ferret) ?? last.get(ferret);
        if (run === undefined) throw new Error('the run is over');
        return run;
      },
      async commit(records, change): Promise<void> {
        await hold();
        const run = runs.get(ferret);
        if (run === undefined) throw new Error('the run is over');
        const next = change(run);
        chat.set(ferret, [...(chat.get(ferret) ?? []), ...records]);
        runs.set(ferret, next);
        last.set(ferret, next);
        steps.push({ ferret, records: [...records], run: next });
      },
      async addSecrets(values): Promise<boolean> {
        secrets.set(ferret, [...new Set([...(secrets.get(ferret) ?? []), ...values])]);
        return true;
      },
      async settled(): Promise<number> {
        await hold();
        return (runs.get(ferret) as AcpRun).place;
      },
      end: forget,
    };
  }
}

/** The ferret a run belongs to is the front of its handle's chat file name in the real journal; here the test names it by `transcript`. */
function ferretOf(run: AcpRun): FerretId {
  return run.transcript.split('.')[0] as FerretId;
}
