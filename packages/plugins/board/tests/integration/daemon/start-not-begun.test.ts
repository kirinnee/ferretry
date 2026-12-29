import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TaskStartState } from '../../../contract/index.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { closeHome, okay, openHome, plan, typed, type World, world as flowWorld } from './flow-world.ts';

/**
 * THE OWNER STARTS A FERRET ON A TASK NOBODY HAS BEGUN, over the real Board half and the real `fy`: its lead triaged it, so it stands in that
 * lead's focus, and the lead is alive. Work begins all the same, once, and the lead hears it.
 */
const world = async (): Promise<World> => {
  const w = await flowWorld();
  // The fake names the ferrets it starts f1, f2, f3…, and the two leads have the first two: a new ferret must be nobody's namesake.
  for (const id of ['f1', 'f2']) {
    const taken = await w.ferrets.start({ folder: '/work/project', prompt: '' } as never);
    expect(taken.ok && String(taken.value)).toBe(id);
    w.ferrets.add({ id: ferretId(id) });
  }
  w.ferrets.starts.length = 0;
  return w;
};
const press = async (w: World, id: string) => {
  const answer = await w.send('owner', `/${id}/start`, {});
  okay(answer);
  return answer.json<{ readonly ferret: string; readonly started: boolean }>();
};
/** What the task's page reads before it draws its button. */
const meets = async (w: World, id: string) => {
  const answer = await w.host.request('GET', `/v1/board/tasks/${id}/start`, { headers: { 'x-test-caller': 'owner' } });
  okay(answer);
  return answer.json<TaskStartState>();
};
/** How often the lead heard that a ferret was started past it. */
const told = async (w: World): Promise<number> => (await w.heard('f1')).split('The owner started ').length - 1;

/** A wish its lead triaged small and nobody is on. */
const triaged = async (w: World): Promise<string> => {
  const id = await w.wish('Bird Search', 'Add a search box to the list of birds.', { assignee: 'f1' });
  okay(await w.triages(id, { size: 'small' }));
  okay(await w.send('owner', `/${id}`, { action: 'assign', assignee: null }));
  expect([(await w.flow(id)).stage, (await w.get(id))?.owner, (await w.get(id))?.assignee]).toEqual([
    'spec',
    'f1',
    null,
  ]);
  return id;
};

describe('the owner starts a ferret on a task nobody has begun', () => {
  beforeAll(openHome);
  afterAll(closeHome);

  test('its lead triaged it and sits idle: a new ferret has it, a second press names that one, and the lead hears it once', async () => {
    const w = await world();
    const id = await triaged(w);
    expect(await meets(w, id)).toEqual({ state: 'free', folder: '/work/project' });

    const first = await press(w, id);
    expect(first.started).toBe(true);
    expect(first.ferret).not.toBe('f1');
    expect((await w.get(id))?.assignee).toBe(first.ferret);
    expect(w.ferrets.starts).toHaveLength(1);
    expect(w.ferrets.starts[0]?.prompt).toContain('Nobody has begun it yet; f1 only triaged it.');
    expect(await meets(w, id)).toMatchObject({ state: 'held', ferret: first.ferret });

    expect(await press(w, id)).toMatchObject({ ferret: first.ferret, started: false });
    expect(w.ferrets.starts).toHaveLength(1);
    await w.host.settle();
    expect(await told(w)).toBe(1);
    expect(await w.heard('f1')).toContain(`The owner started ${first.ferret} on &${id}.`);
  });

  test('the new ferret ends before a word of a plan: the next press starts another, though the lead has the task in focus', async () => {
    const w = await world();
    const id = await triaged(w);
    const first = await press(w, id);
    w.ferrets.setState(ferretId(first.ferret), 'stopped');
    const second = await press(w, id);
    expect([second.started, second.ferret === first.ferret]).toEqual([true, false]);
    expect((await w.get(id))?.assignee).toBe(second.ferret);
    expect(w.ferrets.starts).toHaveLength(2);
  });

  test('two presses at once start one', async () => {
    const w = await world();
    const id = await triaged(w);
    const both = await Promise.all([press(w, id), press(w, id)]);
    expect(both.map(answer => answer.started).toSorted()).toEqual([false, true]);
    expect(new Set(both.map(answer => answer.ferret)).size).toBe(1);
    expect(w.ferrets.starts).toHaveLength(1);
  });

  test('a wish its ferret made and triaged in one command', async () => {
    const w = await world();
    w.ferrets.add({ id: ferretId('f1'), birth: 'person' });
    await w.talk.send(
      ferretId('f1'),
      { kind: 'owner' } as never,
      { message: 'Please add a search box to the list of birds.' } as never,
    );
    await typed(w, 'fy task triage --new --kind make --size small --risk low --title "Bird Search"');
    const [task] = await w.heldBy('f1');
    expect([task?.work.stage, task?.assignee]).toEqual(['spec', null]);
    expect((await press(w, task?.id ?? '')).started).toBe(true);
  });

  test('what the page reads: a task that waits on another one says so, one whose plan waits for the owner has no start, a dropped one is over', async () => {
    const w = await world();
    const id = await triaged(w);
    const other = await w.wish('Bird Names', 'Name every bird.', { assignee: 'f1' });
    // Nobody triaged this one: a ferret's quick start on it is refused while it waits.
    const waiting = await w.own('Bird Rings', 'Read the rings of the birds.');
    okay(await w.send('owner', `/${waiting}`, { action: 'assign', assignee: null }));
    okay(await w.send('owner', `/${waiting}`, { action: 'depend', task: { id: other } }));
    const waits = await meets(w, waiting);
    expect(waits.state).toBe('waits');
    expect(waits.state === 'waits' ? waits.why : '').toContain(other);

    const planned = await w.wish('Pond Watch', 'Watch the pond.', { assignee: 'f1' });
    okay(await w.triages(planned, { size: 'large', risk: { level: 'high', tags: ['data'] } as never }));
    okay(
      await w.host.request('PUT', `/v1/board/tasks/${planned}/spec`, {
        body: { markdown: plan((await w.flow(planned)).triage as never) },
        headers: { 'x-test-caller': 'ferret:f1' },
      }),
    );
    expect((await meets(w, planned)).state).toBe('held');
    w.ferrets.setState(ferretId('f1'), 'stopped');
    expect(await meets(w, planned)).toEqual({ state: 'yes' });
    // The yes itself starts nobody here: right after it the start is there, and one press starts one.
    okay(await w.send('owner', `/${planned}/spec/approve`, {}));
    expect((await w.flow(planned)).spec?.approved).toBeDefined();
    expect((await meets(w, planned)).state).toBe('free');
    const before = w.ferrets.starts.length;
    const begun = await press(w, planned);
    expect(begun.started).toBe(true);
    expect(w.ferrets.starts.length - before).toBe(1);
    expect(await meets(w, planned)).toMatchObject({ state: 'held', ferret: begun.ferret });

    okay(await w.send('owner', `/${id}`, { action: 'drop', reason: 'not now' }));
    expect(await meets(w, id)).toEqual({ state: 'over' });
  });

  test('the lead a planned task names is gone for good: nobody has it, and right after the yes one press starts one', async () => {
    const w = await world();
    Object.assign(w.ferrets, { rosterComplete: async () => true });
    const id = await triaged(w);
    okay(
      await w.host.request('PUT', `/v1/board/tasks/${id}/spec`, {
        body: { markdown: plan((await w.flow(id)).triage as never) },
        headers: { 'x-test-caller': 'ferret:f1' },
      }),
    );
    // As it is stored once that lead's record was deleted.
    await w.change(id, {}, { owner: 'f77', assignee: null });
    w.ferrets.setState(ferretId('f1'), 'stopped');
    const before = await meets(w, id);
    if (before.state === 'yes') okay(await w.send('owner', `/${id}/spec/approve`, {}));
    expect((await w.flow(id)).spec?.approved).toBeDefined();
    expect((await meets(w, id)).state).toBe('free');
    const started = w.ferrets.starts.length;
    const begun = await press(w, id);
    expect([begun.started, w.ferrets.starts.length - started]).toEqual([true, 1]);
    expect(await meets(w, id)).toMatchObject({ state: 'held', ferret: begun.ferret });
  });

  test('New ferret with the task in it takes it from nobody: not from the one a lost answer started, not past the yes; from one that ended, yes', async () => {
    const w = await world();
    const id = await triaged(w);
    // Start is on its way, its answer is lost, and the owner goes on by "Choose another" at once.
    const { start } = w.ferrets;
    const launching = Promise.withResolvers<void>();
    const launched = Promise.withResolvers<void>();
    Object.assign(w.ferrets, {
      start: async (...asked: Parameters<typeof start>) => {
        launching.resolve();
        await launched.promise;
        return await start.apply(w.ferrets, asked);
      },
    });
    const pressed = press(w, id);
    await launching.promise;
    const chosen = w.admits({ by: 'owner', card: id });
    launched.resolve();
    const [first, during] = await Promise.all([pressed, chosen]);
    expect(during).toMatchObject({ allow: false });
    expect(during.reason).toContain(`has &${id}`);
    expect((await w.admits({ by: 'owner', card: id })).allow).toBe(false);
    // One that was let in before the other had the task is stopped, and the task stays where it is.
    await w.started('n1', { by: 'owner', card: id, brief: 'Take it over.' });
    expect(w.ferrets.stops.map(stop => String(stop.ferret))).toEqual(['n1']);
    expect((await w.get(id))?.assignee).toBe(first.ferret);

    w.ferrets.setState(ferretId(first.ferret), 'stopped');
    expect(await w.admits({ by: 'owner', card: id })).toEqual({ allow: true });
    await w.started('n2', { by: 'owner', card: id, brief: 'Take it over.' });
    expect((await w.get(id))?.assignee).toBe('n2');
    expect(w.ferrets.stops).toHaveLength(1);
  });

  test('New ferret with a task whose plan waits for the owner is refused with that, and goes after the yes', async () => {
    const w = await world();
    const planned = await w.wish('Pond Watch', 'Watch the pond.', { assignee: 'f1' });
    okay(await w.triages(planned, { size: 'large', risk: { level: 'high', tags: ['data'] } as never }));
    okay(
      await w.host.request('PUT', `/v1/board/tasks/${planned}/spec`, {
        body: { markdown: plan((await w.flow(planned)).triage as never) },
        headers: { 'x-test-caller': 'ferret:f1' },
      }),
    );
    w.ferrets.setState(ferretId('f1'), 'stopped');
    expect((await w.admits({ by: 'owner', card: planned })).reason).toContain('waits for your yes');
    okay(await w.send('owner', `/${planned}/spec/approve`, {}));
    expect(await w.admits({ by: 'owner', card: planned })).toEqual({ allow: true });
  });

  test('a plan with words in it holds the task for its lead, and nobody is started or told', async () => {
    const w = await world();
    const id = await triaged(w);
    await w.change(id, { spec: APPROVED_SPEC });
    expect(await press(w, id)).toMatchObject({ ferret: 'f1', started: false });
    expect(w.ferrets.starts).toHaveLength(0);
    expect(await told(w)).toBe(0);
  });
});
