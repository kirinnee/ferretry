/**
 * THE "SIGN IN" PAGE AS DATA: one row per ticked tool with an own flow, from the machine's logins. Ready needs nothing; a login that
 * cannot be signed in from here says where it comes from; the page has nothing to ask exactly when every row is Ready.
 */
import { describe, expect, it } from 'bun:test';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import type { HarnessView } from '../../../contract/index.ts';
import {
  type SignInRow,
  blocksNext,
  commandWords,
  holdWords,
  needsLogin,
  nothingToAsk,
  offersKey,
  offersSignIn,
  rowOf,
  rowsOf,
  tickedKeys,
} from '../../../app/features/sign-in/sign-in-model.ts';

const CLAUDE: HarnessView = { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } };
const CODEX: HarnessView = { key: 'codex', label: 'Codex', install: { found: true, version: '0.140.0' } };
const COPILOT: HarnessView = { key: 'copilot', label: 'Copilot', install: { found: true, version: '1.0.0' } };
const TOOLS = [CLAUDE, CODEX, COPILOT];

const status = (word: 'ready' | 'refresh_due' | 'needs_sign_in' | 'checking') => ({
  word,
  label: word,
  reason: word === 'ready' ? ('access_current' as const) : ('not_signed_in' as const),
  explanation: 'fixture',
  lastCheckInconclusive: false,
});

const login = (id: string, harness: 'claude-code' | 'codex', overrides: Partial<LoginView> = {}): LoginView =>
  sampleLogin(id, { harness, harnesses: [harness], ...overrides });
const list = (...logins: LoginView[]) => ({ format: 1 as const, machine: 'fixture', logins });
const waiting = (id: string, harness: 'claude-code' | 'codex', can = true) =>
  login(id, harness, {
    status: status('needs_sign_in'),
    signIn: can ? { available: true } : { available: false, reason: 'This login comes from environment variables.' },
  });

describe('which tools get a row', () => {
  it('only the ticked tools that have an own sign-in flow', () => {
    expect(tickedKeys({ agentsOn: 'claude-code,copilot' }, TOOLS)).toEqual(['claude-code']);
    expect(tickedKeys({ agentsOn: 'codex,claude-code' }, TOOLS)).toEqual(['claude-code', 'codex']);
    expect(tickedKeys({ agentsOn: '' }, TOOLS)).toEqual([]);
  });

  it('with no memory (a reload), every installed tool counts as ticked', () => {
    expect(tickedKeys({}, [CLAUDE, { key: 'codex', label: 'Codex', install: { found: false, reason: 'no' } }])).toEqual(
      ['claude-code'],
    );
  });
});

describe('a row from the logins', () => {
  it('Ready: a login of that tool is on and works, and it needs nothing', () => {
    const row = rowOf(
      CLAUDE,
      list(login('a', 'claude-code', { email: 'sam@example.test', store: 'ferretry', sharedWithTerminal: false })),
    );
    expect(row.state).toEqual({ kind: 'ready', words: 'Signed in as sam@example.test' });
    expect(needsLogin(row)).toBe(false);
  });

  it('a login about to refresh itself still works', () => {
    expect(rowOf(CLAUDE, list(login('a', 'claude-code', { status: status('refresh_due') }))).state.kind).toBe('ready');
  });

  it('a switched-off login never counts as signed in', () => {
    const off = login('a', 'codex', { disabled: { source: 'login' as const } });
    expect(rowOf(CODEX, list(off)).state.kind).toBe('needs-sign-in');
  });

  it("another tool's login does not make this tool Ready", () => {
    expect(rowOf(CODEX, list(login('a', 'claude-code'))).state.kind).toBe('needs-sign-in');
  });

  it('a login that needs a sign-in and can be signed in offers Sign in and Use an API key', () => {
    const row = rowOf(CODEX, list(waiting('a', 'codex')));
    expect(row.state.kind).toBe('needs-sign-in');
    expect(offersSignIn(row)).toBe(true);
    expect(offersKey(row)).toBe(true);
  });

  it('no login at all offers the same two ways', () => {
    const row = rowOf(CLAUDE, list());
    expect(row.state).toMatchObject({ kind: 'needs-sign-in' });
    expect(offersSignIn(row) && offersKey(row)).toBe(true);
  });

  it('a login that cannot be signed in from here says where it comes from and offers no Sign in (a key still)', () => {
    const row = rowOf(CODEX, list(waiting('a', 'codex', false)));
    expect(row.state).toEqual({ kind: 'fixed', words: 'This login comes from environment variables.' });
    expect(offersSignIn(row)).toBe(false);
    expect(offersKey(row)).toBe(true);
    expect(needsLogin(row)).toBe(true);
  });

  it('a working credential that comes from the environment says so, and is Ready', () => {
    const row = rowOf(CODEX, list(login('env', 'codex', { store: 'environment', sharedWithTerminal: false })));
    expect(row.state).toEqual({ kind: 'ready', words: 'Comes from environment variables' });
    expect(offersSignIn(row)).toBe(false);
  });

  it('the terminal sign-in a host login shares is named', () => {
    expect(rowOf(CLAUDE, list(login('a', 'claude-code'))).state).toEqual({
      kind: 'ready',
      words: 'Using the Claude Code sign-in from your terminal',
    });
  });

  it('a login still being checked is neither signed in nor signed out: nothing is offered', () => {
    const row = rowOf(CLAUDE, list(login('a', 'claude-code', { status: status('checking') })));
    expect(row.state).toEqual({ kind: 'checking' });
    expect(offersSignIn(row) || offersKey(row)).toBe(false);
    expect(needsLogin(row)).toBe(true);
  });

  it('a working login wins over one that needs a sign-in', () => {
    expect(rowOf(CODEX, list(waiting('a', 'codex'), login('b', 'codex'))).state.kind).toBe('ready');
  });
});

describe('whether the page has anything to ask', () => {
  it('nothing: no ticked tool, or every row Ready', () => {
    expect(nothingToAsk(rowsOf(TOOLS, { agentsOn: '' }, list()))).toBe(true);
    expect(
      nothingToAsk(
        rowsOf(TOOLS, { agentsOn: 'claude-code,codex' }, list(login('a', 'claude-code'), login('b', 'codex'))),
      ),
    ).toBe(true);
  });

  it('something: one ticked tool with no login that works', () => {
    const rows = rowsOf(TOOLS, { agentsOn: 'claude-code,codex' }, list(login('a', 'claude-code')));
    expect(nothingToAsk(rows)).toBe(false);
    expect(rows.map(row => row.state.kind)).toEqual(['ready', 'needs-sign-in']);
  });

  it('Next refuses with the names of every tool that is not Ready', () => {
    const rows = rowsOf(TOOLS, { agentsOn: 'claude-code,codex' }, list());
    expect(holdWords(rows)).toBe('Sign in to Claude Code and Codex, or press Later.');
    expect(holdWords(rowsOf(TOOLS, { agentsOn: 'codex' }, list()))).toBe('Sign in to Codex, or press Later.');
  });
});

const AGY: HarnessView = {
  key: 'antigravity',
  label: 'Antigravity',
  signIn: 'machine',
  install: { found: true, version: '1.5.26' },
};

describe('a tool that signs in through its own CLI on this machine', () => {
  it('gets a row when it is ticked and installed, and not when it is missing', () => {
    expect(tickedKeys({ agentsOn: 'antigravity,codex' }, [AGY, CODEX])).toEqual(['antigravity', 'codex']);
    const missing: HarnessView = { ...AGY, install: { found: false, reason: 'no' } };
    expect(tickedKeys({ agentsOn: 'antigravity' }, [missing])).toEqual([]);
    expect(tickedKeys({}, [AGY])).toEqual(['antigravity']);
  });

  it('its row says Ferretry stores nothing and offers Sign in, never an API key', () => {
    const row = rowOf(AGY, list());
    expect(row.state).toEqual({
      kind: 'machine',
      words: 'Antigravity signs in with its own CLI on this machine. Ferretry stores nothing.',
    });
    expect(offersSignIn(row)).toBe(true);
    expect(offersKey(row)).toBe(false);
    expect(needsLogin(row)).toBe(true);
  });

  it('is shown on the page, but never holds Next (Ferretry cannot read the keyring) and is never named in the hold sentence', () => {
    const rows = rowsOf([AGY, CODEX], { agentsOn: 'antigravity,codex' }, list());
    expect(nothingToAsk(rowsOf([AGY], { agentsOn: 'antigravity' }, list()))).toBe(false);
    expect(blocksNext(rows[0] as SignInRow)).toBe(false);
    expect(blocksNext(rows[1] as SignInRow)).toBe(true);
    expect(holdWords(rows)).toBe('Sign in to Codex, or press Later.');
    expect(rows.some(blocksNext)).toBe(true);
    expect(rowsOf([AGY], { agentsOn: 'antigravity' }, list()).some(blocksNext)).toBe(false);
  });

  it('puts the command in single quotes only when it has to', () => {
    expect(commandWords('agy')).toBe('agy');
    expect(commandWords('/home/me/.ferretry/state/antigravity/downloads/agy/1.5.26/antigravity')).toBe(
      '/home/me/.ferretry/state/antigravity/downloads/agy/1.5.26/antigravity',
    );
    expect(commandWords("/Users/me/It's here/agy")).toBe("'/Users/me/It'\\''s here/agy'");
    expect(commandWords('/Users/Jo Bloggs/agy')).toBe("'/Users/Jo Bloggs/agy'");
  });
});
