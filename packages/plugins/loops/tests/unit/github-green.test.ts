/** A commit a loop passed is merged by a ferret only when GitHub's own checks are green on it: everything else, unread included, is no. */
import { describe, expect, it } from 'bun:test';
import type { ChecksRead, RequiredChecks } from '@ferretry/plugin-pulls/contract';
import { greenOnGitHub } from '../../daemon/lib/rounds/github-green.ts';

const HEAD = 'a'.repeat(40);
const PULL = { repo: 'acme/app', base: 'main' };
type Status = 'pass' | 'fail' | 'pending';
const read = (checks: Readonly<Record<string, Status>>, sha = HEAD): ChecksRead => ({
  kind: 'read',
  checks: Object.entries(checks).map(([name, status]) => ({ name, sha, status })) as never,
});
const needs = (...names: string[]): RequiredChecks => ({ kind: 'required', names });
const FREE: RequiredChecks = { kind: 'unprotected' };

const ask = async (
  checks: ChecksRead,
  required: RequiredChecks = FREE,
  over: { readonly pull?: { readonly repo: string; readonly base?: string }; readonly named?: readonly string[] } = {},
) => {
  const seen: unknown[] = [];
  const green = await greenOnGitHub(
    {
      checksOn: async (...args) => {
        seen.push(args);
        return checks;
      },
      required: async (...args) => {
        seen.push(args);
        return required;
      },
    },
    { project: 'app', head: HEAD, pull: 'pull' in over ? over.pull : PULL, named: over.named ?? ['lint'] },
  );
  return { green, seen };
};

describe("GitHub's checks on the commit of a merge", () => {
  it('are green when all that ran passed and every named and required one is among them, asked where the merge goes', async () => {
    const { green, seen } = await ask(read({ lint: 'pass', unit: 'pass' }), needs('unit'));
    expect(green).toBe(true);
    expect(seen).toEqual([
      ['app', { owner: 'acme', name: 'app' }, 'main'],
      ['app', { owner: 'acme', name: 'app' }, HEAD],
    ]);
  });

  it('are green in a repository that runs none, when the plan names none', async () => {
    expect((await ask(read({}), FREE, { named: [] })).green).toBe(true);
  });

  it.each([
    ['one failed, though nobody requires it', read({ lint: 'pass', slow: 'fail' }), FREE],
    ['one still runs', read({ lint: 'pass', unit: 'pending' }), FREE],
    ['the one the plan names has not reported: right after the push', read({}), FREE],
    ['one the branch requires has not reported', read({ lint: 'pass' }), needs('unit')],
    ['they are of another commit', read({ lint: 'pass' }, 'b'.repeat(40)), FREE],
    ['they cannot be read', { kind: 'unknown', why: 'no answer' }, FREE],
    ['nobody can say what the branch requires', read({ lint: 'pass' }), { kind: 'unknown', why: 'no answer' }],
  ] as [string, ChecksRead, RequiredChecks][])('are not green when %s', async (_why, checks, required) => {
    expect((await ask(checks, required)).green).toBe(false);
  });

  it('go by the plan and by all that ran where the account may not read what the branch requires', async () => {
    const hidden: RequiredChecks = { kind: 'unreadable', why: 'forbidden' };
    expect((await ask(read({ lint: 'pass' }), hidden)).green).toBe(true);
    expect((await ask(read({ lint: 'pending' }), hidden)).green).toBe(false);
  });

  it.each([
    ['no pull request', undefined],
    ['no target branch', { repo: 'acme/app' }],
    ['no repository name', { repo: 'app', base: 'main' }],
  ])('are not asked and not green with %s', async (_what, pull) => {
    const { green, seen } = await ask(read({ lint: 'pass' }), FREE, { pull: pull as never });
    expect(green).toBe(false);
    expect(seen).toEqual([]);
  });
});
