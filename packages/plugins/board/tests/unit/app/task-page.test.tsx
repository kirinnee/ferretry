/** THE PAGE OF A TASK: a short top that is always there, and a tab for each thing the task has. Every word is invented. */
import { afterEach, describe, expect, it } from 'bun:test';
import type { ReactElement } from 'react';
import { ensureDom, interact, type Mounted, mount, WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import type { TaskView } from '../../../contract/index.ts';
import {
  boardAnswer,
  boardTask,
  fakeEnvironment,
  fakePort,
  flush,
  laptop,
  PROJECT,
  servedBoard,
} from './board-support.ts';
import { openTab, specState, specTask, tabsOf } from './work-detail-support.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  localStorage.clear();
});

const PLANS = '# Kettle\n\n## Goal\n\nHot water.\n\n## Plans\n\n- the lid\n- the handle\n';
const spec = { version: 2, bytes: new TextEncoder().encode(PLANS).length, markdown: PLANS };

const bareShell = (page: ReactElement): ReactElement => page;
const open = async (...tasks: readonly TaskView[]) => await openIn(bareShell, ...tasks);
const openIn = async (around: (page: ReactElement) => ReactElement, ...tasks: readonly TaskView[]) => {
  const served = new Map(tasks.map(task => [task.id, task] as const));
  const went: string[] = [];
  const store = new DaemonBoardStore(
    fakePort({
      card: async (_daemon, id) => {
        const card = served.get(id);
        return card === undefined ? null : { card };
      },
      specState: async () => specState() as never,
      ...servedBoard(async () => boardAnswer([...served.values()], { projectId: PROJECT })),
    }),
    fakeEnvironment(),
  );
  view = await mount(
    around(
      <BoardDetail
        machine={{ connection: laptop, name: 'Laptop' }}
        names={ferretNamer(new Map())}
        now={Date.parse('2026-08-01T10:00:00.000Z')}
        onClose={() => undefined}
        onNavigate={to => went.push(to)}
        projectName={() => 'Garden shed'}
        store={store}
        taskId={tasks[0]?.id ?? 'F1'}
      />,
    ),
  );
  await interact(() => flush());
  await interact(() => flush());
  const root = view.container;
  return {
    root,
    went,
    move: async (task: TaskView) => {
      served.set(task.id, task);
      await interact(async () => {
        await store.reconcile(laptop.daemonId, [task.id]);
        await flush();
      });
    },
  };
};
const sections = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[data-section]')].map(node => node.getAttribute('data-section'));

describe('the top of a task', () => {
  it('has the title, the stage and who, then the premise, the context and the ask as cards, whichever tab is open', async () => {
    const { root } = await open(specTask({ premise: 'The kettle is cold.', context: 'It is winter.' }));
    const top = ['header', 'premise', 'context', 'ask'];
    expect(sections(root).slice(0, 4)).toEqual(top);
    expect([...root.querySelectorAll('.kt-seg-card__label')].map(label => label.textContent)).toEqual([
      'Premise',
      'Context',
      'Ask',
    ]);
    await openTab(root, 'history');
    expect(sections(root)).toEqual([...top, 'history']);
  });

  it('leaves out the cards of what was never written', async () => {
    const { root } = await open(boardTask('F1'));
    expect(sections(root).slice(0, 2)).toEqual(['header', 'ask']);
  });
});

describe('the tabs of a task', () => {
  it('are only those that have something: a plain task has its own words, its history and its fields', async () => {
    const { root } = await open(boardTask('F1', { brief: 'Boil it.' }));
    expect(tabsOf(root)).toEqual({ there: ['task', 'history', 'fields'], open: 'task' });
    expect(root.querySelector('[data-section="brief"]')?.textContent).toContain('Boil it.');
    await openTab(root, 'fields');
    expect(root.querySelector('[data-section="fields"]')?.textContent).toContain('Garden shed');
  });

  it('opens on the spec while it is made, on the plans at work and on the result once built', async () => {
    const at = async (stage: string, extra: Record<string, unknown> = {}) => {
      const { root } = await open(specTask(extra, { stage, spec }));
      const { open: tab } = tabsOf(root);
      const words = root.querySelector('[data-task-page]')?.textContent ?? '';
      await view?.unmount();
      view = null;
      return [tab, words] as const;
    };
    expect(await at('spec')).toEqual(['spec', expect.stringContaining('Hot water.')]);
    expect(await at('work')).toEqual(['plans', expect.stringContaining('the handle')]);
    expect(
      await at('done', { progress: { now: '', doneSoFar: 'It boils.', next: '' }, howToTest: '1. Press the button' }),
    ).toEqual(['result', expect.stringMatching(/It boils\.[\s\S]*Press the button/u)]);
  });

  it('never opens on Task when nothing is written there: the spec that was approved is open, and Task still has its tab', async () => {
    const markdown = '# Kettle\n\n## Goal\n\nHot water.\n';
    const one = { version: 1, bytes: new TextEncoder().encode(markdown).length, markdown };
    const bare = await open(specTask({}, { stage: 'work', spec: one }));
    expect(tabsOf(bare.root).open).toBe('spec');
    expect(bare.root.querySelector('[data-task-page]')?.textContent).toContain('Hot water.');
    expect(tabsOf(bare.root).there).toContain('task');
    await view?.unmount();
    const said = await open(specTask({ brief: 'Mind the handle.' }, { stage: 'work', spec: one }));
    expect(tabsOf(said.root).open).toBe('task');
    expect(said.root.querySelector('[data-task-page]')?.textContent).toContain('Mind the handle.');
  });

  it('opens a pull request of the task on the page Ferretry has for it, read in the project of the ferret that has the task', async () => {
    const url = 'https://github.com/acme/app/pull/7';
    const asked: unknown[] = [];
    const page = { name: 'Pull request acme/app#7', to: '/d/laptop/pulls/7', here: () => true };
    const pages = {
      claims: (href: string) => href.startsWith('https://github.com/'),
      version: () => 1,
      find: (href: string, place: unknown) => {
        asked.push(place);
        return href === url ? page : undefined;
      },
      watch: () => () => undefined,
    };
    const pr = {
      url,
      number: 7,
      repo: 'acme/app',
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
    };
    const links = {
      prs: [{ ...pr, releasedIn: null, polledAt: '2026-08-01T09:30:00.000Z' }],
      branch: null,
      commits: [],
      docs: [],
    };
    const { root } = await openIn(
      each => (
        <WithAppHooks provided={{ 'pulls.own-pages': pages }}>
          <WithViewPlace place={{ daemon: 'laptop', machine: 'Laptop', online: true } as never}>{each}</WithViewPlace>
        </WithAppHooks>
      ),
      boardTask('F1', { assignee: 'mvuc7tsf-0c3d50df', links }),
    );
    // Its pull request is all this task has, so it opens on Related: the link in the top and the one in the list are both there.
    expect(tabsOf(root).open).toBe('related');
    const own = [...root.querySelectorAll('a[data-own-page]')].map(link => link.getAttribute('href'));
    expect(own).toEqual([url, url]);
    expect(asked).toContainEqual({ ferret: 'mvuc7tsf-0c3d50df' });
  });

  it('stays on the page the reader has when the task moves on', async () => {
    const { root, move } = await open(specTask({}, { stage: 'spec', spec }));
    await move(specTask({ title: 'Kettle, moved' }, { stage: 'work', spec }));
    expect(root.textContent).toContain('Kettle, moved');
    expect(tabsOf(root).open).toBe('spec');
  });

  it('puts the parent, the sub-tasks and what it waits for under Related, and a press goes to that task', async () => {
    const { root, went } = await open(
      boardTask('F1', { parent: { id: 'F9' }, dependsOn: [{ task: { id: 'F5' }, until: 'done' }] }),
      boardTask('F2', { title: 'Lid', parent: { id: 'F1' } }),
    );
    await openTab(root, 'related');
    expect(sections(root).slice(2)).toEqual(['parent', 'children', 'depends']);
    await interact(() => root.querySelector<HTMLButtonElement>('[data-section="parent"] button')?.click());
    await interact(() => root.querySelector<HTMLButtonElement>('[data-section="children"] button')?.click());
    expect(went.map(to => to.split('/').at(-1))).toEqual(['F9', 'F2']);
  });
});
