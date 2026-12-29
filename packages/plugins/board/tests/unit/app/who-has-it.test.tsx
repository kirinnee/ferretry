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
const show = async (now: TaskStartState, props: object = { subject: 'f-nova', tasks: ['F3'] }, owner = 'f-nova') => {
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
    [HELD, { subject: 'f-ivo', tasks: ['F3'] }],
  ] as const) {
    expect((await show(now, props)).root.textContent).toBe('');
    await view?.unmount();
  }
  const none = await show(HELD, { subject: 'f-nova' });
  expect(none.root.textContent).toBe('');
  expect(none.asked).toEqual([]);
});

it('over the item of a plan it says what starts the ended ferret again: the yes only where the daemon says that it does', async () => {
  const plan = { subject: 'f-nova', tasks: ['F3'], yes: true };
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
  const { root } = await show(
    { state: 'yes', wakes: 'Mara' },
    { subject: 'f-nova', tasks: ['F3'], yes: true },
    'f-mara',
  );
  expect(root.textContent).toBe('Your yes starts Mara again. A message starts this one.');
});

/** An item about several tasks: who the machine says has each of them, by the task's id. */
const showSeveral = async (
  held: Readonly<Record<string, TaskStartState | 'none' | 'unread'>>,
  title = (id: string) => `Task ${id}`,
) => {
  const client = {
    call: async (route: string, init?: { params?: { taskId?: string } }) => {
      const id = init?.params?.taskId ?? '';
      const now = held[id];
      if (now === undefined || now === 'none') throw Object.assign(new Error('none'), { status: 404 });
      if (route === 'GET /v1/board/tasks/:taskId') return { task: { ...boardTask(id), title: title(id) } };
      if (now === 'unread') throw new Error('no answer');
      return now;
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const Panel = whoHasIt(boardRuntimeOf(client)) as unknown as (props: { subject: string; tasks: string[] }) => null;
  view = await mount(<Panel subject="f-nova" tasks={Object.keys(held)} />);
  for (let turn = 0; turn < 6; turn += 1) await interact(() => flush());
  return {
    lines: [...view.container.querySelectorAll('p')].map(each => each.textContent),
    ways: [...view.container.querySelectorAll('a')].map(each => each.getAttribute('href')?.split('/ferrets/')[1]),
  };
};
const by = (name: string): TaskStartState => ({ state: 'held', ferret: `f-${name.toLowerCase()}`, name });

it('names the ferret of each task of an item about several, with the way to each chat', async () => {
  const { lines, ways } = await showSeveral({ F3: by('Ivo'), F4: by('Mara'), F5: { state: 'over' } });
  expect(lines).toEqual(['Ivo has “Task F3” now.', 'Mara has “Task F4” now.']);
  expect(ways).toEqual(['f-ivo/chat', 'f-mara/chat']);
});

it('says one line for a ferret that has several of them', async () => {
  expect((await showSeveral({ F3: by('Ivo'), F4: by('Ivo') })).lines).toEqual(['Ivo has “Task F3” and “Task F4” now.']);
  await view?.unmount();
  const many = await showSeveral({ F3: by('Ivo'), F4: by('Ivo'), F5: by('Ivo'), F6: by('Ivo') });
  expect(many.lines).toEqual(['Ivo has “Task F3” and 3 more of these tasks now.']);
});

it('stays small over the place he types in: a long name is cut, and more than three ferrets are counted', async () => {
  const long = 'Rewater neighbourhood greenhouses throughout thunderstorms';
  expect((await showSeveral({ F3: by('Ivo'), F4: 'none' }, () => long)).lines).toEqual([
    'Ivo has “Rewater neighbourhood greenhouses throughout th…” now.',
  ]);
  for (const [names, last] of [
    [['Ivo', 'Mara', 'Tal', 'Uma'], '1 more ferret has tasks of this item.'],
    [['Ivo', 'Mara', 'Tal', 'Uma', 'Vic'], '2 more ferrets have tasks of this item.'],
  ] as const) {
    await view?.unmount();
    const { lines } = await showSeveral(Object.fromEntries(names.map((name, at) => [`F${at + 3}`, by(name)])));
    expect(lines).toHaveLength(4);
    expect(lines.at(-1)).toBe(last);
  }
});

it('says nothing of a task that nobody has, that the item’s own ferret has, that is gone or that cannot be read', async () => {
  const none = await showSeveral({
    F3: by('Nova'),
    F4: 'none',
    F5: 'unread',
    F6: { state: 'free', folder: '/work/garden' },
  });
  expect(none.lines).toEqual([]);
});
