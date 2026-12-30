/** Joined tasks on the page: the old number leads on, the entry of what came, and the press that takes it back. Every name is invented. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, WithViewPlace } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardRuntimeOf } from '../../../app/views/runtime.ts';
import { boardTask, flush, laptop } from './board-support.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-08-02T10:00:00.000Z');
const JOIN = { by: 'wren', at: '2026-08-01T10:00:00.000Z', why: 'one bed', until: '2026-08-31T10:00:00.000Z' };
const ENDED = { url: 'https://github.com/example/garden/pull/1', number: 1, state: 'merged' };
const FROM = {
  ...JOIN,
  ...{ id: 'F8', title: 'Bean bed', brief: 'By the fence.', ask: { text: 'Dig a bed.', source: 'chat, Monday' } },
  ...{ branch: 'feat/beans', ended: [ENDED] },
};

const open = async (given: { readonly now?: number; readonly from?: object; readonly taskId?: string } = {}) => {
  let joined = true;
  const sent: unknown[] = [];
  const read: string[] = [];
  const titles: string[] = [];
  const client = {
    call: async (route: string, init?: { readonly body?: unknown; readonly params?: { readonly taskId: string } }) => {
      const id = init?.params?.taskId ?? '';
      if (route === 'POST /v1/board/tasks/:taskId') {
        sent.push([id, init?.body]);
        joined = false;
      } else if (route === 'GET /v1/board/tasks/:taskId') read.push(id);
      else throw Object.assign(new Error('no such route'), { status: 404 });
      const old = {
        title: 'Bean bed',
        ...(joined
          ? {
              joinedInto: { ...JOIN, id: 'F2', title: 'Garden plan' },
              dropped: { reason: 'joined into &F2: one bed', at: JOIN.at },
            }
          : {}),
      };
      const living = { title: 'Garden plan', ...(joined ? { joinedFrom: [{ ...FROM, ...given.from }] } : {}) };
      return { task: boardTask(id, id === 'F8' ? old : living) };
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const place = {
    ...{ daemon: 'laptop', machine: 'Laptop', online: true, authorityOf: () => ({ kind: 'open' }) },
    press: async (act: () => Promise<unknown>) => await act(),
  };
  view = await mount(
    <WithViewPlace place={place as never}>
      <BoardDetail
        machine={{ connection: laptop, name: 'Laptop' }}
        names={ferretNamer(new Map())}
        now={given.now ?? NOW}
        onClose={() => undefined}
        onNavigate={() => undefined}
        onTitle={title => void titles.push(title)}
        projectName={() => 'Garden'}
        store={boardRuntimeOf(client).store}
        taskId={given.taskId ?? 'F8'}
      />
    </WithViewPlace>,
  );
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 6; turn += 1) await interact(() => flush());
  };
  await settle();
  const root = view.container;
  const button = (words: string) =>
    [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === words);
  const press = async (words: string): Promise<void> => {
    await interact(() => must(button(words) ?? null, words).click());
    await settle();
  };
  const part = (name: string) => root.querySelector(`[data-joined="${name}"]`)?.textContent ?? null;
  return { root, sent, read, titles, button, press, part };
};

describe('the number of a joined task', () => {
  it('opens the task it went into, says so, and shows the old one itself on a press, and back', async () => {
    const { root, titles, press, part } = await open();
    expect(part('leads')).toContain('&F8 was joined into &F2.');
    expect(root.textContent).toContain('Garden plan');
    expect(titles.at(-1)).toContain('Garden plan');

    await press('Read &F8 itself');
    expect(part('leads')).toBeNull();
    expect(part('into')).toContain('Joined into &F2 by wren');
    expect(part('into')).toContain('one bed');
    // Its drop is told once, as a join.
    expect(root.querySelector('[data-state="dropped"]')).toBeNull();
    await press('Go to &F2');
    expect(part('leads')).toContain('&F8 was joined into &F2.');
  });
});

describe('what came to a task', () => {
  it('is one entry with its title, its words and where they came from, its brief, and what had ended', async () => {
    const { root, part } = await open({ taskId: 'F2' });
    expect(root.querySelectorAll('[data-joined="from"]')).toHaveLength(1);
    for (const words of [
      '&F8 Bean bed',
      'one bed',
      'Dig a bed.',
      'chat, Monday',
      'By the fence.',
      'feat/beans',
      '#1 was merged before',
    ])
      expect(part('from')).toContain(words);
    await view?.unmount();
    const bare = await open({ taskId: 'F2', from: { brief: '', branch: undefined, ended: [] } });
    expect(bare.part('from')).not.toContain('Its branch');
  });

  it('is taken back by one press, and nothing of it is left', async () => {
    const { sent, button, press, part } = await open({ taskId: 'F2' });
    await press('Undo');
    expect(sent).toEqual([['F8', { action: 'bring-back' }]]);
    // Never compare a node itself: printing one on red walks the whole page.
    expect([part('from'), button('Undo') === undefined]).toEqual([null, true]);
  });

  it('has no Undo after its 30 days', async () => {
    const { button, part } = await open({ taskId: 'F2', now: Date.parse('2026-09-02T10:00:00.000Z') });
    expect([part('from')?.includes('Bean bed'), button('Undo') === undefined]).toEqual([true, true]);
  });
});
