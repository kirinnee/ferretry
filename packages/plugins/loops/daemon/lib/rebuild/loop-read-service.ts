/**
 * The loop read's one door: it gathers the rows, the book and what Ferrets, the start line and Usage know of each ferret, and
 * hands them to the pure projection. Each outside read may fail on its own: that fact is then "not known" and the rest stands.
 */
import { ApiError } from '@ferretry/kernel/contract';
import { type Book, type LoopRead, RoundTaskSchema, type RoundRunRow } from '../../../contract/index.ts';
import type { RoleRecord, RoundMeta } from '../round-store.ts';
import { projectLoopRead, type SeatKnown } from './loop-read.ts';

/** What Usage says of one session (`SessionSpend`), as far as this read needs it. */
type SpendOf =
  | {
      readonly status: 'read' | 'partial';
      readonly inputTokens: number;
      readonly cachedInputTokens: number;
      readonly outputTokens: number;
      readonly cost: { readonly usdMicros: number; readonly unpricedCalls: number };
      /** The fullest its context got (Usage's fold); absent while Usage cannot say. */
      readonly peak?: { readonly tokens: number; readonly window: number | null } | undefined;
    }
  | { readonly status: 'pending' | 'unreadable'; readonly note: string };

export interface LoopReadDeps {
  readonly runs: { get(task: string): Promise<RoundRunRow | undefined> };
  readonly rounds: {
    roundsOf(task: string, generation: number): Promise<readonly RoundMeta[]>;
    roles(task: string, round: number): Promise<readonly RoleRecord[]>;
  };
  readonly book: (task: string) => Promise<Book>;
  readonly ferrets: {
    get(
      ferret: string,
    ): Promise<{ readonly model?: string | undefined; readonly observedModel?: string | undefined } | undefined>;
  };
  /** What a ferret in the start line waits for, in a person's words. */
  readonly waiting: (ferret: string) => Promise<string | undefined>;
  readonly spend: (ferrets: readonly string[]) => Promise<ReadonlyMap<string, SpendOf>>;
  /** The most failed rounds before the loop stops and asks. */
  readonly roundLimit: (run: RoundRunRow) => number;
}

const attempt = async <T>(read: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await read();
  } catch {
    return undefined;
  }
};

/**
 * Money is known only when every call had a price: a part-priced sum is a floor, and a floor is not a figure. A ferret Usage has
 * read only in part keeps what was read and says so (`partial`), so the screen can say "at least" instead of showing a floor as exact.
 */
const spendKnown = (spend: SpendOf | undefined): SeatKnown['spend'] => {
  if (spend === undefined || (spend.status !== 'read' && spend.status !== 'partial')) return undefined;
  return {
    tokens: { input: spend.inputTokens, cached: spend.cachedInputTokens, output: spend.outputTokens },
    usdMicros: spend.cost.unpricedCalls === 0 ? spend.cost.usdMicros : null,
    context: spend.peak ?? null,
    partial: spend.status === 'partial',
  };
};

export class LoopReadService {
  constructor(private readonly deps: LoopReadDeps) {}

  async show(raw: string): Promise<LoopRead> {
    const task = RoundTaskSchema.safeParse(raw);
    if (!task.success) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
    const run = await this.deps.runs.get(task.data);
    if (run === undefined) return { task: task.data, run: null, rounds: [], notes: [] };
    const metas = await this.deps.rounds.roundsOf(task.data, run.generation);
    const rounds = await Promise.all(
      metas.map(async meta => ({ meta, roles: await this.deps.rounds.roles(task.data, meta.n) })),
    );
    const ferrets = [...new Set(rounds.flatMap(round => round.roles.map(role => role.ferret)))];
    const spends = (await attempt(() => this.deps.spend(ferrets))) ?? new Map<string, SpendOf>();
    const known = new Map<string, SeatKnown>(
      await Promise.all(
        ferrets.map(async (ferret): Promise<[string, SeatKnown]> => {
          const [summary, waiting] = await Promise.all([
            attempt(() => this.deps.ferrets.get(ferret)),
            attempt(() => this.deps.waiting(ferret)),
          ]);
          return [
            ferret,
            {
              model: summary?.observedModel ?? summary?.model ?? null,
              waiting: waiting ?? null,
              spend: spendKnown(spends.get(ferret)),
            },
          ];
        }),
      ),
    );
    return projectLoopRead({
      task: task.data,
      run,
      of: this.deps.roundLimit(run),
      rounds,
      book: await this.deps.book(task.data),
      known: ferret => known.get(ferret) ?? { model: null, waiting: null, spend: undefined },
      areaOf: slot => `area ${slot.split(':')[2] ?? '1'}`,
    });
  }
}
