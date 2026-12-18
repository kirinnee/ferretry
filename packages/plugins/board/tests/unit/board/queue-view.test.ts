/**
 * The ONE view of a task the clash queue and the merge gate judge by (3487 fix round 7): what it leaves out, what it keeps,
 * and when a write counts as having moved it (a refile, a born task, an archived one included).
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, PrLinkSchema } from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { queueBoard, queueMoved, queueView } from '../../../daemon/lib/board/queue-view.ts';
import { boardTask, NOW } from './support.ts';

const pr = PrLinkSchema.parse({
  url: 'https://github.com/o/r/pull/41',
  number: 41,
  repo: 'o/r',
  state: 'open',
  draft: false,
  checks: 'passing',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: NOW,
});
const base = boardTask({ id: 'F1', files: ['x.ts'] });
const claimed = {
  ...base,
  facts: {
    landed: null,
    sentBackAt: null,
    unfiledOnPurpose: true,
    claims: { 'x.ts': NOW },
    released: [],
    claimWaits: [],
  },
} as Task;

describe('queueView: the task as the queue and the gate read it', () => {
  it('should take out what they never read and keep the rest', () => {
    const view = queueView({
      ...claimed,
      title: 'a title',
      summary: 'a summary',
      premise: 'why',
      context: 'where',
      brief: 'what',
      howToTest: 'how',
      order: 3,
      snoozed: { until: NOW, laneId: 'todo' },
      progress: { now: 'x', doneSoFar: '', next: '' },
      visibility: 'private',
      visibilitySource: 'chosen',
    } as Task);
    should(view.title).equal('');
    should(view.history).eql([]);
    should(view.order).be.null();
    should(view.visibility).be.undefined();
    should(view.progress).be.undefined();
    should(view.files).eql(['x.ts']);
    should(view.facts?.claims).eql({ 'x.ts': NOW });
    should(view.facts?.unfiledOnPurpose).be.false();
    should(view.projectId).equal(base.projectId);
  });

  it('should leave a task with no facts without facts, and be made once per task and its own view', () => {
    const bare = { ...base };
    delete (bare as { facts?: unknown }).facts;
    should(queueView(bare).facts).be.undefined();
    should(queueView(claimed)).equal(queueView(claimed));
    should(queueView(queueView(claimed))).equal(queueView(claimed));
  });
});

describe('queueBoard: a board read through the view', () => {
  it('should hold every task as its view, and be its own board', () => {
    const board = queueBoard(new BoardIndex([claimed], 'M1'));
    should(board.cards[0]).equal(queueView(claimed));
    should(board.machineId).equal('M1');
    should(queueBoard(board)).equal(board);
  });
});

describe('queueMoved: whether a write moved what the queue or the gate judge', () => {
  it('should be false for the same task, for a change the queue never reads, and for another key order', () => {
    should(queueMoved(claimed, claimed)).be.false();
    should(queueMoved(undefined, undefined)).be.false();
    should(queueMoved(claimed, { ...claimed, title: 'another', history: [], order: 2 })).be.false();
    should(
      queueMoved(claimed, { ...claimed, facts: { ...claimed.facts!, landed: { laneId: 'todo', seq: 4 } } }),
    ).be.false();
    const reordered = Object.fromEntries(Object.entries(claimed).reverse()) as Task;
    should(queueMoved(claimed, reordered)).be.false();
    should(queueMoved(claimed, { ...claimed, snoozed: undefined })).be.false();
  });

  it.each([
    ['a claim', { files: ['x.ts', 'y.ts'] }],
    ['a drop', { dropped: { at: NOW, by: { kind: 'owner' }, reason: 'no' } }],
    ['a reparent', { parent: { id: 'F9' } }],
    ['a wait', { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }],
    ['a PR link', { links: { prs: [pr], branch: null, commits: [], docs: [] } }],
    ['a move to another lane', { laneId: 'done' }],
    ['a REFILE to another project', { projectId: 'other-project' }],
    ['a Work stage', { work: { stage: 'built' } }],
    ['a claim time', { facts: { ...claimed.facts, claims: { 'x.ts': '2026-01-01T00:00:00.000Z' } } }],
    ['a waiver', { facts: { ...claimed.facts, released: [{ id: 'F2' }] } }],
  ])('should be true for %s', (_name, change) => {
    should(queueMoved(claimed, { ...claimed, ...(change as object) } as Task)).be.true();
  });

  it('should count a task born, or removed, that the queue can see, and not one it cannot', () => {
    const waiting = boardTask({ id: 'F2', dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] });
    const shipping = boardTask({ id: 'F3', links: { prs: [pr], branch: null, commits: [], docs: [] } });
    const plain = boardTask({ id: 'F4' });
    for (const seen of [claimed, waiting, shipping]) {
      should(queueMoved(undefined, seen)).be.true();
      should(queueMoved(seen, undefined)).be.true();
    }
    should(queueMoved(undefined, plain)).be.false();
    should(queueMoved(plain, undefined)).be.false();
  });
});
