import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId, type WorkBlock, workBadges, workSpecOf } from '../../../contract/index.ts';
import { reviewWordsOf } from '../../../daemon/lib/work/review-words.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { MemoryReviewMarks } from '../../support/review-marks.ts';
import { triage } from './fixtures.ts';

const approved = workSpecOf({
  version: 1,
  markdown: '## Goal\n\nit is said\n',
  approved: { via: 'owner', at: NOW, by: 'owner' },
});

const task = (id: string, work: Partial<WorkBlock>, over: Partial<Task> = {}): Task =>
  boardTask({
    id,
    work: { kind: 'make', stage: 'built', triage: triage({ size: 'small' }), spec: approved, ...work },
    ...over,
  });

const MARK = { specVersion: 1, sha: 'a'.repeat(40), at: NOW };

describe('what the pages say of a built task nobody else looked at', () => {
  it('should say "not reviewed" for a built make task no round passed, nothing for a quick one or a reviewed one', async () => {
    const marks = new MemoryReviewMarks('on');
    marks.rows.set('F2', MARK);
    const words = await reviewWordsOf(
      [
        task('F1', {}),
        task('F2', {}),
        task('F3', { triage: triage({ size: 'tiny', quick: true }) }),
        task('F4', { stage: 'done' }),
        task('F5', { stage: 'work' }),
      ],
      marks,
    );

    should(words.get('F1' as TaskId)).equal('not-reviewed');
    should(words.has('F2' as TaskId)).be.false();
    should(words.has('F3' as TaskId)).be.false(); // quick: tiny IS tiny, no word
    should(words.get('F4' as TaskId)).equal('not-reviewed');
    should(words.has('F5' as TaskId)).be.false();
  });

  it('should say nothing of a task decided no loop, also when the merge builds its plan', async () => {
    const byMerge = workSpecOf({
      version: 1,
      markdown: '## Goal\n\nit is said\n\n## Built check\n\nmerged green\n',
      approved: { via: 'owner', at: NOW, by: 'owner' },
    });
    const tasks = [task('F1', {}), task('F2', { spec: byMerge })];
    const noLoop = { standing: async () => ({ kind: 'no-loop' }) as const };

    should([...(await reviewWordsOf(tasks, noLoop)).keys()]).eql([]);
    // Without that decision both wear the word.
    should([...(await reviewWordsOf(tasks, new MemoryReviewMarks('on'))).keys()]).eql(['F1', 'F2']);
  });

  it("should leave a helper task out: its parent task's review judges it", async () => {
    const marks = new MemoryReviewMarks('on');
    const words = await reviewWordsOf(
      [
        task('F1', {}, { parent: { id: 'F9' } }),
        task('F3', { triage: triage({ size: 'tiny', quick: true }) }, { parent: { id: 'F9' } }),
        task('F4', {}),
      ],
      marks,
    );
    should([...words.keys()]).eql(['F4']);
  });

  it('should read the marks once for a whole look, however many built tasks it has', async () => {
    let reads = 0;
    const marks = new MemoryReviewMarks('on');
    const counted = {
      standing: marks.standing.bind(marks),
      snapshot: async () => {
        reads += 1;
        return marks;
      },
    };
    const words = await reviewWordsOf([task('F1', {}), task('F2', {}), task('F6', {})], counted);
    should(words.size).equal(3);
    should(reads).equal(1);
  });

  it('should say nothing when Loops is off or the marks cannot be read: not looked at is never a guess', async () => {
    for (const mode of ['off', 'unreadable'] as const) {
      const words = await reviewWordsOf([task('F1', {})], new MemoryReviewMarks(mode));
      should(words.size).equal(0);
    }
  });

  it('should leave out a dropped task and a task of another kind', async () => {
    const words = await reviewWordsOf(
      [task('F1', {}, { dropped: { at: NOW } } as Partial<Task>), task('F2', { kind: 'find-out' })],
      new MemoryReviewMarks('on'),
    );
    should(words.size).equal(0);
  });

  it('should become one badge each, in the fixed order', () => {
    const base = {
      stage: 'built',
      dropped: false,
      hasDeadline: false,
      blocked: false,
      dangling: false,
      asksOwner: false,
    } as const;
    should(workBadges({ ...base, review: 'not-reviewed' })).eql(['not-reviewed']);
    should(workBadges(base)).eql([]);
  });
});
