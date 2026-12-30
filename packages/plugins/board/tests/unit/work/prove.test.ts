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
  /** Every task as it stands: the answer must leave them so. */
  const all = (world: ReturnType<typeof workWorld>) => JSON.stringify([...world.store.cards.values()]);

  it('should say that a quiet window proves the parent, with the moves its lead makes, and move neither task', async () => {
    // Arrange
    const world = workWorld([make(), watch()]);
    const before = all(world);

    // Act
    const answer = await world.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer).deepEqual({
      proof: 'proves',
      proved: 'F1',
      reason: 'It proves &F1 (next: fy task stage F2 done, then fy task stage F1 proven, then fy task stage F1 done).',
    });
    should(all(world)).equal(before);
  });

  it('should name only the moves that are left: a watch that is over, a parent already at proven, a parent that is done', async () => {
    // Arrange
    const milestones = { builtAt: '2026-12-16T11:00:00.000Z', provenAt: '2026-12-16T12:00:00.000Z' };
    const half = workWorld([make('proven', { milestones }), watch('done')]);
    const over = workWorld([make('done', { milestones }), watch('done')]);

    // Act
    const left = await half.prove.windowEnded(F2, QUIET);
    const none = await over.prove.windowEnded(F2, QUIET);

    // Assert
    should(left).containEql({ proof: 'proves', reason: 'It proves &F1 (next: fy task stage F1 done).' });
    should(none).deepEqual({ proof: 'already', proved: 'F1', reason: '&F1 was already proven.' });
  });

  it('should prove nothing for a stopped watch, a window with a wake, or short coverage, and still name the watch’s own end', async () => {
    // Arrange
    const ends = [STOPPED, WAKES, LONELY];

    // Act / Assert
    for (const end of ends) {
      const world = workWorld([make(), watch()]);
      const before = all(world);
      const answer = await world.prove.windowEnded(F2, end);
      should(answer.proof).equal('none');
      should(answer.reason).endWith(' (next: fy task stage F2 done).');
      should(all(world)).equal(before);
    }
  });

  it('should prove nothing when the Proven check names another watch, and say so', async () => {
    // Arrange
    const other = make('built', { spec: approved(SPEC.replace('&F2', '&F7')) });
    const world = workWorld([other, watch()]);

    // Act
    const answer = await world.prove.windowEnded(F2, QUIET);

    // Assert
    should(answer.proof).equal('none');
    should(answer.reason).containEql('does not name &F2');
  });

  it('should refuse a task that is not a watch, one that is not there, and a window end that is not a fact', async () => {
    // Arrange
    const world = workWorld([make(), watch()]);

    // Act
    const notWatch = await refusal(world.prove.windowEnded(F1, QUIET));
    const gone = await refusal(world.prove.windowEnded('F77' as TaskId, QUIET));
    const lie = await refusal(world.prove.windowEnded(F2, { ...STOPPED, canProve: true }));

    // Assert
    should([notWatch.code, gone.code, lie.code]).deepEqual(['invalid', 'not-found', 'invalid']);
  });
});
