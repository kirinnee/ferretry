/** NOBODY IS ON IT, and the one press that changes that: the top of a task's page over the real store and client. Every name is invented. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, WithViewPlace } from '@ferretry/app/testing';
import { newFerretHandoff } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardRuntimeOf } from '../../../app/views/runtime.ts';
import type { TaskStartState } from '../../../contract/index.ts';
import { boardTask, flush, laptop } from './board-support.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  newFerretHandoff.clear();
});

const READ = 'GET /v1/board/tasks/:taskId/start';
const START = 'POST /v1/board/tasks/:taskId/start';
const FREE: TaskStartState = { state: 'free', folder: '/work/garden', runtime: 'Garden Claude' };
const HELD: TaskStartState = { state: 'held', ferret: 'f-mara', name: 'Mara' };
const refusal = (status: number, message: string): Error => Object.assign(new Error(message), { status });

interface World {
  now: TaskStartState | Error;
  task: object;
  press: () => unknown;
  authority: { kind: string; refusal?: string };
  unlock: boolean;
}
const open = async (given: Partial<World> = {}) => {
  const world: World = {
    ...{ now: FREE, task: {}, authority: { kind: 'open' }, unlock: true },
    press: () => {
      world.now = HELD;
      return { task: 'F1', ferret: 'f-mara', started: true };
    },
    ...given,
  };
  const calls: { readonly route: string; readonly key?: string }[] = [];
  const client = {
    call: async (route: string, init?: { readonly headers?: Record<string, string> }) => {
      const key = init?.headers?.['x-fy-request-id'];
      calls.push({ route, ...(key === undefined ? {} : { key }) });
      if (route === 'GET /v1/board/tasks/:taskId')
        return { task: boardTask('F1', { title: 'Bird Search', assignee: null, ...world.task }) };
      if (route === READ) {
        if (world.now instanceof Error) throw world.now;
        return world.now;
      }
      if (route === START) return await world.press();
      throw refusal(404, 'no such route');
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const { store } = boardRuntimeOf(client);
  const went: string[] = [];
  const place = {
    ...{ daemon: 'laptop', machine: 'Laptop', online: true, authorityOf: () => world.authority },
    press: async (act: () => Promise<unknown>) => (world.unlock ? await act() : undefined),
  };
  view = await mount(
    <WithViewPlace place={place as never}>
      <BoardDetail
        machine={{ connection: laptop, name: 'Laptop' }}
        names={ferretNamer(new Map())}
        now={Date.parse('2026-08-01T10:00:00.000Z')}
        onClose={() => undefined}
        onNavigate={to => went.push(to)}
        projectName={() => 'Garden'}
        store={store}
        taskId="F1"
      />
    </WithViewPlace>,
  );
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await interact(() => flush());
  };
  await settle();
  const root = view.container;
  const button = (): HTMLButtonElement | null => root.querySelector('.fy-board-start__press');
  const click = async (selector: string): Promise<void> => {
    await interact(() => must(root.querySelector<HTMLElement>(selector), selector).click());
    await settle();
  };
  /** The task moved on the machine: its story is longer, and who has it is another. */
  const moved = async (now: TaskStartState, length: number): Promise<void> => {
    world.now = now;
    const [first] = boardTask('F1').history;
    world.task = {
      ...world.task,
      history: Array.from({ length }, (_, at) =>
        at === 0 ? first : { seq: at + 1, at: first?.at, actor: first?.actor, type: 'note', text: 'It moved.' },
      ),
    };
    await interact(async () => {
      await store.reconcile(laptop.daemonId, ['F1']);
    });
    await settle();
  };
  const head = (): string => root.querySelector('[data-section="header"]')?.textContent ?? '';
  return {
    world,
    calls,
    went,
    root,
    button,
    click,
    head,
    moved,
    settle,
    keys: () => calls.flatMap(call => (call.route === START ? [call.key] : [])),
  };
};

describe('the start of a task on its page', () => {
  it('says that nobody is on it and what a start takes; a press starts one, and the page says who has it, with the way there', async () => {
    const page = await open();
    expect(page.head()).toContain('Nobody is on it');
    expect(page.head()).toContain('With Garden Claude');

    await page.click('.fy-board-start__press');

    expect(page.keys()).toHaveLength(1);
    expect(page.button()).toBeNull();
    expect(page.head()).toContain('Mara has it');
    await page.click('[data-meta="held"]');
    expect(page.went.at(-1)).toContain('/ferrets/f-mara/chat');
  });

  it('is off from the press to the answer, so a second press is no second start', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const page = await open({ press: () => new Promise(done => (answer = done)) });
    await page.click('.fy-board-start__press');
    expect(page.button()?.textContent).toContain('Starting…');
    expect(page.button()?.disabled).toBe(true);
    await page.click('.fy-board-start__press');
    expect(page.keys()).toHaveLength(1);
    await interact(() => answer({ task: 'F1', ferret: 'f-mara', started: true }));
    await page.settle();
    expect(page.button()?.disabled).toBe(false);
  });

  it('turns to who has it when another device was faster, and never calls that an error', async () => {
    const page = await open();
    page.world.press = () => {
      page.world.now = HELD;
      return { task: 'F1', ferret: 'f-mara', started: false };
    };
    await page.click('.fy-board-start__press');
    expect(page.head()).toContain('Mara has it');
    expect(page.root.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the daemon’s own words of a refusal, offers another choice, and the next press is a new one', async () => {
    const said = 'No ferret was started on &F1: the login has no quota left';
    const page = await open({
      press: () => {
        throw refusal(409, said);
      },
    });
    await page.click('.fy-board-start__press');
    expect(page.root.querySelector('[role="alert"]')?.textContent).toBe(said);
    expect(page.button()?.disabled).toBe(false);
    await page.click('.fy-board-start__press');
    const [first, second] = page.keys();
    expect(first).not.toBe(second);

    await page.click('.fy-board-start__refused button');
    expect(page.went.at(-1)).toEndWith('/new?folder=%2Fwork%2Fgarden');
    expect(newFerretHandoff.peek('laptop')).toContain('&F1');
    expect(newFerretHandoff.peekTask('laptop')).toEqual({ id: 'F1', title: 'Bird Search' });
  });

  it('sends a press whose answer was lost again under the same key', async () => {
    const page = await open({
      press: () => {
        throw new Error('offline');
      },
    });
    await page.click('.fy-board-start__press');
    // One may be on its way: no other choice is offered, only the same press again.
    expect(page.button()?.textContent).toContain('Try again');
    expect(page.root.querySelector('.fy-board-start__refused button')).toBeNull();
    await page.click('.fy-board-start__press');
    const [first, second] = page.keys();
    expect(first).toBe(second);

    page.world.press = () => {
      throw refusal(409, 'the login has no quota left');
    };
    await page.click('.fy-board-start__press');
    expect(page.keys()[2]).toBe(first);
    expect(page.button()?.textContent).toContain('Start a ferret');
    expect(page.root.querySelector('.fy-board-start__refused button')?.textContent).toBe('Choose another');
  });

  it('opens New ferret with the task in it where the machine has no default runtime, and starts nothing', async () => {
    const page = await open({ now: { state: 'free', folder: '/work/garden' } });
    expect(page.head()).not.toContain('With ');
    await page.click('.fy-board-start__press');
    expect(page.keys()).toEqual([]);
    expect(page.went.at(-1)).toEndWith('/new?folder=%2Fwork%2Fgarden');
    expect(newFerretHandoff.peekTask('laptop')?.id).toBe('F1');
  });

  it('has no button where the yes comes first, where the task waits, for a finished one, and where nobody can say who has it', async () => {
    for (const [now, words] of [
      [{ state: 'yes' }, 'It waits for your yes.'],
      [{ state: 'yes', starts: 'Garden Claude' }, 'Your yes starts a ferret, with Garden Claude.'],
      [{ state: 'yes', wakes: 'Mara' }, 'It waits for your yes. Your yes starts Mara again.'],
      [{ state: 'waits', why: '&F1 waits on &F9' }, '&F1 waits on &F9'],
      [{ state: 'over' }, 'Bird Search'],
      [refusal(500, 'down'), 'Bird Search'],
    ] as const) {
      const page = await open({ now });
      expect(page.button()).toBeNull();
      expect(page.head()).toContain(words);
      await view?.unmount();
    }
  });

  it('has the button right after the yes, and says who has it when a ferret is put on it elsewhere: the page is not opened anew', async () => {
    const page = await open({ now: { state: 'yes' } });
    expect(page.button()).toBeNull();
    await page.moved(FREE, 2);
    expect(page.button()).not.toBeNull();
    await page.moved(HELD, 3);
    expect(page.head()).toContain('Mara has it');
    expect(page.keys()).toEqual([]);
  });

  it('has no button on what is built, nor on what the owner is to try: neither waits for a ferret', async () => {
    for (const stage of ['built', 'proving'] as const) {
      const proof = stage === 'built' ? {} : { proof: { via: 'watch', since: '2026-08-01T09:00:00.000Z' } };
      const page = await open({
        task: { laneId: stage, lane: stage, work: { kind: 'make', stage: 'built', ...proof } },
      });
      expect(page.button()).toBeNull();
      expect(page.head()).not.toContain('Nobody is on it');
      expect(page.head().includes('Waiting for you to try it')).toBe(stage === 'proving');
      await view?.unmount();
    }
  });

  it('shows no button on a device that may not start ferrets, and sends nothing when the unlock is put away', async () => {
    const barred = await open({ authority: { kind: 'refused', refusal: 'device-not-granted' } });
    expect(barred.button()).toBeNull();
    await view?.unmount();
    const locked = await open({ authority: { kind: 'locked' }, unlock: false });
    await locked.click('.fy-board-start__press');
    expect(locked.keys()).toEqual([]);
    expect(locked.button()?.disabled).toBe(false);
  });
});
