import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { APPROVED_SPEC } from '../../support/work.ts';
import { closeHome, okay, openHome, typed, type World, world as flowWorld } from './flow-world.ts';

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

    const first = await press(w, id);
    expect(first.started).toBe(true);
    expect(first.ferret).not.toBe('f1');
    expect((await w.get(id))?.assignee).toBe(first.ferret);
    expect(w.ferrets.starts).toHaveLength(1);
    expect(w.ferrets.starts[0]?.prompt).toContain('Nobody has begun it yet; f1 only triaged it.');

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

  test('a plan with words in it holds the task for its lead, and nobody is started or told', async () => {
    const w = await world();
    const id = await triaged(w);
    await w.change(id, { spec: APPROVED_SPEC });
    expect(await press(w, id)).toMatchObject({ ferret: 'f1', started: false });
    expect(w.ferrets.starts).toHaveLength(0);
    expect(await told(w)).toBe(0);
  });
});
