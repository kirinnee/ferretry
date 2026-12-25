/**
 * WHAT EARLIER ROUNDS LEFT, read from the rows and the book: the findings and needs of every round built on the plan that stands, the
 * ONE review the next builder starts from, the story the two late checks read, and how many rounds of this run failed or were never
 * finished. "More rounds" is a new run of the same plan, so it goes on from what the runs before it learned.
 */
import { type Finding, type OpenNeed, type RoundRunRow, reviewText } from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import type { RoundRecord, RoundStore } from '../round-store.ts';
import { type Checkpoint, CheckpointSchema } from '../rounds/checkpoint.ts';
import type { BookStore } from './book-store.ts';
import { type NeedFacts, type RoundFindings, designOf, openNeeds, settledNeeds, unsettled } from './needs.ts';
import type { RedCheck, RoundStory } from './ports.ts';

export const checkpointOf = (round: Pick<RoundRecord, 'checkpoint'> | undefined): Checkpoint | undefined => {
  const parsed = CheckpointSchema.safeParse(round?.checkpoint);
  return parsed.success ? parsed.data : undefined;
};

export const redOf = (checkpoint: Checkpoint | undefined): readonly RedCheck[] =>
  (checkpoint?.commands ?? [])
    .filter(command => command.status === 'fail')
    .map(({ name, tail }) => ({ name: name.replace(/^local:/u, ''), tail }));

export class History {
  constructor(
    private readonly rounds: Pick<RoundStore, 'roundsOf' | 'round' | 'findings' | 'closedNeeds' | 'rulings'>,
    private readonly books: Pick<BookStore, 'read'>,
  ) {}

  /** The rounds built on the plan named by `digest`, up to round `upTo`, whichever run made them. */
  async facts(run: Pick<RoundRunRow, 'task' | 'generation'>, digest: string, upTo: number): Promise<NeedFacts> {
    const { task } = run;
    const book = await this.books.read(task);
    const generations = [...new Set([...book.tries.map(each => each.generation), run.generation])].sort(
      (a, b) => a - b,
    );
    const rounds: RoundFindings[] = [];
    for (const generation of generations)
      for (const { n, specDigest } of await this.rounds.roundsOf(task, generation))
        if (n <= upTo && specDigest === digest)
          rounds.push({ generation, round: n, findings: await this.rounds.findings(task, n) });
    return {
      book,
      rounds,
      closed: await this.rounds.closedNeeds(task),
      rulings: await this.rounds.rulings(task),
    };
  }

  /** What a round's weighing is about: its findings, and the older open needs none of its reviewers spoke about. */
  async toWeigh(
    run: Pick<RoundRunRow, 'task' | 'generation'>,
    round: Pick<RoundRecord, 'n' | 'specDigest'>,
  ): Promise<{ readonly findings: readonly Finding[]; readonly unsettled: readonly OpenNeed[] }> {
    const findings = await this.rounds.findings(run.task, round.n);
    const old = openNeeds(await this.facts(run, round.specDigest ?? '', round.n - 1));
    return { findings, unsettled: unsettled(old, findings) };
  }

  /** `undefined` when nothing was built on this plan before. */
  async review(task: string, facts: NeedFacts): Promise<string | undefined> {
    const last = facts.rounds.at(-1);
    if (last === undefined) return undefined;
    const weighings = facts.rounds.flatMap(
      each => facts.book.weighings.find(at => at.generation === each.generation && at.round === each.round) ?? [],
    );
    const judged = facts.book.checkpoints.findLast(
      each => each.generation === last.generation && each.round === last.round,
    )?.answer;
    return reviewText({
      keep: weighings.at(-1)?.weighing.keep ?? [],
      needs: openNeeds(facts),
      settled: settledNeeds(facts),
      red: redOf(checkpointOf(await this.rounds.round(task, last.round))),
      design: designOf(facts.book, facts.rounds),
      goOn: judged?.answer === 'go-on' ? judged.why : undefined,
      showCommand: SHOWN_COMMANDS.roundShow(task),
    });
  }

  async story(task: string, facts: NeedFacts): Promise<readonly RoundStory[]> {
    const out: RoundStory[] = [];
    for (const [index, { round, findings }] of facts.rounds.entries()) {
      const row = await this.rounds.round(task, round);
      // As it stood right after that round: what a later one settled was still a need then.
      const then = openNeeds({ ...facts, closed: new Set(), rounds: facts.rounds.slice(0, index + 1) });
      out.push({
        round,
        sha: row?.headSha ?? null,
        unfinished: row?.missed === true,
        red: redOf(checkpointOf(row)),
        findings,
        needs: then.filter(need => need.round === round),
      });
    }
    return out;
  }

  /** How many rounds the task had before this run. */
  async before(run: Pick<RoundRunRow, 'task' | 'generation'>): Promise<number> {
    return ((await this.rounds.roundsOf(run.task, run.generation))[0]?.n ?? 1) - 1;
  }

  /** The finished rounds of THIS run: how many were judged and failed, and in how many somebody never came back. */
  async played(
    run: Pick<RoundRunRow, 'task' | 'generation'>,
  ): Promise<{ readonly failed: number; readonly unfinished: number }> {
    const closed = (await this.rounds.roundsOf(run.task, run.generation)).filter(round => round.state === 'closed');
    const unfinished = closed.filter(round => round.missed).length;
    return { failed: closed.length - unfinished, unfinished };
  }
}
