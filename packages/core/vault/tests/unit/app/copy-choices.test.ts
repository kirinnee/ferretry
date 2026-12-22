/**
 * WHAT THE PERSON TICKS: the rows with what each says, "select all" over what the search shows, the 2FA tick that exists only while
 * a ticked account has a seed, and the wire's own request that comes out of it.
 */
import { describe, expect, it } from 'bun:test';
import {
  accountChoices,
  askOf,
  NO_TICKS,
  secretChoices,
  selectAllAccounts,
  selectAllSecrets,
  seedsGo,
  seedsOffered,
  SIGN_IN_WHY,
  tickAccount,
  tickSecret,
  visibleAccounts,
  visibleSecrets,
} from '../../../app/features/copy/copy-choices.ts';
import type { SecretList } from '../../../contract/index.ts';

const SIGN_IN = 'MCP_GITHUB_0123456789ABCDEF_ACCESS';
const stamp = { createdAt: '2026-08-01T10:00:00.000Z', updatedAt: '2026-08-05T10:00:00.000Z' };
const list = (...names: string[]): SecretList =>
  ({
    v: 1,
    health: 'ready',
    secrets: names.map(name => ({ name, ...stamp })),
    references: [],
  }) as unknown as SecretList;

const rows = accountChoices([
  { id: 'GITHUB', title: 'GitHub · kirin', seed: true },
  { id: 'GOOGLE', title: 'Google · kirin', seed: false },
  { id: 'DEPLOY', title: 'Deploy key', seed: false, blocked: 'ssh-key' },
  { id: 'github-octo', title: 'GitHub · octo', seed: false, blocked: 'git-account' },
]);

describe('the secrets', () => {
  it('marks what the other machine holds, and says when that is not known', () => {
    expect(secretChoices(list('A_KEY', 'B_KEY'), ['A_KEY']).map(r => [r.name, r.presence])).toEqual([
      ['A_KEY', 'there'],
      ['B_KEY', 'not-there'],
    ]);
    expect(secretChoices(list('A_KEY'), undefined)[0]?.presence).toBe('unknown');
  });

  it('lists a sign-in with its reason and never lets it be ticked or named', () => {
    const choices = secretChoices(list('A_KEY', SIGN_IN), []);
    expect(choices.find(r => r.name === SIGN_IN)?.blocked).toBe(SIGN_IN_WHY);
    const ticks = tickSecret(tickSecret(NO_TICKS, 'A_KEY', true), SIGN_IN, true);
    expect('ask' in askOf(choices, [], ticks) && askOf(choices, [], ticks)).toMatchObject({
      ask: { names: ['A_KEY'] },
    });
  });

  it('leaves out a project’s or a ferret’s secret: a copy carries the machine’s own', () => {
    const scoped = {
      ...list('A_KEY'),
      secrets: [
        { name: 'P_KEY', scope: 'project', scopeId: 'x', ...stamp },
        { name: 'A_KEY', ...stamp },
      ],
    };
    expect(secretChoices(scoped as unknown as SecretList, []).map(r => r.name)).toEqual(['A_KEY']);
  });

  it('searches by name, and "select all" takes what the search shows, then lets go of it', () => {
    const choices = secretChoices(list('API_KEY', 'DB_KEY', 'DB_PASSWORD', SIGN_IN), []);
    const shown = visibleSecrets(choices, 'db_');
    expect(shown.map(r => r.name)).toEqual(['DB_KEY', 'DB_PASSWORD']);
    const all = selectAllSecrets({ ...NO_TICKS, query: 'db_' }, shown);
    expect([...all.secrets]).toEqual(['DB_KEY', 'DB_PASSWORD']);
    expect([...selectAllSecrets(all, shown).secrets]).toEqual([]);
    expect([...selectAllSecrets(NO_TICKS, visibleSecrets(choices, '')).secrets]).not.toContain(SIGN_IN);
  });
});

describe('the accounts', () => {
  it('lists an SSH key account and a Git account with their reasons, and they cannot be ticked or named', () => {
    expect(rows.find(r => r.id === 'DEPLOY')?.blocked).toContain('private key never leaves');
    expect(rows.find(r => r.id === 'github-octo')?.blocked).toContain('Connect this Git account again');
    const ticks = ['GITHUB', 'DEPLOY', 'github-octo'].reduce((t, id) => tickAccount(t, id, true), NO_TICKS);
    const out = askOf([], rows, ticks);
    expect('ask' in out && out.ask.accounts?.ids).toEqual(['GITHUB']);
  });

  it('searches by title or handle, and "select all" skips what cannot be ticked', () => {
    expect(visibleAccounts(rows, 'google').map(r => r.id)).toEqual(['GOOGLE']);
    expect(visibleAccounts(rows, 'deploy').map(r => r.id)).toEqual(['DEPLOY']);
    expect([...selectAllAccounts(NO_TICKS, rows).accounts]).toEqual(['GITHUB', 'GOOGLE']);
  });
});

describe('Copy 2FA codes too', () => {
  it('is offered only while a ticked account has a seed, and is off by default', () => {
    expect(NO_TICKS.seeds).toBe(false);
    expect(seedsOffered(rows, tickAccount(NO_TICKS, 'GOOGLE', true))).toBe(false);
    expect(seedsOffered(rows, tickAccount(NO_TICKS, 'GITHUB', true))).toBe(true);
  });

  it('goes only when its tick is on AND a ticked account has a seed, so unticking the account switches it off', () => {
    const on = { ...tickAccount(NO_TICKS, 'GITHUB', true), seeds: true };
    expect(seedsGo(rows, on)).toBe(true);
    expect(seedsGo(rows, tickAccount(on, 'GITHUB', false))).toBe(false);
    const out = askOf([], rows, on);
    expect('ask' in out && out.ask.accounts).toEqual({ ids: ['GITHUB'], seeds: true });
    const off = askOf([], rows, tickAccount(NO_TICKS, 'GITHUB', true));
    expect('ask' in off && off.ask.accounts).toEqual({ ids: ['GITHUB'], seeds: false });
  });
});

describe('the request', () => {
  it('asks for something to be ticked, and carries secrets alone with no accounts part', () => {
    expect(askOf([], [], NO_TICKS)).toEqual({ problem: 'Tick at least one thing to copy.' });
    const out = askOf(secretChoices(list('A_KEY'), []), [], tickSecret(NO_TICKS, 'A_KEY', true));
    expect(out).toEqual({ ask: { names: ['A_KEY'] } });
  });

  it('keeps the order the lists show, whatever order they were ticked in', () => {
    const choices = secretChoices(list('A_KEY', 'B_KEY', 'C_KEY'), []);
    const ticks = ['C_KEY', 'A_KEY'].reduce((t, name) => tickSecret(t, name, true), NO_TICKS);
    expect(askOf(choices, [], ticks)).toEqual({ ask: { names: ['A_KEY', 'C_KEY'] } });
  });
});

describe('what cannot be asked in one copy', () => {
  const many = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);

  it('says so when too many secrets are ticked', () => {
    const secrets = secretChoices(list(...many(300, 'S_')), []);
    const ticks = { ...NO_TICKS, secrets: new Set(secrets.map(row => row.name)) };
    expect(askOf(secrets, [], ticks)).toEqual({ problem: 'That is too many secrets for one copy.' });
  });

  it('says so when too many accounts are ticked, or one cannot be named', () => {
    const lots = accountChoices(many(300, 'ACC_').map(id => ({ id, title: id, seed: false })));
    expect(askOf([], lots, { ...NO_TICKS, accounts: new Set(lots.map(row => row.id)) })).toEqual({
      problem: 'That is too many accounts for one copy.',
    });
    const odd = accountChoices([{ id: 'github-octo', title: 'octo', seed: false }]);
    expect(askOf([], odd, { ...NO_TICKS, accounts: new Set(['github-octo']) })).toEqual({
      problem: 'One of the ticked accounts cannot be named in a copy.',
    });
  });
});

describe('the 2FA tick belongs to the accounts it was made for', () => {
  const on = { ...NO_TICKS, accounts: new Set(['GITHUB']), seeds: true };

  it('turns off when an account is ticked or unticked, and stays when the tick changes nothing', () => {
    expect(tickAccount(on, 'GOOGLE', true).seeds).toBe(false);
    expect(tickAccount(on, 'GITHUB', false).seeds).toBe(false);
    expect(tickAccount(on, 'GITHUB', true).seeds).toBe(true);
  });

  it('turns off when "select all" changes the ticked accounts, and stays when it changes none', () => {
    expect(selectAllAccounts(on, rows).seeds).toBe(false);
    const all = selectAllAccounts(NO_TICKS, rows);
    expect(selectAllAccounts({ ...all, seeds: true }, []).seeds).toBe(true);
  });
});
