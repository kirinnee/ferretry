import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { type FerretTagsDocument, FerretTagsFile } from '../../../../contract/index.ts';
import { StateFerretTagRepository } from '../../../../daemon/adapters/ferret-tags/index.ts';

const DOCUMENT: FerretTagsDocument = {
  ferrets: { f1: [{ tag: 'garden', at: '2026-12-29T20:00:00.000Z' as Instant, by: 'host' }] },
};

const fixture = () => {
  const folder = new MemoryStateFolder();
  return { folder, repository: new StateFerretTagRepository(folder.port([FerretTagsFile]), FerretTagsFile) };
};

describe('state/ferrets/tags.json', () => {
  test('is no tags while it is not there', async () => {
    expect(await fixture().repository.load()).toEqual({ ferrets: {} });
  });

  test('gives back what was saved, the same object while nothing moved', async () => {
    const { repository } = fixture();
    await repository.save(DOCUMENT);
    const read = await repository.load();
    expect(read).toEqual(DOCUMENT);
    expect(await repository.load()).toBe(read);
  });

  test('rejects when it is there and cannot be read, and reads again once it is mended', async () => {
    const { folder, repository } = fixture();
    folder.plant(FerretTagsFile, '{ not json');
    await expect(repository.load()).rejects.toThrow('the tags file cannot be read');
    folder.plant(FerretTagsFile, JSON.stringify({ format: 1, ...DOCUMENT }));
    expect(await repository.load()).toEqual(DOCUMENT);
  });
});
