/**
 * A GATE FOLLOW-UP NEVER RUNS INSIDE THE DEPENDENCY SECTION. A write brings the task's gate ask in line, and that may MOVE
 * the task (nothing to try: it closes), which settles the clash queue, which takes the section. The section is not
 * re-entrant, so a follow-up run inside it hung the watcher's batch and the whole board: it runs once the section is let go.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { PrLinkSchema, type Task } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { boardTask, MemoryBoardStore, NOW, world } from './support.ts';

const pr = (number: number) =>
  PrLinkSchema.parse({
    url: `https://github.com/o/r/pull/${String(number)}`,
    number,
    repo: 'o/r',
    state: 'open',
    draft: false,
    checks: 'passing',
    mergedAt: null,
    mergeSha: null,
    releasedIn: null,
    polledAt: NOW,
  });
const linking = (number: number): Pick<Task, 'links'> => ({
  links: { prs: [pr(number)], branch: null, commits: [], docs: [] },
});

/** Two tasks claim one file, so the first settle writes a wait on the second. The first gate follow-up settles again. */
const rig = () => {
  const store = new MemoryBoardStore([
    boardTask({
      id: 'F1',
      ...linking(41),
      files: ['x.ts'],
      createdAt: '2026-01-01T00:00:00.000Z',
      laneId: 'implement',
    }),
    boardTask({
      id: 'F3',
      ...linking(42),
      files: ['x.ts'],
      createdAt: '2026-06-01T00:00:00.000Z',
      laneId: 'implement',
    }),
  ]);
  const followed: string[] = [];
  let asked = false;
  const service: BoardService = new BoardService(
    world({
      store,
      // The real lock: the fake in `world` lets everyone in, so it could never show a hang.
      serial: new KeyedSerial(),
      gates: {
        written: async id => {
          if (asked) return;
          asked = true;
          await service.settleAfterWrite();
          followed.push(id);
        },
      },
    }),
  );
  return { service, store, followed };
};

/** `'hung'` when `work` has not settled after half a second (a deadlock never does). */
const outcomeOf = async (work: Promise<unknown>): Promise<'done' | 'hung'> =>
  await Promise.race([work.then(() => 'done' as const), Bun.sleep(500).then(() => 'hung' as const)]);

describe('a gate follow-up of a write made inside the dependency section', () => {
  it('should run after the settle that wrote the task has let the section go', async () => {
    const { service, followed } = rig();

    should(await outcomeOf(service.settleAfterWrite())).equal('done');
    should(await outcomeOf(service.settleAfterWrite())).equal('done');
    should(followed).deepEqual(['F3']);
  });

  it('should run after the watcher batch that wrote the task, and be done when the batch is', async () => {
    const { service, followed } = rig();
    const update = { link: [], observed: [], releases: [], runningVersion: null };

    should(
      await outcomeOf(
        service.githubBatch(async batch => await batch.recordPullRequests('F1', update, undefined, true)),
      ),
    ).equal('done');
    should(followed.length).equal(1);
    should(await outcomeOf(service.settleAfterWrite())).equal('done');
  });
});
