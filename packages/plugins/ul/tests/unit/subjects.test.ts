import { describe, expect, test } from 'bun:test';
import { NotThere, WordPlaces, type WordWorld } from '../../daemon/lib/subjects.ts';

/** Items A1 (raised by f-own, on topic T1 raised by f-lead) and the topic T1; f-lead leads f-own. Projects: garden is known. */
const world = (over: Partial<WordWorld> = {}): WordWorld => ({
  ask: async id =>
    id === 'A1' ? { from: 'f-own', topic: false } : id === 'T1' ? { from: 'f-lead', topic: true } : undefined,
  topicOfItem: async item => (item === 'A1' ? 'T1' : undefined),
  task: async id =>
    id === 'K5'
      ? { topic: 'T1' }
      : id === 'K6'
        ? { ferret: 'f-lone' }
        : id === 'K1'
          ? { topic: 'T1', project: 'garden', ferret: 'f-own' }
          : id === 'K2'
            ? { project: 'shed', ferret: 'f-own' }
            : id === 'K3'
              ? { topic: 'T1', ferret: 'f-own' }
              : id === 'K4'
                ? { project: 'garden' }
                : undefined,
  mayTouch: (caller, target) => caller === target || (caller === 'f-lead' && target === 'f-own'),
  projectOfFerret: async ferret =>
    ferret === 'f-lone' ? undefined : ferret === 'f-own' ? { project: 'garden', repo: 'api' } : { project: 'garden' },
  projectKnown: async id => id === 'garden',
  ...over,
});
const OWNER = { ferret: undefined };
const named = (spaces: readonly { kind: string; id: string }[]) => spaces.map(space => `${space.kind}:${space.id}`);

describe('the namespaces of a text, nearest first', () => {
  const places = new WordPlaces(world());

  test('an item: itself, its topic, the project of its ferret', async () => {
    expect(named(await places.of(OWNER, { kind: 'item', id: 'A1' }))).toEqual([
      'item:A1',
      'topic:T1',
      'project:garden|api',
      'project:garden',
    ]);
  });

  test('a repository of the project comes before the project folder, both from the project; a task takes it from its ferret', async () => {
    expect(named(await places.of(OWNER, { kind: 'ferret', id: 'f-own' }))).toEqual([
      'project:garden|api',
      'project:garden',
    ]);
    expect(named(await places.of(OWNER, { kind: 'ferret', id: 'f-lead' }))).toEqual(['project:garden']);
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K1' }))).toEqual([
      'topic:T1',
      'project:garden|api',
      'project:garden',
    ]);
    // The ferret is of another project than the task: only the project folder.
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K2' }))).toEqual(['project:shed']);
  });

  test('a task keeps the project it has: with its ferret in that project, the repository too; in another project or with no ferret, the project alone; on no project yet it is read in the project of the ferret that holds it', async () => {
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K1' }))).toEqual([
      'topic:T1',
      'project:garden|api',
      'project:garden',
    ]);
    // A task keeps its OWN project when the ferret that holds it works in another (K2: the task is on shed, f-own is in garden), and when the task is
    // moved to another project later, the project it stands on then is the one read.
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K2' }))).toEqual(['project:shed']);
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K4' }))).toEqual(['project:garden']);
    // A task Board has not filed yet (Unfiled) stands where the ferret that holds it stands: f-own is in the project garden, in its api repository.
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K3' }))).toEqual([
      'topic:T1',
      'project:garden|api',
      'project:garden',
    ]);
    // Unfiled with no ferret, and a ferret that is in no project: no project words at all, only the topic's.
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K5' }))).toEqual(['topic:T1']);
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K6' }))).toEqual([]);
  });

  test('a topic: itself and the project of its lead; a task: its topic and project; a chat: its project', async () => {
    expect(named(await places.of(OWNER, { kind: 'topic', id: 'T1' }))).toEqual(['topic:T1', 'project:garden']);
    expect(named(await places.of(OWNER, { kind: 'task', id: 'K1' }))).toContain('topic:T1');
    expect(named(await places.of(OWNER, { kind: 'ferret', id: 'f-own' }))).toContain('project:garden');
    expect(named(await places.of(OWNER, { kind: 'project', id: 'garden' }))).toEqual(['project:garden']);
  });

  test('a ferret reads an item it raised or a helper of its own raised; another is told it is not there', async () => {
    expect(await places.of({ ferret: 'f-own' }, { kind: 'item', id: 'A1' })).toHaveLength(4);
    expect(await places.of({ ferret: 'f-lead' }, { kind: 'item', id: 'A1' })).toHaveLength(4);
    await expect(places.of({ ferret: 'f-other' }, { kind: 'item', id: 'A1' })).rejects.toBeInstanceOf(NotThere);
    await expect(places.of({ ferret: 'f-other' }, { kind: 'ferret', id: 'f-own' })).rejects.toBeInstanceOf(NotThere);
  });

  test('every ferret reads a topic, as fy topic show reads any topic, and so gets it with an item or task', async () => {
    expect(named(await places.of({ ferret: 'f-other' }, { kind: 'topic', id: 'T1' }))).toEqual([
      'topic:T1',
      'project:garden',
    ]);
    expect(named(await places.of({ ferret: 'f-other' }, { kind: 'task', id: 'K1' }))).toEqual([
      'topic:T1',
      'project:garden|api',
      'project:garden',
    ]);
  });

  test('a ferret writes only an item or topic it raised or leads, and nothing else is written', async () => {
    expect(await places.writable({ ferret: 'f-lead' }, { kind: 'item', id: 'A1' })).toEqual({ kind: 'item', id: 'A1' });
    await expect(places.writable({ ferret: 'f-other' }, { kind: 'topic', id: 'T1' })).rejects.toBeInstanceOf(NotThere);
    await expect(places.writable(OWNER, { kind: 'item', id: 'T1' })).rejects.toBeInstanceOf(NotThere);
    for (const kind of ['project', 'task', 'ferret'] as const)
      await expect(places.writable(OWNER, { kind, id: 'garden' })).rejects.toBeInstanceOf(NotThere);
  });

  test('what is not there is said: an unknown item, task or project', async () => {
    for (const subject of [
      { kind: 'item', id: 'A9' },
      { kind: 'topic', id: 'A1' },
      { kind: 'task', id: 'K9' },
      { kind: 'project', id: 'shed' },
    ] as const)
      await expect(places.of(OWNER, subject)).rejects.toBeInstanceOf(NotThere);
  });

  test('a ferret with no project, or Projects off, leaves the project out and the text still reads', async () => {
    expect(named(await places.of(OWNER, { kind: 'item', id: 'A1' }))).toContain('project:garden');
    const lone = new WordPlaces(world({ projectOfFerret: async () => undefined }));
    expect(named(await lone.of(OWNER, { kind: 'item', id: 'A1' }))).toEqual(['item:A1', 'topic:T1']);
    expect(await lone.of(OWNER, { kind: 'ferret', id: 'f-lone' })).toEqual([]);
  });
});

describe('the parts a text belongs to, between its topic and the project', () => {
  const asked: { kind: string; id: string }[] = [];
  const places = new WordPlaces(world(), async thing => {
    asked.push(thing);
    return ['orders', 'stock'];
  });
  const shown = (spaces: readonly { kind: string; id: string }[]) =>
    spaces.map(space => `${space.kind}:${space.id.replaceAll('\u0001', '#')}`);

  test('an item: itself, its topic, each part (the repository first, then the project folder), then the whole project', async () => {
    asked.length = 0;
    expect(shown(await places.of(OWNER, { kind: 'item', id: 'A1' }))).toEqual([
      'item:A1',
      'topic:T1',
      'project:garden|api#orders',
      'project:garden#orders',
      'project:garden|api#stock',
      'project:garden#stock',
      'project:garden|api',
      'project:garden',
    ]);
    expect(asked).toEqual([{ kind: 'item', id: 'A1' }]);
  });

  test('a topic and a task are asked for their own names, and a task with no project and no ferret in one is not asked at all', async () => {
    asked.length = 0;
    expect(shown(await places.of(OWNER, { kind: 'topic', id: 'T1' }))).toEqual([
      'topic:T1',
      'project:garden#orders',
      'project:garden#stock',
      'project:garden',
    ]);
    await places.of(OWNER, { kind: 'task', id: 'K1' });
    await places.of(OWNER, { kind: 'task', id: 'K5' });
    await places.of(OWNER, { kind: 'task', id: 'K6' });
    expect(asked).toEqual([
      { kind: 'topic', id: 'T1' },
      { kind: 'task', id: 'K1' },
    ]);
  });

  test("a ferret's chat and a project are never asked: a ferret has no one part", async () => {
    asked.length = 0;
    await places.of(OWNER, { kind: 'ferret', id: 'f-own' });
    await places.of(OWNER, { kind: 'project', id: 'garden' });
    expect(asked).toEqual([]);
  });

  test('RIGHTS FIRST: a ferret with no right to A1 hears "not there" and the names are never asked', async () => {
    asked.length = 0;
    await expect(places.of({ ferret: 'f-other' }, { kind: 'item', id: 'A1' })).rejects.toBeInstanceOf(NotThere);
    await expect(places.of({ ferret: 'f-other' }, { kind: 'item', id: 'A9' })).rejects.toBeInstanceOf(NotThere);
    await expect(places.of(OWNER, { kind: 'topic', id: 'T9' })).rejects.toBeInstanceOf(NotThere);
    expect(asked).toEqual([]);
    // The owner of the text, and a lead of it, are let in and the names are asked once.
    await places.of({ ferret: 'f-own' }, { kind: 'item', id: 'A1' });
    await places.of({ ferret: 'f-lead' }, { kind: 'item', id: 'A1' });
    expect(asked).toHaveLength(2);
  });

  test('with nobody naming parts the list is what it was', async () => {
    expect(shown(await new WordPlaces(world()).of(OWNER, { kind: 'item', id: 'A1' }))).toEqual([
      'item:A1',
      'topic:T1',
      'project:garden|api',
      'project:garden',
    ]);
  });
});
