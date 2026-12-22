import { describe, expect, test } from 'bun:test';
import { installManualClock } from '@ferretry/app/testing';
import { ProjectChanged, type ProjectInfo, ProjectRegistered } from '../../../contract/index.ts';
import { projectReferenceProof } from '../../../app/lib/project-reference-proof.ts';
import { ProjectsStore } from '../../../app/lib/projects-store.ts';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const row = (id: string, name: string, handle: string | undefined, extra: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({
    id,
    name,
    ...(handle === undefined ? {} : { handle }),
    path: `/work/${name}`,
    source: 'existing-folder',
    createdAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  }) as ProjectInfo;

const setup = (initial: readonly ProjectInfo[], quietMs = 0) => {
  let rows = initial;
  let reads = 0;
  const handlers = new Map<unknown, Set<() => void>>();
  const store = new ProjectsStore({
    projects: async () => {
      reads += 1;
      return rows;
    },
  });
  const client = {
    call: async () => undefined,
    subscribe: (event: unknown, handler: () => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
      return () => set.delete(handler);
    },
  };
  const proof = projectReferenceProof(store, client as never, 'd1', quietMs);
  return {
    proof,
    store,
    reads: () => reads,
    set: (next: readonly ProjectInfo[]) => {
      rows = next;
    },
    fire: (event: unknown) => {
      for (const handler of handlers.get(event) ?? []) handler();
    },
    listeners: () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0),
  };
};
/** The pause after which a burst of events is read once (the proof is built with a quiet time of 0 here). */
const quiet = async () => {
  await new Promise(resolve => setTimeout(resolve, 5));
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe('the project proof (conversation.reference-proof.project)', () => {
  test('is machine-wide, and proves nothing before the list is read', () => {
    const { proof } = setup([row(ID_A, 'Ferretry', 'ferretry')]);
    expect(proof.scope).toBe('machine');
    expect(proof.prove('ferretry', {})).toBeUndefined();
  });

  test('proves a handle in any case, to the canonical handle, with the address built from the id', async () => {
    const { proof } = setup([row(ID_A, 'Ferretry', 'ferretry')]);
    proof.watch({});
    await settle();
    expect(proof.prove('FerRetry', {})).toEqual({ key: 'ferretry', title: 'Ferretry', state: 'open' });
    expect(proof.href?.('ferretry', {})).toBe(`/d/d1/projects/${ID_A}`);
    expect(proof.prove('nothing', {})).toBeUndefined();
    expect(proof.href?.('nothing', {})).toBeUndefined();
  });

  test('an old alias proves to the CURRENT handle (the text stays as written)', async () => {
    const { proof } = setup([row(ID_A, 'New Name', 'new-name', { aliases: ['old-name'] })]);
    proof.watch({});
    await settle();
    expect(proof.prove('old-name', {})?.key).toBe('new-name');
    expect(proof.href?.('old-name', {})).toBe(`/d/d1/projects/${ID_A}`);
  });

  test('a handle is never shadowed by another project’s alias', async () => {
    const { proof } = setup([row(ID_A, 'Other', 'other', { aliases: ['mine'] }), row(ID_B, 'Mine', 'mine')]);
    proof.watch({});
    await settle();
    expect(proof.prove('mine', {})?.key).toBe('mine');
    expect(proof.href?.('mine', {})).toBe(`/d/d1/projects/${ID_B}`);
  });

  test('an archived project is proved as archived, so it links and says so', async () => {
    const { proof } = setup([row(ID_A, 'Shelved', 'shelved', { archivedAt: '2026-12-10T00:00:00.000Z' as never })]);
    proof.watch({});
    await settle();
    expect(proof.prove('shelved', {})?.state).toBe('archived');
  });

  test('a record without a handle (not yet made) proves nothing, and a deleted project is simply not there', async () => {
    const { proof, set, store } = setup([row(ID_A, 'Old Record', undefined), row(ID_B, 'Ferretry', 'ferretry')]);
    proof.watch({});
    await settle();
    expect(proof.prove('old-record', {})).toBeUndefined();
    expect(proof.prove('ferretry', {})?.key).toBe('ferretry');
    set([row(ID_A, 'Old Record', 'old-record')]);
    await store.refresh();
    expect(proof.prove('ferretry', {})).toBeUndefined();
    expect(proof.prove('old-record', {})?.key).toBe('old-record');
  });

  test('ONE read for many readers, and the events re-read only while someone watches', async () => {
    const { proof, reads, fire, listeners, set } = setup([row(ID_A, 'Ferretry', 'ferretry')]);
    const first = proof.watch({});
    const second = proof.watch({});
    await settle();
    expect(reads()).toBe(1);
    expect(listeners()).toBe(3);
    set([row(ID_A, 'Ferretry', 'ferretry'), row(ID_B, 'Second', 'second')]);
    fire(ProjectRegistered);
    await quiet();
    expect(reads()).toBe(2);
    expect(proof.prove('second', {})?.key).toBe('second');
    first();
    expect(listeners()).toBe(3);
    second();
    expect(listeners()).toBe(0);
    fire(ProjectChanged);
    await quiet();
    expect(reads()).toBe(2);
  });

  test('a burst of events is ONE read, after it goes quiet', async () => {
    const { proof, reads, fire } = setup([row(ID_A, 'Ferretry', 'ferretry')]);
    proof.watch({});
    await settle();
    expect(reads()).toBe(1);
    for (const event of [ProjectChanged, ProjectChanged, ProjectRegistered, ProjectChanged, ProjectChanged])
      fire(event);
    await quiet();
    expect(reads()).toBe(2);
  });

  test('a steady stream of events is still read: the gathering is not pushed back, and the last event is read too', async () => {
    const clock = installManualClock();
    try {
      const made = setup([row(ID_A, 'Ferretry', 'ferretry')], 200);
      made.proof.watch({});
      await settle();
      const first = made.reads();
      made.fire(ProjectChanged); // t = 0: starts the gathering that ends at t = 200
      clock.advance(100);
      made.fire(ProjectChanged); // t = 100: inside it, not a new gathering and not a push back
      clock.advance(100); // t = 200: the gathering ends
      await settle();
      expect(made.reads()).toBe(first + 1);
      clock.advance(50);
      made.fire(ProjectChanged); // t = 250: after a read, so it is followed by one
      clock.advance(200);
      await settle();
      expect(made.reads()).toBe(first + 2);
    } finally {
      clock.restore();
    }
  });

  describe('listeners are told only when an answer a mark can give changed', () => {
    const listened = async (initial: readonly ProjectInfo[]) => {
      const made = setup(initial);
      made.proof.watch({});
      await settle();
      let told = 0;
      made.proof.subscribe(() => {
        told += 1;
      });
      return { ...made, told: () => told };
    };

    test('the same list read again is no notice, a new object or not', async () => {
      const { store, set, told } = await listened([row(ID_A, 'Ferretry', 'ferretry')]);
      await store.refresh();
      set([row(ID_A, 'Ferretry', 'ferretry')]);
      await store.refresh();
      expect(told()).toBe(0);
    });

    test('a change a link cannot show (the folder) is no notice either', async () => {
      const { store, set, told } = await listened([row(ID_A, 'Ferretry', 'ferretry')]);
      set([row(ID_A, 'Ferretry', 'ferretry', { path: '/elsewhere/ferretry' })]);
      await store.refresh();
      expect(told()).toBe(0);
    });

    test('a rename is ONE notice, and so are an archive, a new project and a removed one', async () => {
      const { store, set, told } = await listened([row(ID_A, 'Ferretry', 'ferretry')]);
      set([row(ID_A, 'Ferretry 2', 'ferretry-2', { aliases: ['ferretry'] })]);
      await store.refresh();
      expect(told()).toBe(1);
      set([
        row(ID_A, 'Ferretry 2', 'ferretry-2', {
          aliases: ['ferretry'],
          archivedAt: '2026-12-10T00:00:00.000Z' as never,
        }),
      ]);
      await store.refresh();
      expect(told()).toBe(2);
      set([
        row(ID_A, 'Ferretry 2', 'ferretry-2', {
          aliases: ['ferretry'],
          archivedAt: '2026-12-10T00:00:00.000Z' as never,
        }),
        row(ID_B, 'B', 'b'),
      ]);
      await store.refresh();
      expect(told()).toBe(3);
      set([row(ID_B, 'B', 'b')]);
      await store.refresh();
      expect(told()).toBe(4);
    });

    test('a proof asked BETWEEN the store changing and our listener hearing of it does not swallow the notice', async () => {
      const { store, set, proof } = setup([row(ID_A, 'Ferretry', 'ferretry')]);
      proof.watch({});
      await settle();
      // An earlier listener of the same store (a render, another reader) asks the proof first: it is subscribed BEFORE the proof's own.
      store.subscribe(() => {
        proof.prove('ferretry', {});
      });
      let heard = 0;
      proof.subscribe(() => {
        heard += 1;
      });
      set([row(ID_A, 'Ferretry 2', 'ferretry-2', { aliases: ['ferretry'] })]);
      await store.refresh();
      expect(heard).toBe(1);
    });

    test('a listener that leaves hears nothing more, and the last one leaving lets go of the store', async () => {
      const { proof, store, set } = setup([row(ID_A, 'Ferretry', 'ferretry')]);
      proof.watch({});
      await settle();
      let first = 0;
      let second = 0;
      const stopFirst = proof.subscribe(() => {
        first += 1;
      });
      const stopSecond = proof.subscribe(() => {
        second += 1;
      });
      stopFirst();
      set([row(ID_A, 'Ferretry 2', 'ferretry-2', { aliases: ['ferretry'] })]);
      await store.refresh();
      expect([first, second]).toEqual([0, 1]);
      stopSecond();
      set([row(ID_A, 'Ferretry 3', 'ferretry-3', { aliases: ['ferretry-2', 'ferretry'] })]);
      await store.refresh();
      expect([first, second]).toEqual([0, 1]);
      // Subscribing again hears of changes from here on (it starts from what is true now).
      let third = 0;
      proof.subscribe(() => {
        third += 1;
      });
      set([row(ID_A, 'Ferretry 4', 'ferretry-4', { aliases: ['ferretry-3', 'ferretry-2'] })]);
      await store.refresh();
      expect(third).toBe(1);
    });

    test('the first read (nothing, then the list) is one notice, not one per store tick', async () => {
      const made = setup([row(ID_A, 'Ferretry', 'ferretry')]);
      let told = 0;
      made.proof.subscribe(() => {
        told += 1;
      });
      made.proof.watch({});
      await settle();
      expect(told).toBe(1);
    });
  });

  test('a refused list proves nothing and says nothing', async () => {
    const store = new ProjectsStore({
      projects: async () => {
        throw new Error('not allowed');
      },
    });
    const proof = projectReferenceProof(store, { call: async () => undefined } as never, 'd1');
    proof.watch({});
    await settle();
    expect(proof.prove('ferretry', {})).toBeUndefined();
    expect(proof.href?.('ferretry', {})).toBeUndefined();
  });
});
