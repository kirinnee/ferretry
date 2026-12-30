/** A ferret whose task was joined into another one adds to that one, and ends it by nothing (docs/board.md § Joining tasks). */
import { describe, expect, test } from 'bun:test';
import type { TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { boardTask, FakeFocus, MemoryBoardStore, world } from '../../support/board.ts';
import { refusal } from '../../support/merge.ts';

const F2 = 'F2' as TaskId;
const HELPER = { kind: 'ferret', ferret: 'stranger' } as const;
const rig = (along: boolean) => {
  const store = new MemoryBoardStore([boardTask({ id: F2, assignee: 'worker', laneId: 'doing' })]);
  const focus = new FakeFocus();
  focus.focused.set('stranger', { id: F2 });
  const asked: string[] = [];
  const service = new BoardService({
    ...world({ store, focus }),
    cameAlong: async (id, ferret) => {
      asked.push(`${id} ${ferret}`);
      return along;
    },
  });
  return { store, service, asked, of: () => store.cards.get(F2) };
};

describe('a ferret that came with a joined task', () => {
  test('notes and links on the task that goes on; one that did not is refused as ever', async () => {
    const link = { action: 'link', branch: 'feat/beans' } as const;
    const came = rig(true);
    await came.service.act(F2, { action: 'note', text: 'The bed is dug.' }, HELPER);
    await came.service.act(F2, link, HELPER);
    expect([came.of()?.history.at(1), came.of()?.links.branch]).toMatchObject([
      { type: 'note', text: 'The bed is dug.', actor: { kind: 'ferret', ferret: 'stranger' } },
      'feat/beans',
    ]);
    await came.service.act(F2, { action: 'focus' }, HELPER);
    const other = rig(false);
    expect(await refusal(other.service.act(F2, link, HELPER))).toStartWith('forbidden: ');
    expect(other.asked).toEqual(['F2 stranger']);
    // Nothing else is opened by it.
    expect(await refusal(came.service.act(F2, { action: 'block', reason: 'rain' }, HELPER))).toStartWith('forbidden: ');
  });

  test('its done is noted and moves nothing', async () => {
    const { service, of } = rig(true);
    const before = of()?.work;
    await service.signalDone('stranger', 'dug');
    expect([of()?.work, of()?.history.at(-1)]).toMatchObject([before as object, { type: 'note', text: 'done: dug' }]);
  });

  test('several tasks are written inside one dependency section; what the queue does after it never undoes the write', async () => {
    const ports = world({ store: new MemoryBoardStore([]) });
    const service = new BoardService(ports);
    expect(await service.together(async () => 'written')).toBe('written');
    expect(ports.sections.length).toBeGreaterThan(0);
    const read = ports.store.read.bind(ports.store);
    let broken = false;
    Object.assign(ports.store, {
      read: async (...call: Parameters<typeof read>) => {
        if (broken) throw new Error('busy');
        return await read(...call);
      },
    });
    const written = await service.together(async () => {
      broken = true;
      return 'written too';
    });
    expect(written).toBe('written too');
  });
});
