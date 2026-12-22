import { describe, expect, test } from 'bun:test';
import { projectEntries, projectReferenceProvider } from '../../../daemon/lib/reference-catalog.ts';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';

const project = (name: string, handle: string | undefined, extra: Record<string, unknown> = {}): ProjectInfo =>
  ProjectInfoSchema.parse({
    id: `00000000-0000-4000-8000-${Math.abs([...name].reduce((sum, ch) => sum * 31 + ch.charCodeAt(0), 7))
      .toString(16)
      .padStart(12, '0')
      .slice(0, 12)}`,
    name,
    ...(handle === undefined ? {} : { handle }),
    path: `/work/${handle ?? name}`,
    source: 'existing-folder',
    createdAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  });

describe('the + menu entries', () => {
  test('the token is the handle, the label the name, the detail the folder', () => {
    expect(projectEntries([project('Ferretry', 'ferretry')])).toEqual([
      { token: 'ferretry', label: 'Ferretry', detail: '/work/ferretry' },
    ]);
  });

  test('the newest activity comes first, an archived project last and marked closed, a project with no handle is left out', () => {
    const entries = projectEntries([
      project('Old', 'old', { archivedAt: '2026-12-02T00:00:00.000Z', lastActivity: '2026-12-20T00:00:00.000Z' }),
      project('Idle', 'idle'),
      project('Busy', 'busy', { lastActivity: '2026-12-15T00:00:00.000Z' }),
      project('Bare', undefined),
    ]);
    expect(entries.map(entry => entry.token)).toEqual(['busy', 'idle', 'old']);
    expect(entries.map(entry => 'closed' in entry)).toEqual([false, false, true]);
  });

  test('old handles are other words a row is found by, at most four', () => {
    const [entry] = projectEntries([project('New', 'new', { aliases: ['a', 'b', 'c', 'd', 'e'] })]);
    expect(entry?.aliases).toEqual(['a', 'b', 'c', 'd']);
  });

  test('a long name or folder is cut, never refused, and ties are told apart by handle', () => {
    const [entry] = projectEntries([project('N'.repeat(400), 'long', { path: `/${'p'.repeat(700)}` })]);
    expect(entry?.label).toHaveLength(256);
    expect(entry?.detail).toHaveLength(512);
    const same = projectEntries([project('B', 'bee'), project('A', 'ant')]);
    expect(same.map(each => each.token)).toEqual(['ant', 'bee']);
  });

  test('the provider reads the list when asked', async () => {
    const provider = projectReferenceProvider(async () => [project('Ferretry', 'ferretry')]);
    expect(await provider.entries({} as never)).toHaveLength(1);
  });
});
