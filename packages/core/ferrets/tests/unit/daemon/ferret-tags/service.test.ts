import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { FerretTagsDocument } from '../../../../contract/index.ts';
import {
  FerretTagError,
  type FerretTagRepository,
  FerretTagService,
} from '../../../../daemon/lib/ferret-tags/index.ts';
import type { SerialExecutor } from '../../../../daemon/lib/ports.ts';

const AT = '2026-12-29T20:00:00.000Z' as Instant;
const LATER = '2026-12-29T21:00:00.000Z' as Instant;
const HOST = { by: 'host' } as const;
const PHONE = { by: 'device', device: 'phone' } as const;
const AGENT = { by: 'agent', ferret: 'f1' } as const;

const inline: SerialExecutor = {
  run: async (_key, work) => await work(),
  runExclusive: async work => await work(),
};

class MemoryTags implements FerretTagRepository {
  saves = 0;
  broken = false;
  constructor(public document: FerretTagsDocument = { ferrets: {} }) {}
  async load(): Promise<FerretTagsDocument> {
    if (this.broken) throw new Error('unreadable');
    return this.document;
  }
  async save(document: FerretTagsDocument): Promise<void> {
    this.document = document;
    this.saves += 1;
  }
}

const fixture = (document?: FerretTagsDocument, deleted: readonly string[] = []) => {
  const repository = new MemoryTags(document);
  const clock = { at: AT };
  const service = new FerretTagService(repository, { now: () => clock.at }, inline, id => deleted.includes(id));
  const read = async (id = 'f1') => (await service.marks()).get(id);
  return { repository, service, clock, read };
};

const refusal = async (work: Promise<unknown>): Promise<string> => {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(FerretTagError);
  return (error as FerretTagError).code;
};

describe('the tags of a ferret', () => {
  test('are kept in the order they were set, and say which of them an agent set', async () => {
    const { service, read } = fixture();
    await service.change('f1', { add: ['garden'] }, PHONE);
    await service.change('f1', { add: ['night'] }, AGENT);
    expect(await read()).toEqual({ tags: ['garden', 'night'], tagsByAgents: ['night'] });
    expect(await read('f2')).toBeUndefined();
  });

  test('remember who set each: the host, which device, or which ferret', async () => {
    const { service, repository } = fixture();
    await service.change('f1', { add: ['a'] }, HOST);
    await service.change('f1', { add: ['b'] }, PHONE);
    await service.change('f1', { add: ['c'] }, AGENT);
    expect(repository.document.ferrets.f1).toEqual([
      { tag: 'a', at: AT, by: 'host' },
      { tag: 'b', at: AT, by: 'device', device: 'phone' },
      { tag: 'c', at: AT, by: 'agent', ferret: 'f1' },
    ]);
  });

  test('a word an agent set is the person’s once a person sets it; the other way round nothing changes', async () => {
    const { service, repository, clock, read } = fixture();
    await service.change('f1', { add: ['garden'] }, AGENT);
    clock.at = LATER;
    await service.change('f1', { add: ['garden'] }, PHONE);
    expect(repository.document.ferrets.f1).toEqual([{ tag: 'garden', at: LATER, by: 'device', device: 'phone' }]);
    await service.change('f1', { add: ['garden'] }, AGENT);
    expect(repository.saves).toBe(2);
    expect(await read()).toEqual({ tags: ['garden'] });
  });

  test('an agent cannot take a person’s tag away, and the rest of that change is not done either', async () => {
    const { service, repository, read } = fixture();
    await service.change('f1', { add: ['garden'] }, HOST);
    await service.change('f1', { add: ['night'] }, AGENT);
    expect(await refusal(service.change('f1', { add: ['new'], remove: ['night', 'garden'] }, AGENT))).toBe('owner');
    expect((await read())?.tags).toEqual(['garden', 'night']);
    expect(repository.saves).toBe(2);
    await service.change('f1', { remove: ['night'] }, AGENT);
    expect(await read()).toEqual({ tags: ['garden'] });
  });

  test('a person takes any tag away; the last one leaves no entry', async () => {
    const { service, repository, read } = fixture();
    await service.change('f1', { add: ['night'] }, AGENT);
    await service.change('f1', { remove: ['night'] }, PHONE);
    expect(await read()).toBeUndefined();
    expect(repository.document).toEqual({ ferrets: {} });
  });

  test('at most eight on one ferret: a ninth is refused, and one taken away in the same change makes room', async () => {
    const { service, read } = fixture();
    await service.change('f1', { add: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }, HOST);
    expect(await refusal(service.change('f1', { add: ['i'] }, HOST))).toBe('full');
    await service.change('f1', { add: ['i'], remove: ['a'] }, HOST);
    expect((await read())?.tags).toEqual(['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  });

  test('a change that changes nothing writes nothing', async () => {
    const { service, repository } = fixture();
    await service.change('f1', { remove: ['garden'] }, HOST);
    await service.change('f1', { add: ['garden', 'garden'] }, HOST);
    await service.change('f1', { add: ['garden'] }, HOST);
    expect(repository.saves).toBe(1);
    expect(repository.document.ferrets.f1).toHaveLength(1);
  });

  test('a file that cannot be read shows no tags, and is never written over', async () => {
    const { service, repository } = fixture({ ferrets: { f2: [{ tag: 'shop', at: AT, by: 'host' }] } });
    repository.broken = true;
    expect((await service.marks()).size).toBe(0);
    expect(await refusal(service.change('f1', { add: ['garden'] }, HOST))).toBe('unreadable');
    expect(repository.saves).toBe(0);
    repository.broken = false;
    expect((await service.marks()).get('f2')).toEqual({ tags: ['shop'] });
  });

  test('the entry of a deleted ferret goes with the next change of any other', async () => {
    const one = [{ tag: 'shop', at: AT, by: 'host' as const }];
    const { service, repository } = fixture({ ferrets: { gone: one, stays: one } }, ['gone']);
    await service.change('f1', { add: ['garden'] }, HOST);
    expect(Object.keys(repository.document.ferrets)).toEqual(['stays', 'f1']);
  });

  test('what is read is the same object until the file moves', async () => {
    const { service, read } = fixture();
    await service.change('f1', { add: ['garden'] }, HOST);
    expect(await read()).toBe(await read());
  });
});

describe('the tags people set, asked without waiting', () => {
  const garden = (setter: Parameters<FerretTagService['change']>[2]) =>
    ({ ferrets: { f1: [{ tag: 'garden', at: AT, ...setter }] } }) as FerretTagsDocument;

  test('are none before the first read, then who set each, and never one an agent set', async () => {
    const { service } = fixture(garden(HOST));
    expect(service.byPeople('f1')).toEqual([]);
    await service.marks();
    expect(service.byPeople('f1')).toEqual([{ tag: 'garden' }]);
    await service.change('f1', { add: ['night'] }, AGENT);
    await service.change('f1', { add: ['kitchen'] }, PHONE);
    expect(service.byPeople('f1')).toEqual([{ tag: 'garden' }, { tag: 'kitchen', device: 'phone' }]);
    for (const other of ['f2', 'constructor', '__proto__']) expect(service.byPeople(other)).toEqual([]);
  });

  test('are gone the moment a tag is taken away, and none while the file cannot be read or a write failed', async () => {
    const { service, repository } = fixture(garden(HOST));
    await service.marks();
    await service.change('f1', { remove: ['garden'] }, HOST);
    expect(service.byPeople('f1')).toEqual([]);

    await service.change('f1', { add: ['garden'] }, HOST);
    repository.broken = true;
    await service.marks();
    expect(service.byPeople('f1')).toEqual([]);

    repository.broken = false;
    await service.marks();
    repository.save = async () => {
      throw new Error('disk full');
    };
    await service.change('f1', { add: ['night'] }, HOST).catch(() => undefined);
    expect(service.byPeople('f1')).toEqual([]);
  });

  test('a read that a change overtook does not bring back the tag that was taken away', async () => {
    const { service, repository } = fixture(garden(HOST));
    await service.marks();
    const old = repository.document;
    const answer = Promise.withResolvers<FerretTagsDocument>();
    const plain = repository.load.bind(repository);
    repository.load = async () => await answer.promise;
    const slow = service.marks();
    repository.load = plain;
    await service.change('f1', { remove: ['garden'] }, HOST);
    answer.resolve(old);
    await slow;
    expect(service.byPeople('f1')).toEqual([]);
  });
});
