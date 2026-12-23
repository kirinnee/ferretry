import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { FerretHarness } from '../../contract/index.ts';
import { FakeFerrets, ferretId } from '../../contract/testing/index.ts';

const A = ferretId('aa-1');
const HELPER = ferretId('aa-2');
const OTHER = ferretId('bb-1');
const harnessOf = (tag: string) =>
  ({ transcript: { read: async () => [], tag }, transcriptBytes: async () => undefined }) as never as FerretHarness;

const world = () => {
  const fake = new FakeFerrets();
  fake.add({ id: A });
  fake.add({ id: HELPER, parent: A });
  fake.add({ id: OTHER });
  for (const id of [A, HELPER, OTHER]) fake.plantHarness(id, harnessOf(id));
  return fake;
};

describe('FakeFerrets is as strict about an archived ferret as Ferrets is', () => {
  test('archive moves a ferret out of the live list only; get still answers it; harness brings it back', async () => {
    const fake = world();
    fake.archive(A);
    expect(fake.archivedIds()).toEqual([A]);
    expect((await fake.get(A))?.id).toBe(A);
    expect((await fake.list()).map(f => f.id)).toEqual([HELPER, OTHER]);
    expect(await fake.harness(A)).toBeDefined();
    expect(fake.archivedIds()).toEqual([]);
    expect((await fake.get(A))?.id).toBe(A);
  });

  test('reading answers the same transcript and brings nothing back', async () => {
    const fake = world();
    fake.archive(A);
    const read = await fake.reading(A);
    expect(read?.transcript).toBeDefined();
    expect(fake.archivedIds()).toEqual([A]);
    expect((await fake.get(A))?.state).toBe('stopped');
  });

  test('an unknown ferret, or one with no planted harness, reads as nothing', async () => {
    const fake = world();
    expect(await fake.reading(ferretId('nobody'))).toBeUndefined();
    fake.add({ id: ferretId('bare') });
    expect(await fake.reading(ferretId('bare'))).toBeUndefined();
    expect(await fake.harness(ferretId('bare'))).toBeUndefined();
  });

  test('a ferret caller reaches itself and its helpers, archived or not, and nobody else', async () => {
    const fake = world();
    fake.archive(HELPER);
    expect(await fake.reading(HELPER, A)).toBeDefined();
    expect(await fake.reading(A, A)).toBeDefined();
    await expect(fake.reading(OTHER, A)).rejects.toBeInstanceOf(ApiError);
    await expect(fake.harness(OTHER, A)).rejects.toMatchObject({ status: 403 });
    expect(fake.archivedIds()).toEqual([HELPER]);
  });

  test('an archived ferret is always stopped, and a caller can still reach it through the lineage', async () => {
    const fake = world();
    fake.archive(HELPER);
    expect((await fake.get(HELPER))?.state).toBe('stopped');
    expect(fake.mayTouch(A, HELPER)).toBe(true);
    expect(fake.mayTouch(OTHER, HELPER)).toBe(false);
    fake.archive(A);
    expect(fake.mayTouch(A, HELPER)).toBe(true);
  });

  test('resolve finds an archived ferret by id and by name', async () => {
    const fake = world();
    fake.archive(A);
    expect(await fake.resolve(A)).toEqual({ kind: 'ferret', id: A });
    expect(await fake.resolve(`:${A}`)).toEqual({ kind: 'ferret', id: A });
  });

  test('resolve by name: a live ferret wins over an archived one of the same name; two live ones stay ambiguous', async () => {
    const fake = world();
    fake.add({ id: ferretId('old-1'), name: 'twin' });
    fake.archive(ferretId('old-1'));
    expect(await fake.resolve('twin')).toEqual({ kind: 'ferret', id: ferretId('old-1') });
    fake.add({ id: ferretId('new-1'), name: 'twin' });
    expect(await fake.resolve('twin')).toEqual({ kind: 'ferret', id: ferretId('new-1') });
    expect(await fake.resolve('old-1')).toEqual({ kind: 'ferret', id: ferretId('old-1') });
    fake.add({ id: ferretId('new-2'), name: 'twin' });
    expect((await fake.resolve('twin')).kind).toBe('ambiguous');
  });

  test('harness on an unknown ferret answers undefined for a ferret caller too, as the real one does', async () => {
    const fake = world();
    expect(await fake.harness(ferretId('nobody'), A)).toBeUndefined();
  });

  test('add of an archived id takes it out of the archived ones, so a later harness cannot put the old summary back', async () => {
    const fake = world();
    fake.archive(A);
    fake.add({ id: A, name: 'again' });
    expect(fake.archivedIds()).toEqual([]);
    expect((await fake.get(A))?.name).toBe('again');
    await fake.harness(A);
    expect((await fake.get(A))?.name).toBe('again');
  });
});
