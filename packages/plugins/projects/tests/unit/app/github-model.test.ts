import { describe, expect, it } from 'bun:test';
import {
  canUse,
  checkLine,
  choices,
  fallbackRows,
  linkedAfter,
  ownerLines,
  proposalRepos,
  shareLine,
} from '../../../app/features/project-setup/github-model.ts';
import {
  OWNER_MAP_NOT_UNDERSTOOD,
  parseOwnerMapText,
  renderOwnerMapText,
} from '../../../app/features/project-setup/owner-map-api.ts';

const keyed = { id: 'github-1', login: 'octocat', keys: { ssh: {} } };
const bare = { id: 'github-2', login: 'hubot', keys: {} };
const row = (extra: Record<string, unknown> = {}) => ({ owner: 'AtomiCloud', repos: 2, via: 'github-atomi', ...extra });
const lines = (rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  ownerLines({ rows: rows as never, accounts: [keyed, bare], picks: {}, map: {}, ...extra });

describe('the repos the proposal asks about', () => {
  it('takes GitHub repos once each with their nickname, and nothing else', () => {
    const github = (path: string, remote: string, via?: string) => ({
      path,
      remote,
      provider: 'github' as const,
      ...(via === undefined ? {} : { via }),
    });
    expect(
      proposalRepos([
        github('a', 'https://github.com/AtomiCloud/one', 'github-atomi'),
        github('b', 'https://github.com/atomicloud/ONE', 'github-atomi'),
        github('c', 'https://github.com/Other/two'),
        { path: 'd', remote: 'https://git.example.com/x/y' },
        { path: 'e' },
        github('f', 'https://github.com/bad owner/x'),
      ]),
    ).toEqual([
      { owner: 'AtomiCloud', name: 'one', alias: 'github-atomi' },
      { owner: 'Other', name: 'two' },
    ]);
  });
});

describe('the line each owner reads as', () => {
  it('is ready for a connected account with a key, and needs a key for one without', () => {
    expect(lines([row({ accountId: 'github-1' })])[0]?.state).toEqual({ kind: 'ready', account: keyed });
    expect(lines([row({ accountId: 'github-2' })])[0]?.state).toEqual({ kind: 'needs-key', account: bare });
  });
  it('asks to connect as the named login when that account is not connected, and to pick when nobody is named', () => {
    expect(lines([row({ login: 'adelphi-liong' })])[0]?.state).toEqual({ kind: 'connect', login: 'adelphi-liong' });
    expect(lines([row()])[0]?.state).toEqual({ kind: 'pick' });
  });
  it('finds a connected account by its login, without case, when the proposal named only the login', () => {
    expect(lines([row({ login: 'OctoCat' })])[0]?.state).toEqual({ kind: 'ready', account: keyed });
  });
  it('lets a pick win over the proposal, and the proposal over what the map already says', () => {
    expect(lines([row({ accountId: 'github-1' })], { picks: { atomicloud: 'github-2' } })[0]?.state.kind).toBe(
      'needs-key',
    );
    expect(lines([row()], { map: { AtomiCloud: 'github-1' } })[0]?.state.kind).toBe('ready');
    expect(lines([row({ accountId: 'github-2' })], { map: { AtomiCloud: 'github-1' } })[0]?.state.kind).toBe(
      'needs-key',
    );
  });
  it('treats an account that is gone as nobody', () => {
    expect(lines([row({ accountId: 'github-9' })])[0]?.state).toEqual({ kind: 'pick' });
  });
  it('carries the host’s problem in its own words', () => {
    expect(lines([row({ problem: { code: 'denied', message: 'GitHub denied the key' } })])[0]?.problem).toBe(
      'GitHub denied the key',
    );
  });
});

describe('what "Use these" does', () => {
  it('is for when every owner has an account', () => {
    expect(canUse(lines([row({ accountId: 'github-1' }), row({ owner: 'B', accountId: 'github-2' })]))).toBe(true);
    expect(canUse(lines([row({ accountId: 'github-1' }), row({ owner: 'B' })]))).toBe(false);
    expect(canUse([])).toBe(false);
  });
  it('writes owner → account and links the account with the most repos first', () => {
    const got = choices(
      lines([
        row({ owner: 'Small', repos: 1, accountId: 'github-2' }),
        row({ owner: 'Big', repos: 3, accountId: 'github-1' }),
        row({ owner: 'Also', repos: 1, accountId: 'github-1' }),
      ]),
    );
    expect(got).toEqual({
      owners: { Small: 'github-2', Big: 'github-1', Also: 'github-1' },
      accounts: ['github-1', 'github-2'],
    });
  });
  it('keeps the accounts already linked, in their place', () => {
    expect(linkedAfter(['github-2'], ['github-1', 'github-2'])).toEqual(['github-2', 'github-1']);
    expect(linkedAfter(undefined, ['github-1'])).toEqual(['github-1']);
  });
});

describe('the words', () => {
  it('counts repos', () => {
    expect(shareLine(4, 4)).toBe('4 repos');
    expect(shareLine(1, 1)).toBe('1 repo');
    expect(shareLine(1, 4)).toBe('1 of 4 repos');
  });
  it('says each host’s check', () => {
    expect(checkLine({ alias: 'h', state: 'checking' })).toBe('Checking h…');
    expect(checkLine({ alias: 'h', state: 'done', login: 'octocat' })).toBe('h signs in as @octocat');
    expect(
      checkLine({ alias: 'h', state: 'done', problem: { code: 'x', message: 'the key needs your passphrase' } }),
    ).toBe("Couldn't check h: the key needs your passphrase");
    expect(checkLine({ alias: 'h', state: 'done' })).toBe("Couldn't check h: GitHub did not say who it is.");
  });
  it('falls back to one row per owner and nickname when nothing could be checked', () => {
    expect(
      fallbackRows([
        { owner: 'A', name: '1', alias: 'x' },
        { owner: 'a', name: '2', alias: 'x' },
        { owner: 'A', name: '3' },
      ]),
    ).toEqual([
      { owner: 'A', repos: 2, via: 'x' },
      { owner: 'A', repos: 1, via: 'github.com' },
    ]);
  });
});

describe('the owner map file', () => {
  it('reads plain, quoted and commented entries', () => {
    expect(parseOwnerMapText('')).toEqual({});
    expect(parseOwnerMapText('owners: {}\n')).toEqual({});
    expect(parseOwnerMapText('# mine\nowners:\n  AtomiCloud: github-1 # note\n  "a-b": \'github-2\'\n')).toEqual({
      AtomiCloud: 'github-1',
      'a-b': 'github-2',
    });
  });
  it('refuses what it cannot rewrite without losing it', () => {
    for (const text of [
      'owners: {A: github-1}\n',
      'other:\n  x: y\n',
      'owners:\n  A:\n    - x\n',
      'owners:\n  A: &x github-1\n',
      '  A: github-1\n',
    ])
      expect(() => parseOwnerMapText(text)).toThrow(OWNER_MAP_NOT_UNDERSTOOD);
  });
  it('adds a new owner at the end of owners and changes only the value of one that moved, comments kept', () => {
    expect(renderOwnerMapText({ A: 'github-1' })).toBe('owners:\n  "A": "github-1"\n');
    expect(renderOwnerMapText({ A: 'github-1' }, 'owners: {}\n')).toBe('owners:\n  "A": "github-1"\n');
    const before = '# mine\nowners:\n  atomicloud: github-1 # note\n  Other: github-5\n# end\n';
    expect(renderOwnerMapText({ AtomiCloud: 'github-2', New: 'github-3' }, before)).toBe(
      '# mine\nowners:\n  atomicloud: "github-2" # note\n  Other: github-5\n  "New": "github-3"\n# end\n',
    );
  });
});
