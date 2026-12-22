import { describe, expect, test } from 'bun:test';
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

const setup = (initial: readonly ProjectInfo[]) => {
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
  const proof = projectReferenceProof(store, client as never, 'd1');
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
    await settle();
    expect(reads()).toBe(2);
    expect(proof.prove('second', {})?.key).toBe('second');
    first();
    expect(listeners()).toBe(3);
    second();
    expect(listeners()).toBe(0);
    fire(ProjectChanged);
    await settle();
    expect(reads()).toBe(2);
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
