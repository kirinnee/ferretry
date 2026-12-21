import { expect, test } from 'bun:test';
import { ProjectToolsFileSchema, pinLoosens, type ProjectToolsFile } from '../../contract/index.ts';
import { NOW } from './support.ts';
const old = { tools: { aws: { installs: { work: { secrets: {}, signIn: 'ok' as const, addedAt: NOW } } } } };
const version = (revision: string) => ({ tools: { aws: { ...old.tools.aws, packageRevision: revision } } });
test('old and converted project files need no package revision and read unchanged', () => {
  expect(ProjectToolsFileSchema.parse(old)).toEqual(old);
  expect(pinLoosens(undefined, old)).toEqual([]);
  expect(pinLoosens(old, structuredClone(old))).toEqual([]);
});
test('selecting, changing or deleting a package revision by a ferret is held like a changed program', () => {
  const first = version('a'.repeat(64));
  const second = version('b'.repeat(64));
  for (const [before, after] of [
    [old, first],
    [first, second],
    [first, old],
  ] as [ProjectToolsFile, ProjectToolsFile][])
    expect(pinLoosens(before, after)).toEqual(['aws would use a different package in this project']);
  expect(ProjectToolsFileSchema.safeParse(version('../other')).success).toBe(false);
  expect(pinLoosens(first, structuredClone(first))).toEqual([]);
});
