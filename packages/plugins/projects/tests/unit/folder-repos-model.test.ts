import { describe, expect, test } from 'bun:test';
import type { FolderRepo, FolderReposAnswer, ProjectId } from '../../contract/index.ts';
import { planAccount, rowLine, rowState } from '../../app/features/folder-repos/folder-repos-model.ts';

const repo = (name: string, extra: Partial<FolderRepo> = {}): FolderRepo => ({
  path: name,
  name,
  remote: `github.com/anna/${name}`,
  provider: 'github',
  ...extra,
});
const account = (id: string, reach: 'push' | 'read' | 'none' | 'unknown', cause?: 'signed-out' | 'limit') => ({
  id,
  login: id,
  reach,
  ...(cause === undefined ? {} : { cause }),
});
const answer = (repos: FolderRepo[], extra: Partial<FolderReposAnswer> = {}): FolderReposAnswer => ({
  folder: '/home/anna/work/shop',
  repos,
  truncated: false,
  accountsNotAsked: 0,
  ...extra,
});

describe('folder-repos page model', () => {
  test('absent is not asked, empty is no account, hidden says why — never "none"', () => {
    expect(rowState(repo('a'), undefined).kind).toBe('not-asked');
    expect(rowState(repo('a', { accounts: [] }), undefined).kind).toBe('no-accounts');
    expect(rowState(repo('a'), 'no-right').kind).toBe('hidden');
    expect(rowLine(rowState(repo('a'), 'no-right'))).toBe('This device may not see your GitHub accounts.');
  });
  test('push first, a read-only account only when nobody can push, none only when every word is none', () => {
    expect(rowState(repo('a', { accounts: [account('r', 'read'), account('p', 'push')] }), undefined).kind).toBe(
      'push',
    );
    expect(rowState(repo('a', { accounts: [account('r', 'read')] }), undefined).kind).toBe('read-only');
    expect(rowState(repo('a', { accounts: [account('x', 'none'), account('y', 'unknown')] }), undefined).kind).toBe(
      'cannot-say',
    );
    expect(rowState(repo('a', { accounts: [account('x', 'none')] }), undefined).kind).toBe('none');
  });
  test('a repository in another project and one off GitHub are said so and do not count for the account', () => {
    const elsewhere = repo('e', { project: { id: 'p1' as ProjectId, name: 'Shop' } });
    expect(rowLine(rowState(elsewhere, undefined))).toBe('Already in Shop.');
    const off = { path: 'g', name: 'g' } as FolderRepo;
    expect(rowLine(rowState(off, undefined))).toBe('A repository that is not on GitHub.');
    expect(planAccount(answer([elsewhere, off]))).toEqual({ kind: 'none-needed' });
  });
  test('one account that may push to every repository is suggested; else the person picks; none = Connect', () => {
    const a = repo('a', { accounts: [account('u1', 'push'), account('u2', 'push')] });
    const b = repo('b', { accounts: [account('u2', 'push')] });
    expect(planAccount(answer([a, b]))).toEqual({ kind: 'one', id: 'u2', login: 'u2' });
    const c = repo('c', { accounts: [account('u1', 'push')] });
    expect(planAccount(answer([b, c])).kind).toBe('pick');
    expect(planAccount(answer([repo('d', { accounts: [] })]))).toEqual({ kind: 'connect' });
  });
  test('every repository "cannot say" (no net, limit, signed out) is NOT "no account can reach it"', () => {
    const a = repo('a', { accounts: [account('u1', 'unknown', 'limit')] });
    const b = repo('b', { accounts: [account('u1', 'unknown', 'limit')] });
    expect(planAccount(answer([a, b]))).toEqual({ kind: 'cannot-say-now', options: [{ id: 'u1', login: 'u1' }] });
  });

  test('not asked or hidden: no account is suggested', () => {
    expect(planAccount(answer([repo('a')]))).toEqual({ kind: 'none-needed' });
    expect(planAccount(answer([repo('a')], { accountsHidden: 'no-right' }))).toEqual({ kind: 'none-needed' });
  });
});
