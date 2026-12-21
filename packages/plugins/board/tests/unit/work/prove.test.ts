import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId, type WindowEnd, type WorkBlock, type WorkKind } from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { proofVerdict } from '../../../daemon/lib/work/prove-rules.ts';
import { boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;
const QUIET: WindowEnd = { state: 'passed-quiet', canProve: true, checks: 8, expected: 10 };
const LONELY: WindowEnd = { state: 'passed-quiet', canProve: false, checks: 7, expected: 10 };
const WAKES: WindowEnd = { state: 'passed-with-wakes', canProve: false, checks: 10, expected: 10 };
const STOPPED: WindowEnd = { state: 'stopped', canProve: false, checks: 2, expected: 10 };

const SPEC = `## Goal\nship it\n\n## Proven check\nA quiet window of &F2 proves it held.\n`;
const approved = (markdown: string) => ({
  version: 1,
  bytes: new TextEncoder().encode(markdown).length,
  markdown,
  approved: { via: 'owner' as const, at: '2026-12-16T12:00:00.000Z', by: 'owner' },
});

const block = (kind: WorkKind, stage: WorkBlock['stage'], extra: Partial<WorkBlock> = {}): WorkBlock => ({
  kind,
  stage,
  triage: triage({ kind }),
  ...extra,
});

/** The make task F1 at `stage`, whose approved spec names the watch F2. */
const make = (stage: WorkBlock['stage'] = 'built', extra: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({ id: 'F1', work: block('make', stage, { spec: approved(SPEC), ...extra }), ...over });

/** The watch task F2, a child of F1, at `stage`. */
const watch = (stage: WorkBlock['stage'] = 'work', over: Partial<Task> = {}): Task =>
  boardTask({ id: 'F2', parent: { id: 'F1' }, work: block('watch', stage), ...over });

const stored = (world: ReturnType<typeof workWorld>, id: TaskId): Task => {
  const task = world.store.cards.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};

const refusal = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('proofVerdict', () => {
  it('should prove a built make task whose approved spec names the watch, after a quiet covered window', () => {
    // Arrange / Act
    const verdict = proofVerdict(watch(), make(), QUIET);

    // Assert
    should(verdict).deepEqual({ kind: 'prove', from: 'built' });
  });

  it('should carry on from proven when an earlier call stopped half way, and say already for a finished one', () => {
    // Arrange / Act
    const half = proofVerdict(watch(), make('proven'), QUIET);
    const whole = proofVerdict(watch(), make('done', { milestones: { provenAt: '2026-12-16T12:00:00.000Z' } }), QUIET);

    // Assert
    should(half).deepEqual({ kind: 'prove', from: 'proven' });
    should(whole).deepEqual({ kind: 'already' });
  });

  it('should prove nothing for a stopped watch, a window with a wake, or checks that fall short, and say why', () => {
    // Arrange / Act
    const reasons = [STOPPED, WAKES, LONELY].map(end => proofVerdict(watch(), make(), end));

    // Assert
    should(reasons.map(verdict => verdict.kind)).deepEqual(['none', 'none', 'none']);
    should(JSON.stringify(reasons[0])).containEql('stopped');
    should(JSON.stringify(reasons[1])).containEql('wake');
    should(JSON.stringify(reasons[2])).containEql('7 of 10');
  });

  it('should prove nothing without a make parent, an approved spec that names the watch, or a built task', () => {
    // Arrange
    const unapproved = make('built', { spec: { ...approved(SPEC), approved: undefined } });
    const elsewhere = make('built', { spec: approved(SPEC.replace('&F2', 'the watch')) });
    const cases: [string, ReturnType<typeof proofVerdict>][] = [
      ['not a watch', proofVerdict(boardTask({ id: 'F2', work: block('act', 'work') }), make(), QUIET)],
      ['no parent', proofVerdict(watch(), undefined, QUIET)],
      ['not a make', proofVerdict(watch(), boardTask({ id: 'F1', work: block('act', 'work') }), QUIET)],
      [
        'dropped',
        proofVerdict(
          watch(),
          make('built', {}, { dropped: { reason: 'no', at: '2026-12-16T12:00:00.000Z' } as never }),
          QUIET,
        ),
      ],
      ['no approval', proofVerdict(watch(), unapproved, QUIET)],
      ['not named', proofVerdict(watch(), elsewhere, QUIET)],
      ['not built', proofVerdict(watch(), make('work'), QUIET)],
    ];

    // Act
    const kinds = cases.map(([, verdict]) => verdict.kind);

    // Assert
    should(kinds).deepEqual(cases.map(() => 'none'));
    should(JSON.stringify(cases[3]![1])).containEql('dropped');
    should(JSON.stringify(cases[4]![1])).containEql('approved spec');
    should(JSON.stringify(cases[5]![1])).containEql('&F2');
    should(JSON.stringify(cases[6]![1])).containEql('not built');
  });
});

describe('ProveService.windowEnded', () => {
  it('should finish the watch and move the make task built → proven → done, with both moves in its history', async () => {
    // Arrange
    const world = workWorld([make(), watch()]);

    // Act
    const answer = await world.outcomes.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer).containEql({ watch: 'done', proof: 'proven', proved: 'F1' });
    should(stored(world, F2).work?.stage).equal('done');
    const made = stored(world, F1);
    should(made.work?.stage).equal('done');
    should(made.work?.milestones?.provenAt).be.a.String();
    should(made.history.filter(event => event.type === 'staged').map(event => [event.from, event.to])).deepEqual([
      ['built', 'proven'],
      ['proven', 'done'],
    ]);
  });

  it('should be the same answer for the same window twice, moving nothing a second time', async () => {
    // Arrange
    const world = workWorld([make(), watch()]);
    await world.outcomes.prove.windowEnded(F2, QUIET);
    const moves = stored(world, F1).history.length;

    // Act
    const again = await world.outcomes.prove.windowEnded(F2, QUIET);

    // Assert
    should(again).containEql({ watch: 'already-done', proof: 'already', proved: 'F1' });
    should(stored(world, F1).history.length).equal(moves);
  });

  it('should finish a proof an earlier call left at proven, without moving the watch again', async () => {
    // Arrange
    const world = workWorld([
      make('proven', { milestones: { builtAt: '2026-12-16T11:00:00.000Z', provenAt: '2026-12-16T12:00:00.000Z' } }),
      watch('done'),
    ]);

    // Act
    const answer = await world.outcomes.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer).containEql({ watch: 'already-done', proof: 'proven', proved: 'F1' });
    should(stored(world, F1).work?.stage).equal('done');
  });

  it('should prove a task that waits on its own watch, because the watch is finished first', async () => {
    // Arrange
    const waiting = make(
      'built',
      {},
      { dependsOn: [{ task: { id: 'F2' }, until: 'done-after', since: '2026-12-16T10:00:00.000Z' }] },
    );
    const world = workWorld([waiting, watch()]);

    // Act
    const answer = await world.outcomes.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer.proof).equal('proven');
    should(stored(world, F1).work?.stage).equal('done');
  });

  it('should leave the make task built, and say why, when it waits on another open task', async () => {
    // Arrange
    const waiting = make(
      'built',
      {},
      { dependsOn: [{ task: { id: 'F9' }, until: 'done-after', since: '2026-12-16T10:00:00.000Z' }] },
    );
    const world = workWorld([waiting, watch(), boardTask({ id: 'F9' })]);

    // Act
    const answer = await world.outcomes.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer.proof).equal('none');
    should(answer.reason).containEql('&F1 was not proven').and.containEql('F9');
    should(stored(world, F1).work?.stage).equal('built');
    should(stored(world, F2).work?.stage).equal('done');
  });

  it('should say a task is proven but not done when a wait it holds refuses the last move', async () => {
    // Arrange
    const stuck = make(
      'proven',
      { milestones: { builtAt: '2026-12-16T11:00:00.000Z', provenAt: '2026-12-16T12:00:00.000Z' } },
      { dependsOn: [{ task: { id: 'F9' }, until: 'done-after', since: '2026-12-16T10:00:00.000Z' }] },
    );
    const world = workWorld([stuck, watch(), boardTask({ id: 'F9' })]);

    // Act
    const answer = await world.outcomes.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer.proof).equal('none');
    should(answer.reason).containEql('&F1 is proven but not done').and.containEql('F9');
    should(stored(world, F1).work?.stage).equal('proven');
  });

  it('should finish the watch and prove nothing for a stopped watch, a window with a wake, or short coverage', async () => {
    // Arrange
    const ends = [STOPPED, WAKES, LONELY];

    // Act / Assert
    for (const end of ends) {
      const world = workWorld([make(), watch()]);
      const answer = await world.outcomes.prove.windowEnded(F2, end);
      should(answer).containEql({ watch: 'done', proof: 'none' });
      should(stored(world, F1).work?.stage).equal('built');
      should(stored(world, F2).work?.stage).equal('done');
    }
  });

  it('should prove nothing when the Proven check names another watch, and leave the make task as it was', async () => {
    // Arrange
    const other = make('built', { spec: approved(SPEC.replace('&F2', '&F7')) });
    const world = workWorld([other, watch()]);

    // Act
    const answer = await world.outcomes.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer.proof).equal('none');
    should(answer.reason).containEql('does not name &F2');
    should(stored(world, F1).work?.stage).equal('built');
  });

  it('should keep a watch that is not at work where it is, and say so, while still proving its parent', async () => {
    // Arrange
    const world = workWorld([make(), watch('spec')]);

    // Act
    const answer = await world.outcomes.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer.watch).equal('kept');
    should(answer.proof).equal('proven');
    should(answer.reason).containEql('The watch itself stays');
    should(stored(world, F2).work?.stage).equal('spec');
  });

  it('should refuse a task that is not a watch, one that is not there, and a window end that is not a fact', async () => {
    // Arrange
    const world = workWorld([make(), watch()]);

    // Act
    const notWatch = await refusal(world.outcomes.prove.windowEnded(F1, QUIET));
    const gone = await refusal(world.outcomes.prove.windowEnded('F77' as TaskId, QUIET));
    const lie = await refusal(world.outcomes.prove.windowEnded(F2, { ...STOPPED, canProve: true }));

    // Assert
    should([notWatch.code, gone.code, lie.code]).deepEqual(['invalid', 'not-found', 'invalid']);
    should(stored(world, F1).work?.stage).equal('built');
  });

  it('should refuse a write on an archived board, so nothing is moved', async () => {
    // Arrange
    const world = workWorld([make(), watch()], { archived: async () => 'Old project' });

    // Act
    const error = await refusal(world.outcomes.prove.windowEnded(F2, QUIET));

    // Assert
    should(error.message).containEql('Old project is archived');
    should(stored(world, F2).work?.stage).equal('work');
  });
});
