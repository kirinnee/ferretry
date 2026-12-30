/** The Git accounts of a project as a settings ask sees them: names in, names out, and the one write. Made-up names only. */
import { describe, expect, test } from 'bun:test';
import type { ProjectInfo, ProjectsApi } from '@ferretry/plugin-projects/contract';
import { accountName, projectAskList } from '../../daemon/features/ask-list/index.ts';

const GARDEN = '11111111-1111-4111-8111-111111111111';
const ACCOUNTS = [
  { id: 'a1', login: 'acorn-bot', host: 'github.com' },
  { id: 'a2', login: 'birch-team', host: 'github.com' },
  { id: 'a3', login: 'acorn-bot', host: 'git.example.test' },
] as const;

const world = (accounts: readonly string[] = ['a1', 'gone']) => {
  const set: (readonly string[])[] = [];
  let project = {
    id: GARDEN,
    name: 'Garden',
    handle: 'garden',
    path: '/work/garden',
    accounts,
  } as unknown as ProjectInfo;
  const projects = {
    find: async (id: string) => (id === GARDEN ? project : undefined),
    // As the registry does: the compare with `was` and the write are one step.
    setAccounts: async (_id: string, next: readonly string[], was?: readonly string[]) => {
      if (was !== undefined && JSON.stringify(project.accounts ?? []) !== JSON.stringify(was))
        return {
          ok: false,
          error: { code: 'changed', message: 'the Git accounts of this project changed since they were shown' },
        };
      set.push(next);
      project = { ...project, accounts: next } as ProjectInfo;
      return { ok: true, value: project };
    },
  } as unknown as ProjectsApi;
  const side = projectAskList({ projects: () => projects, accounts: async () => ACCOUNTS });
  return { side, set };
};

describe('the Git accounts of a project, by names', () => {
  test('read: the accounts by name beside their refs; a link to a gone account is said so, never by its id', async () => {
    expect(await world().side.read(GARDEN)).toEqual({
      names: ['acorn-bot', 'an account that is gone'],
      refs: ['a1', 'gone'],
    });
    expect(await world().side.read('22222222-2222-4222-8222-222222222222')).toBeUndefined();
  });

  test('after: names (any case) and ids resolve in order, once each; the host tells two of one login apart', async () => {
    const { side } = world();
    expect(await side.after(GARDEN, ['Birch-Team', 'a1', 'acorn-bot on git.example.test', 'birch-team'])).toEqual({
      ok: true,
      names: ['birch-team', 'acorn-bot', 'acorn-bot on git.example.test'],
      refs: ['a2', 'a1', 'a3'],
    });
    expect(accountName(ACCOUNTS[2])).toBe('acorn-bot on git.example.test');
  });

  test('after: an unknown, an ambiguous and an overlong list are refused in a sentence, and nothing is written', async () => {
    const { side, set } = world();
    expect(await side.after(GARDEN, ['nobody'])).toEqual({
      ok: false,
      sentence: 'there is no Git account called "nobody"',
    });
    expect(await side.after(GARDEN, ['ACORN-BOT'])).toMatchObject({ ok: false });
    expect(
      await side.after(
        GARDEN,
        Array.from({ length: 40 }, (_, at) => `x${String(at)}`),
      ),
    ).toMatchObject({ ok: false });
    expect(await side.after('22222222-2222-4222-8222-222222222222', ['a1'])).toEqual({
      ok: false,
      sentence: 'there is no such project',
    });
    expect(set).toEqual([]);
  });

  test('write: puts the refs in through the registry only if the list still stands as shown; Projects off says so', async () => {
    const { side, set } = world();
    expect(await side.write(GARDEN, ['a2'], ['a1', 'gone'])).toEqual({ ok: true });
    expect(set).toEqual([['a2']]);
    // The list moved since the person was shown it (a second yes in the same second): nothing is written, and the sentence says so.
    expect(await side.write(GARDEN, ['a3'], ['a1', 'gone'])).toMatchObject({ ok: false });
    expect(set).toEqual([['a2']]);
    const off = projectAskList({ projects: () => undefined, accounts: async () => ACCOUNTS });
    expect(await off.write(GARDEN, ['a2'], ['a1', 'gone'])).toEqual({
      ok: false,
      sentence: 'Projects is off, so nothing was linked',
    });
    expect(await off.read(GARDEN)).toBeUndefined();
  });
});
