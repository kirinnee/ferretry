/** THE PAGE OF A TASK: a short top that is always there, and a tab for each thing the task has. Every word is invented. */
import { afterEach, describe, expect, it } from 'bun:test';
import type { ReactElement } from 'react';
import { ensureDom, interact, type Mounted, mount, must, WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import type { BoardPort } from '../../../app/lib/board-client.ts';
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
/** What the daemon of one row answers another way than `openIn` does. */
let answers: Partial<BoardPort> = {};
afterEach(async () => {
  answers = {};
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
      ...answers,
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
  it('has the title, the stage and who, then the ask, the premise and the context as cards, whichever tab is open', async () => {
    const { root } = await open(specTask({ premise: 'The kettle is cold.', context: 'It is winter.' }));
    const top = ['header', 'ask', 'premise', 'context'];
    expect(sections(root).slice(0, 4)).toEqual(top);
    expect([...root.querySelectorAll('.kt-seg-card__label')].map(label => label.textContent)).toEqual([
      'From your ask',
      'Premise',
      'Context',
    ]);
    await openTab(root, 'history');
    expect(sections(root)).toEqual([...top, 'history']);
  });

  it('says "From your ask" of what a person asked for, with the way to what the Discovery found', async () => {
    const origin = { kind: 'discovery', of: 'F7', change: 'the water starts at six' };
    const { root } = await open(boardTask('F1', { askedBy: 'person', work: { kind: 'make', stage: 'work', origin } }));
    expect(root.querySelector('.kt-seg-card__label')?.textContent).toBe('From your ask');
    expect(root.querySelector('[data-kind="ask-origin"]')?.textContent).not.toContain('from ');
    expect(root.querySelector('.kt-seg-card [data-found-by]')).toBeNull();
    const found = must(root.querySelector<HTMLElement>('[data-found-by="F7"]'), 'what the Discovery found');
    await interact(() => found.click());
    expect(tabsOf(root).open).toBe('from-discovery');
    await view?.unmount();
    const own = await open(boardTask('F1', { askedBy: 'agent' }));
    expect(own.root.querySelector('.kt-seg-card__label')?.textContent).toBe('Ask');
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

describe('a Discovery and the tasks that come from it', () => {
  const said = (text: string) => ({ answer: { text, at: '2026-08-01T09:00:00.000Z', by: 'owner' } });
  const discovery = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    boardTask('F12', {
      title: 'Why is the kettle slow?',
      lane: 'done',
      work: {
        kind: 'find-out',
        stage: 'done',
        ...said('The lid lets the steam out.'),
        ...over,
      },
      ...extra,
    });
  const next = (id: string, extra: Record<string, unknown> = {}) =>
    boardTask(id, {
      title: `The next step ${id}`,
      work: { kind: 'make', stage: 'triage', origin: { kind: 'discovery', of: 'F12' } },
      ...extra,
    });
  const page = (root: ParentNode): string => root.querySelector('[data-task-page]')?.textContent ?? '';
  const press = async (root: ParentNode, selector: string): Promise<void> => {
    await interact(() => root.querySelector<HTMLButtonElement>(selector)?.click());
  };

  it('a next task shows the answer of its Discovery as it stands now, with the way to the whole', async () => {
    const { root, went, move } = await open(next('F13'), discovery());
    expect(tabsOf(root).there).toContain('from-discovery');
    expect(tabsOf(root).there).not.toContain('discovery');
    await openTab(root, 'from-discovery');
    expect(page(root)).toContain('The lid lets the steam out.');
    await move(discovery(said('The plug is loose.')));
    expect(page(root)).toContain('The plug is loose.');
    expect(page(root)).not.toContain('The lid lets the steam out.');
    await press(root, '[data-discovery-whole="F12"]');
    expect(went).toEqual([expect.stringMatching(/F12$/u)]);
  });

  it('has the way to the design of the Discovery when there is one', async () => {
    answers = { designOf: async (_daemon, id) => (id === 'F12' ? ({} as never) : null) };
    const { root, went } = await open(next('F13'), discovery());
    await openTab(root, 'from-discovery');
    expect(root.querySelector('[data-discovery-design]')?.textContent).toBe('Open its design');
    await press(root, '[data-discovery-design="F12"]');
    expect(went).toEqual([expect.stringMatching(/F12\?tab=design$/u)]);
  });

  it('says that the Discovery could not be read, never that it is gone', async () => {
    const task = next('F13');
    answers = {
      card: async (_daemon, id) => {
        if (id === 'F12') throw new Error('The line is down.');
        return { card: task };
      },
    };
    const { root } = await open(task);
    await openTab(root, 'from-discovery');
    expect(page(root)).toContain('This task comes from &F12, which could not be read');
    expect(page(root)).not.toContain('not on this machine');
  });

  it('says what the task changes, with every sign of it in sight, and that the wish it came from goes on', async () => {
    const origin = { kind: 'discovery', of: 'F12', change: 'the lid gets a ring\u200B of rubber' };
    const { root } = await open(
      next('F13', { work: { kind: 'make', stage: 'triage', origin } }),
      discovery({ next: ['F13'] }, { goesOn: { open: 1, total: 1 } }),
    );
    await openTab(root, 'from-discovery');
    const line = root.querySelector('[data-what-it-changes]')?.textContent ?? '';
    expect(line).toStartWith('What it changes: the lid gets a ring');
    expect(line).not.toContain('\u200B');
    expect(line).toMatch(/200B/iu);
    expect(page(root)).toContain('Goes on in &F13');
  });

  it('says so when the Discovery has no answer yet, or cannot be seen here', async () => {
    const early = await open(next('F13'), boardTask('F12', { work: { kind: 'find-out', stage: 'triage' } }));
    await openTab(early.root, 'from-discovery');
    expect(page(early.root)).toContain('It has no answer yet.');
    await view?.unmount();
    const alone = await open(next('F13'));
    await openTab(alone.root, 'from-discovery');
    expect(page(alone.root)).toContain(
      'This task comes from &F12. It is not on this machine’s board, or you may not see it.',
    );
  });

  it('a Discovery that ended opens on its answer and names its next tasks, where each stands, also those not shown here', async () => {
    const { root, went } = await open(
      discovery({ next: ['F13', 'F14', 'F15'] }, { goesOn: { open: 2, total: 3 } }),
      next('F13'),
      next('F14'),
    );
    expect(root.querySelector('[data-pill="lane"]')?.textContent).toBe('Goes on in 2 tasks');
    expect(tabsOf(root).open).toBe('discovery');
    expect(tabsOf(root).there).not.toContain('from-discovery');
    const list = root.querySelector('[data-section="next-tasks"]');
    expect(list?.textContent).toContain('The next step F13 &F13');
    expect(list?.textContent).toContain('The next step F14 &F14');
    expect(list?.textContent).toContain('Not shown here: &F15.');
    expect(page(root).indexOf('The lid lets')).toBeLessThan(page(root).indexOf('Next tasks'));
    await press(list as Element, 'button.fy-board-detail__link');
    expect(went).toEqual([expect.stringMatching(/F13$/u)]);
  });

  it('a task that asked something on its way shows that Discovery too, after the one it came from', async () => {
    const asked = next('F13', {
      work: { kind: 'make', stage: 'work', origin: { kind: 'discovery', of: 'F12' }, asks: ['F20'] },
    });
    const { root } = await open(
      asked,
      discovery(),
      discovery(said('The old key fits.'), { id: 'F20', title: 'Which key?' }),
    );
    await openTab(root, 'from-discovery');
    expect(
      [...root.querySelectorAll('[data-from-discovery]')].map(each => each.getAttribute('data-from-discovery')),
    ).toEqual(['F12', 'F20']);
    expect(page(root)).toContain('The old key fits.');
  });

  it('a Discovery that led to nothing has no list, and a task of another origin no tab', async () => {
    const { root } = await open(discovery({ next: [] }));
    expect(root.querySelector('[data-section="next-tasks"]')).toBeNull();
    await view?.unmount();
    const other = await open(
      next('F13', { work: { kind: 'act', stage: 'triage', origin: { kind: 'mitigation', of: 'F12' } } }),
    );
    expect(tabsOf(other.root).there).not.toContain('from-discovery');
  });
});
