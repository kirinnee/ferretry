import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TaskStartState } from '../../../contract/index.ts';
import { closeHome, okay, openHome, plan, type Told, type World, world as flowWorld } from './flow-world.ts';

/** THE OWNER'S YES IS THE START of a task nobody leads, over the real Board half: exactly one ferret, and never beside somebody who has it. */
const world = async (told?: Told): Promise<World> => {
  const w = await flowWorld(told);
  for (const id of ['f1', 'f2']) {
    await w.ferrets.start({ folder: '/work/project', prompt: '' } as never);
    w.ferrets.add({ id: ferretId(id) });
  }
  w.ferrets.starts.length = 0;
  // Every record was read: a ferret that is not found is gone.
  Object.assign(w.ferrets, { rosterComplete: async () => true });
  return w;
};
/** A task whose plan waits for the owner, led by `owner`. */
const planned = async (w: World, owner: string): Promise<string> => {
  const id = await w.wish('Pond Watch', 'Watch the pond.', { assignee: 'f1' });
  okay(await w.triages(id, { size: 'large', risk: { level: 'high', tags: ['data'] } as never }));
  okay(
    await w.host.request('PUT', `/v1/board/tasks/${id}/spec`, {
      body: { markdown: plan((await w.flow(id)).triage as never) },
      headers: { 'x-test-caller': 'ferret:f1' },
    }),
  );
  await w.change(id, {}, { owner, assignee: null });
  w.ferrets.setState(ferretId('f1'), 'stopped');
  return id;
};
const yes = async (w: World, id: string) => await w.send('owner', `/${id}/spec/approve`, {});
const meets = async (w: World, id: string) =>
  (
    await w.host.request('GET', `/v1/board/tasks/${id}/start`, { headers: { 'x-test-caller': 'owner' } })
  ).json<TaskStartState>();
const notes = async (w: World, id: string): Promise<string> =>
  ((await w.get(id))?.history ?? []).flatMap(event => (event.type === 'note' ? [event.text] : [])).join('\n');

describe('the owner’s yes to a plan nobody leads', () => {
  beforeAll(openHome);
  afterAll(closeHome);

  test('starts one ferret, which has the task and hears what was approved; the same yes again starts no second', async () => {
    const told: Told = new Map();
    const w = await world(told);
    const id = await planned(w, 'f77');
    expect((await meets(w, id)).state).toBe('yes');
    const both = await Promise.all([yes(w, id), yes(w, id)]);
    expect(both.some(answer => answer.status === 200)).toBe(true);
    await yes(w, id);
    await w.host.settle();
    expect(w.ferrets.starts).toHaveLength(1);
    const now = await meets(w, id);
    expect(now.state).toBe('held');
    const ferret = now.state === 'held' ? now.ferret : '';
    expect((await w.get(id))?.assignee).toBe(ferret);
    expect([...told.values()]).toEqual([{ ferret, line: expect.stringContaining('The owner approved the spec of') }]);
  });

  test('starts nobody while the task waits on another one: the page says that the yes comes first, and promises no ferret', async () => {
    const w = await world();
    const id = await planned(w, 'f77');
    const other = await w.wish('Bird Names', 'Name every bird.', { assignee: 'f2' });
    okay(await w.send('owner', `/${id}`, { action: 'depend', task: { id: other } }));
    expect(await meets(w, id)).toEqual({ state: 'yes' });
    okay(await yes(w, id));
    await w.host.settle();
    expect(w.ferrets.starts).toHaveLength(0);
  });

  test('a start that is refused leaves the yes standing: its reason is written on the task and the button is there', async () => {
    const w = await world();
    const id = await planned(w, 'f77');
    Object.assign(w.ferrets, {
      start: async () => ({ ok: false, error: { reason: 'this login has used all of its quota for today' } }),
    });
    okay(await yes(w, id));
    await w.host.settle();
    expect((await w.flow(id)).spec?.approved).toBeDefined();
    expect(await notes(w, id)).toContain('this login has used all of its quota for today');
    expect((await meets(w, id)).state).toBe('free');
  });

  test('with a lead that ended the page says so, the yes goes to that one, once, and starts no other', async () => {
    const told: Told = new Map();
    const w = await world(told);
    const id = await planned(w, 'f1');
    Object.assign(w.ferrets, {
      causes: async () => ({
        kind: 'read',
        causes: [{ at: '2020-01-01T00:00:00.000Z', act: 'stop', actor: { kind: 'owner' }, bootId: 'b1' }],
      }),
    });
    expect(await meets(w, id)).toEqual({ state: 'yes', wakes: expect.any(String) });
    okay(await yes(w, id));
    await yes(w, id);
    await w.host.settle();
    expect(w.ferrets.starts).toHaveLength(0);
    expect([...told.values()]).toMatchObject([
      { ferret: 'f1', line: expect.stringContaining('The owner approved the spec of') },
    ]);
  });

  const stops = (actor: object | undefined) => ({
    causes: async () =>
      actor === undefined
        ? { kind: 'absent' }
        : { kind: 'read', causes: [{ at: '2020-01-01T00:00:00.000Z', act: 'stop', actor, bootId: 'b1' }] },
    ...(actor === undefined ? { get: async () => ({ cause: { kind: 'completed' } }) } : {}),
  });
  for (const [how, actor] of [
    ['the owner stopped', { kind: 'owner' }],
    ['ended by itself', undefined],
  ] as const) {
    test(`with a lead that ${how}, while another ferret has the task, the yes goes to that one and starts nobody`, async () => {
      const told: Told = new Map();
      const w = await world(told);
      const id = await planned(w, 'f1');
      await w.change(id, {}, { assignee: 'f2' });
      Object.assign(w.ferrets, stops(actor));
      expect(await meets(w, id)).toMatchObject({ state: 'held', ferret: 'f2' });
      okay(await yes(w, id));
      await yes(w, id);
      await w.host.settle();
      expect(w.ferrets.starts).toHaveLength(0);
      expect([...told.values()]).toMatchObject([{ ferret: 'f2' }]);
    });

    test(`that other one ends between the page and the press: the lead that ${how} hears it, once, and nobody else`, async () => {
      const told: Told = new Map();
      const w = await world(told);
      const id = await planned(w, 'f1');
      await w.change(id, {}, { assignee: 'f2' });
      Object.assign(w.ferrets, stops(actor));
      expect((await meets(w, id)).state).toBe('held');
      w.ferrets.setState(ferretId('f2'), 'stopped');
      okay(await yes(w, id));
      await yes(w, id);
      await w.host.settle();
      expect(w.ferrets.starts).toHaveLength(0);
      expect([...told.values()]).toMatchObject([{ ferret: 'f1' }]);
    });
  }

  test('a stopped lead whose task waits on another one: the page promises no start and the yes makes none, until the other is done', async () => {
    const told: Told = new Map();
    const w = await world(told);
    const id = await planned(w, 'f1');
    Object.assign(w.ferrets, stops({ kind: 'owner' }));
    const other = await w.wish('Bird Names', 'Name every bird.', { assignee: 'f2' });
    okay(await w.send('owner', `/${id}`, { action: 'depend', task: { id: other } }));
    expect(await meets(w, id)).toEqual({ state: 'yes' });
    okay(await yes(w, id));
    await w.host.settle();
    expect(w.ferrets.starts).toHaveLength(0);
    expect([...told.values()]).toEqual([]);
    expect(await notes(w, id)).toContain('its ferret goes on once the task is free');
  });

  test('the yes to a design starts the lead the owner stopped, also while its task waits on another one: the spec it writes next waits for nothing', async () => {
    const told: Told = new Map();
    const w = await world(told);
    const id = await w.wish('Pond Watch', 'Watch the pond.', { assignee: 'f1' });
    okay(await w.triages(id, { size: 'large', risk: { level: 'high', tags: ['data'] } as never }));
    okay(await w.stage(id, 'discovery'));
    const page = '# The pond\n\nHow it shall be.\n';
    const sha = createHash('sha256').update(page).digest('hex');
    okay(await w.send('ferret:f1', `/${id}/design/parts/${sha}`, { kind: 'page', text: page }, 'PUT'));
    const pages = [{ id: 'start', title: 'start', sha, bytes: page.length }];
    okay(await w.send('ferret:f1', `/${id}/design`, { content: { pages, pictures: [] } }, 'PUT'));
    const other = await w.wish('Bird Names', 'Name every bird.', { assignee: 'f2' });
    okay(await w.send('owner', `/${id}`, { action: 'depend', task: { id: other } }));
    await w.change(id, {}, { owner: 'f1', assignee: null });
    w.ferrets.setState(ferretId('f1'), 'stopped');
    Object.assign(w.ferrets, stops({ kind: 'owner' }));
    expect(await meets(w, id)).toEqual({ state: 'yes', wakes: expect.any(String) });
    okay(await w.send('owner', `/${id}/design/approve`, { version: 1 }));
    await w.host.settle();
    expect(w.ferrets.starts).toHaveLength(0);
    expect([...told.values()]).toMatchObject([
      { ferret: 'f1', line: expect.stringContaining('The owner approved the design of') },
    ]);
  });

  test('with a lead that runs the yes tells it, and starts nobody', async () => {
    const told: Told = new Map();
    const w = await world(told);
    const id = await planned(w, 'f2');
    okay(await yes(w, id));
    await w.host.settle();
    expect(w.ferrets.starts).toHaveLength(0);
    expect([...told.values()]).toMatchObject([
      { ferret: 'f2', line: expect.stringContaining('The owner approved the spec of') },
    ]);
  });
});
