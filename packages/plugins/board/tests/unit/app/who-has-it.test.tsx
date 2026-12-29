/** WHO HAS THE TASK OF AN ITEM NOW, over the box of an item whose own ferret does not run. Every name is invented. */
import { afterEach, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { boardRuntimeOf } from '../../../app/views/runtime.ts';
import { whoHasIt } from '../../../app/views/who-has-it.tsx';
import type { TaskStartState } from '../../../contract/index.ts';
import { boardTask, flush } from './board-support.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const HELD: TaskStartState = { state: 'held', ferret: 'f-ivo', name: 'Ivo' };
const show = async (now: TaskStartState, props: object = { subject: 'f-nova', task: 'F3' }, owner = 'f-nova') => {
  const asked: string[] = [];
  const client = {
    call: async (route: string) => {
      asked.push(route);
      if (route === 'GET /v1/board/tasks/:taskId') return { task: boardTask('F3', { owner } as never) };
      if (route === 'GET /v1/board/tasks/:taskId/start') return now;
      throw Object.assign(new Error('none'), { status: 404 });
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const Panel = whoHasIt(boardRuntimeOf(client)) as unknown as (props: object) => null;
  view = await mount(<Panel {...props} />);
  for (let turn = 0; turn < 4; turn += 1) await interact(() => flush());
  return { root: view.container, asked };
};

it('says who has it, with the way to that chat', async () => {
  const { root } = await show(HELD);
  expect(root.querySelector('[data-who-has-it="f-ivo"]')?.textContent).toBe('Ivo has this task now.');
  expect(root.querySelector('a')?.getAttribute('href')).toEndWith('/ferrets/f-ivo/chat');
});

it('says nothing where nobody has it, where the item’s own ferret has it, and where no task is named', async () => {
  for (const [now, props] of [
    [{ state: 'free', folder: '/work/garden' }, undefined],
    [{ state: 'over' }, undefined],
    [HELD, { subject: 'f-ivo', task: 'F3' }],
  ] as const) {
    expect((await show(now, props)).root.textContent).toBe('');
    await view?.unmount();
  }
  const none = await show(HELD, { subject: 'f-nova' });
  expect(none.root.textContent).toBe('');
  expect(none.asked).toEqual([]);
});

it('over the item of a plan it says what starts the ended ferret again: the yes only where the daemon says that it does', async () => {
  const plan = { subject: 'f-nova', task: 'F3', yes: true };
  for (const [now, words] of [
    [{ state: 'yes', wakes: 'Nova' }, 'Your yes or a message starts it again.'],
    [{ state: 'yes' }, 'A message starts it again.'],
    [HELD, 'Ivo has this task now and gets your yes. A message starts the stopped one again.'],
  ] as const) {
    expect((await show(now, plan)).root.textContent).toBe(words);
    await view?.unmount();
  }
  expect((await show({ state: 'yes', wakes: 'Nova' })).root.textContent).toBe('');
});

it('names the lead where the item’s own ferret is not the one the yes starts', async () => {
  const { root } = await show({ state: 'yes', wakes: 'Mara' }, { subject: 'f-nova', task: 'F3', yes: true }, 'f-mara');
  expect(root.textContent).toBe('Your yes starts Mara again. A message starts this one.');
});
