/**
 * THE "SIGN IN" PAGE AS DATA: one row per ticked tool with an own flow, from the machine's logins. Ready needs nothing; a login that
 * cannot be signed in from here says where it comes from; the page has nothing to ask exactly when every row is Ready.
 */
import { describe, expect, it } from 'bun:test';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import type { HarnessView } from '../../../contract/index.ts';
import { ACCEPTED_LOGINS, SUBSCRIPTION_REFUSAL } from '@ferretry/plugin-ferretry-harness/contract';
import {
  type SignInRow,
  commandWords,
  holdWords,
  missingLine,
  needsLogin,
  nextIsDark,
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

  it('a tool on this computer that takes a key of its own (Kiro) gets a row that offers the key, not a Sign in', () => {
    const kiro: HarnessView = {
      key: 'kiro',
      label: 'Kiro',
      install: { found: true, version: '1.0.0' },
      accepts: ['api-key'],
    };
    expect(tickedKeys({ agentsOn: 'kiro' }, [...TOOLS, kiro])).toEqual(['kiro']);
    const [row] = rowsOf([kiro], { agentsOn: 'kiro' }, list());
    expect(row?.key).toBe('kiro');
    expect(row?.keysOnly).toBe(true);
    expect(row?.state.kind).toBe('needs-sign-in');
    // Not on this computer yet: its card installs it first, as for any ticked tool.
    expect(tickedKeys({ agentsOn: 'kiro' }, [{ ...kiro, install: { found: false, reason: 'no' } }])).toEqual(['kiro']);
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

  it('a row that needs a login says in one plain line how that tool gets it, from its own facts', () => {
    const accepts = (kinds: string[]) => ({ key: 't', label: 'T', accepts: kinds });
    expect(rowOf(accepts(['openai', 'api-key']), list()).state).toEqual({
      kind: 'needs-sign-in',
      words: 'Signs in with your ChatGPT account, or uses an API key',
    });
    expect(rowOf(accepts(['api-key']), list()).state).toEqual({
      kind: 'needs-sign-in',
      words: 'Uses an API key you add',
    });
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
    expect(holdWords(rows)).toBe('Sign in to Claude Code and Codex, or press Skip for now.');
    expect(holdWords(rowsOf(TOOLS, { agentsOn: 'codex' }, list()))).toBe('Sign in to Codex, or press Skip for now.');
    // The line under the list is the same sentence cut to fit one line; Skip for now is the footer's own button just below it.
    expect(missingLine(rows)).toBe('Sign in to Claude Code and Codex.');
  });
});

const AGY: HarnessView = {
  key: 'antigravity',
  label: 'Antigravity',
  signIn: 'machine',
  install: { found: true, version: '1.5.26' },
};

describe('a tool that signs in through its own CLI on this machine', () => {
  it('gets a row when it is ticked and installed, and a card row when it is missing', () => {
    expect(tickedKeys({ agentsOn: 'antigravity,codex' }, [AGY, CODEX])).toEqual(['antigravity', 'codex']);
    const missing: HarnessView = { ...AGY, install: { found: false, reason: 'no' } };
    expect(tickedKeys({ agentsOn: 'antigravity' }, [missing])).toEqual(['antigravity']);
    // Never silent: a ticked tool that is not here has a row whose card installs it, and it holds Next until it is.
    const rows = rowsOf([missing], { agentsOn: 'antigravity' }, list());
    expect(rows.map(row => row.state.kind)).toEqual(['missing']);
    expect(nextIsDark(rows)).toBe(true);
    expect(holdWords(rows)).toBe('Install Antigravity, or press Skip for now.');
    const unread: HarnessView = { key: 'antigravity', label: 'Antigravity', signIn: 'machine' };
    expect(rowsOf([unread], { agentsOn: 'antigravity' }, list()).map(row => row.state.kind)).toEqual(['missing']);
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
    // Codex stands before Antigravity in the one tool order.
    expect(rows.map(row => row.key)).toEqual(['codex', 'antigravity']);
    expect(nextIsDark(rows)).toBe(true);
    expect(holdWords(rows)).toBe('Sign in to Codex, or press Skip for now.');
    expect(nextIsDark(rowsOf([AGY], { agentsOn: 'antigravity' }, list()))).toBe(false);
  });

  it('ONE ready tool lights Next; the open ones can be signed in later, and a missing or open one beside a ready one holds nothing', () => {
    const both = { agentsOn: 'claude-code,codex' };
    // None ready: dark, and the line says what to sign in to.
    const none = rowsOf(TOOLS, both, list(waiting('a', 'claude-code'), waiting('b', 'codex')));
    expect(nextIsDark(none)).toBe(true);
    expect(missingLine(none)).toBe('Sign in to Claude Code and Codex.');
    // One of two ready: lit, and the other can wait.
    const one = rowsOf(TOOLS, both, list(login('a', 'claude-code'), waiting('b', 'codex')));
    expect(nextIsDark(one)).toBe(false);
    expect(missingLine(one)).toBe('Codex can wait.');
    // A missing tool beside a ready one: lit.
    const gone: HarnessView = { ...CODEX, install: { found: false, reason: 'no' } };
    const missing = rowsOf([CLAUDE, gone], both, list(login('a', 'claude-code')));
    expect(nextIsDark(missing)).toBe(false);
    expect(missingLine(missing)).toBe('');
    // Everything ready: lit and nothing to say.
    const all = rowsOf(TOOLS, both, list(login('a', 'claude-code'), login('b', 'codex')));
    expect(nextIsDark(all)).toBe(false);
    expect(missingLine(all)).toBe('');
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

describe('the built-in Ferretry row', () => {
  const FREE: HarnessView = {
    key: 'ferretry-free',
    label: 'Ferretry Free',
    accepts: [...ACCEPTED_LOGINS],
    subscriptionRefusal: SUBSCRIPTION_REFUSAL,
    install: { found: true, version: 'built in' },
  };
  const STRICT: HarnessView = { ...FREE, key: 'ferretry-strict', label: 'Ferretry Strict' };
  const STUB: HarnessView = { ...FREE, install: { found: false, reason: 'not built yet' } };
  const BOTH = [CLAUDE, FREE, STRICT];
  const key = (id: string): LoginView =>
    sampleLogin(id, { harness: 'codex', harnesses: ['ferretry-free', 'ferretry-strict'] as never });

  it('is ticked through its two keys, and only while its own install fact says found', () => {
    expect(tickedKeys({ agentsOn: 'ferretry-free,ferretry-strict' }, BOTH)).toEqual([
      'ferretry-free',
      'ferretry-strict',
    ]);
    expect(
      tickedKeys({ agentsOn: 'ferretry-free,ferretry-strict' }, [STUB, { ...STUB, key: 'ferretry-strict' }]),
    ).toEqual([]);
  });

  it('is ONE row for both keys, named like the AI-tools row', () => {
    const rows = rowsOf(BOTH, { agentsOn: 'claude-code,ferretry-free,ferretry-strict' }, list());
    expect(rows.map(row => row.label)).toEqual(['Claude Code', 'Ferretry Free and Strict']);
  });

  it('stands where Ferretry Free stands in the one tool order, whatever order the registry gave', () => {
    const rows = rowsOf([...BOTH].reverse(), { agentsOn: 'claude-code,ferretry-free,ferretry-strict' }, list());
    expect(rows.map(row => row.label)).toEqual(['Claude Code', 'Ferretry Free and Strict']);
  });

  it('a not-offered row (the stub) has no row at all', () => {
    expect(rowsOf([STUB], { agentsOn: 'ferretry-free' }, list())).toEqual([]);
  });

  it('offers only API key / endpoint logins: never Sign in, from the harness own accepts list', () => {
    const [row] = rowsOf(BOTH, { agentsOn: 'ferretry-free,ferretry-strict' }, list());
    expect(row?.state.kind).toBe('needs-sign-in');
    expect(offersSignIn(row as SignInRow)).toBe(false);
    expect(offersKey(row as SignInRow)).toBe(true);
  });

  it('carries the sentence its harness gave, and a tool that accepts a subscription sign-in keeps Sign in', () => {
    const [row] = rowsOf(BOTH, { agentsOn: 'ferretry-free,ferretry-strict' }, list());
    expect(row?.refusal).toBe(SUBSCRIPTION_REFUSAL);
    const plain = rowOf(CLAUDE, list());
    expect(plain.refusal).toBeUndefined();
    expect(offersSignIn(plain)).toBe(true);
  });

  it('a key login that drives either key makes it Ready', () => {
    const [row] = rowsOf(BOTH, { agentsOn: 'ferretry-free,ferretry-strict' }, list(key('k')));
    expect(row?.state.kind).toBe('ready');
  });

  it('carries the login the row stands for', () => {
    const [row] = rowsOf(BOTH, { agentsOn: 'ferretry-free,ferretry-strict' }, list(key('k')));
    expect(row?.loginId).toBe('k');
  });
});

describe('a tool whose own plugin signs in and that takes a key too (Kiro)', () => {
  const kiro: HarnessView = {
    key: 'kiro',
    label: 'Kiro',
    install: { found: true, version: '3.11.1' },
    accepts: ['api-key'],
    ownSignIn: true,
  };
  const spends: HarnessView = { ...kiro, signIn: 'machine', accepts: [] };
  const rowFor = (tool: HarnessView, logins = list()) => {
    const [row] = rowsOf([tool], { agentsOn: 'kiro' }, logins);
    if (row === undefined) throw new Error('no row');
    return row;
  };
  it('offers its sign-in AND a key, whichever its ferrets spend now, and holds Next like Claude Code', () => {
    for (const tool of [
      kiro,
      spends,
      { ...spends, signedIn: 'no' as const },
      { ...spends, signedIn: 'unknown' as const },
    ]) {
      const row = rowFor(tool);
      expect(row).toMatchObject({ ownSignIn: true, state: { kind: 'needs-sign-in' } });
      expect(row.keysOnly).toBeUndefined();
      expect(offersSignIn(row)).toBe(true);
      expect(offersKey(row)).toBe(true);
      expect(nextIsDark([row])).toBe(true);
    }
  });
  it('is Ready when its program says yes, or when a key login of it works; that lights Next', () => {
    const signedIn = rowFor({ ...spends, signedIn: 'yes' });
    expect(signedIn.state).toEqual({ kind: 'ready', words: 'Signed in on this computer' });
    const key = rowFor(kiro, list(login('k', 'codex', { harnesses: ['kiro'], status: status('ready') })));
    expect(key.state.kind).toBe('ready');
    for (const row of [signedIn, key]) {
      expect(nextIsDark([row])).toBe(false);
      expect(nothingToAsk([row])).toBe(true);
    }
  });
  it('is asked for once it is here: before that its card installs it', () => {
    const missing = rowFor({ ...kiro, install: { found: false, reason: 'no' } });
    expect(missing.state.kind).toBe('missing');
  });
});
