import { describe, expect, it } from 'bun:test';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import {
  chatSignInOf,
  type ChatSignInFacts,
  type FerretFacts,
  ferretFactsOf,
  goOnId,
  goOnMessage,
  loginOfFerret,
  recoveryOf,
} from '../../../app/lib/ferret-login.ts';
import { login, loginList } from '../cli/fakes.ts';

const ENDED = {
  word: 'needs_sign_in',
  label: 'Needs sign-in',
  reason: 'refresh_expired',
  explanation: 'The sign-in ended.',
  lastCheckInconclusive: false,
};
const good = (extra: Record<string, unknown> = {}) => login({ id: 'claude-work', usedBy: ['work'], ...extra });
const ended = (extra: Record<string, unknown> = {}) => good({ status: ENDED, ...extra });

const facts = (over: Record<string, unknown> = {}): FerretFacts => {
  const read = ferretFactsOf(ferretSummary({ id: 'f1', login: 'claude-work', runtime: 'work', ...over }));
  if (read === undefined) throw new Error('the summary could not be read');
  return read;
};

const decide = (over: Partial<ChatSignInFacts> = {}) =>
  chatSignInOf({
    ferret: facts(),
    list: loginList(good()),
    sawNeed: undefined,
    toolSaysEnded: false,
    wentOn: false,
    ...over,
  });

const STOPPED = { state: 'stopped', cause: { kind: 'login_ended' } };

describe('what a chat’s ferret needs of its login', () => {
  it('nothing on a good login, before anything is known, and on a login this machine does not list', () => {
    expect(decide().kind).toBe('none');
    expect(decide({ ferret: undefined, list: loginList(ended()) }).kind).toBe('none');
    expect(decide({ list: undefined }).kind).toBe('none');
    expect(decide({ list: loginList(ended({ id: 'someone-else', usedBy: [] })) }).kind).toBe('none');
  });

  it('a sign-in when the login’s own status says so, whoever keeps the login and whatever the ferret does', () => {
    for (const store of ['ferretry', 'host'])
      for (const state of ['starting', 'working', 'idle', 'stopped'])
        expect(decide({ ferret: facts({ state }), list: loginList(ended({ store })) })).toMatchObject({
          kind: 'needs',
          need: 'sign-in',
        });
  });

  it('a key when the login is one', () => {
    expect(decide({ list: loginList(ended({ store: 'environment' })) })).toMatchObject({ kind: 'needs', need: 'key' });
  });

  it('nothing for a login the person switched off, and nothing for a ferret that is done, moved or on another computer', () => {
    const waiting = loginList(ended());
    expect(decide({ list: loginList(ended({ disabled: { reason: 'you switched it off' } })) }).kind).toBe('none');
    for (const over of [
      { state: 'stopped', cause: { kind: 'completed' } },
      { state: 'stopped', finishedAt: '2026-11-01T10:00:00.000Z' },
    ])
      expect(decide({ ferret: facts(over), list: waiting }).kind).toBe('none');
    for (const over of [{ movedTo: { daemonId: 'd', ferretId: 'f', machine: 'other' } }, { machine: 'other' }]) {
      const read = ferretFactsOf({
        id: 'f1',
        state: 'idle',
        stateAt: '2026-11-01T10:00:00.000Z',
        login: 'claude-work',
        ...over,
      });
      expect(read).toBeDefined();
      expect(decide({ ferret: read, list: waiting }).kind).toBe('none');
    }
  });

  it('finds the login by the ferret’s record first, and by its runtime for a record that names none', () => {
    const list = loginList(good({ id: 'other', usedBy: ['work'] }), good());
    expect(loginOfFerret(facts(), list)?.id).toBe('claude-work' as never);
    expect(loginOfFerret(facts({ login: undefined }), list)?.id).toBe('other' as never);
    expect(loginOfFerret(facts({ login: undefined, runtime: undefined }), list)).toBeUndefined();
  });

  it('go on, by a start with a message, for a ferret whose agent died on the login, also after a reload', () => {
    expect(decide({ ferret: facts(STOPPED) })).toMatchObject({ kind: 'go-on', way: 'resume' });
    expect(decide({ ferret: facts({ state: 'stopped', cause: { kind: 'stopped' } }) }).kind).toBe('none');
  });

  it('go on, by one message, for a live Claude Code ferret: its line, or this page having seen it wait', () => {
    expect(decide({ toolSaysEnded: true })).toMatchObject({ kind: 'go-on', way: 'message' });
    expect(decide({ sawNeed: 'claude-work' })).toMatchObject({ kind: 'go-on', way: 'message' });
    expect(decide({ sawNeed: 'another-login' }).kind).toBe('none');
    expect(decide({ ferret: facts({ state: 'working' }), sawNeed: 'claude-work' }).kind).toBe('none');
  });

  it('go on, by a restart, where nobody could see that a message failed, and for a key', () => {
    expect(decide({ ferret: facts({ harness: 'codex' }), sawNeed: 'claude-work' })).toMatchObject({ way: 'restart' });
    expect(decide({ list: loginList(good({ store: 'environment' })), sawNeed: 'claude-work' })).toMatchObject({
      way: 'restart',
    });
  });

  it('a restart, never the same message again, when it went on and its tool still says the sign-in ended', () => {
    expect(decide({ wentOn: true, toolSaysEnded: true, sawNeed: 'claude-work' })).toMatchObject({
      kind: 'stuck',
      way: 'restart',
    });
    expect(decide({ wentOn: true, sawNeed: 'claude-work' }).kind).toBe('none');
    expect(decide({ wentOn: true, ferret: facts(STOPPED) })).toMatchObject({ kind: 'stuck', way: 'sign-in' });
  });

  it('a restart the person asked for is one step until its message is out, unless the login ends or the ferret stops', () => {
    const codex = facts({ harness: 'codex' });
    expect(decide({ ferret: codex, restart: 'waits' }).kind).toBe('restarting');
    expect(decide({ ferret: facts({ state: 'working' }), restart: 'waits' }).kind).toBe('restarting');
    expect(decide({ ferret: codex, restart: 'done' })).toMatchObject({ kind: 'go-on', way: 'message' });
    expect(decide({ list: loginList(ended()), restart: 'waits' }).kind).toBe('needs');
    expect(decide({ ferret: facts(STOPPED), restart: 'waits' })).toMatchObject({ kind: 'go-on', way: 'resume' });
  });

  it('one recovery of the login is one number everywhere, and a later one is another', () => {
    const [early, late] = ['2026-11-01T10:00:00.000Z', '2026-11-01T12:00:00.000Z'];
    // Ferretry's own login: its counter says it, wherever the ferret stood when a device looked.
    const kept = { store: 'ferretry', signInCounter: 4 } as const;
    expect(recoveryOf(kept, early)).toBe(recoveryOf(kept, late));
    expect(recoveryOf({ ...kept, signInCounter: 5 }, early)).not.toBe(recoveryOf(kept, early));
    // A key has no counter, a login shared with the terminal one that misses a sign-in there, and an older machine may send none.
    for (const login of [
      { store: 'environment' },
      { store: 'host', signInCounter: 4 },
      { store: 'ferretry' },
    ] as const) {
      expect(recoveryOf(login, early)).toBe(recoveryOf(login, early));
      expect(recoveryOf(login, late)).not.toBe(recoveryOf(login, early));
    }
  });

  it('a message id is one ferret’s, one login’s and one recovery’s, and always short enough to send', async () => {
    const login = { id: 'claude-work' as never };
    const one = await goOnId('ferret-a', login, '4');
    expect(await goOnId('ferret-a', login, '4')).toBe(one);
    const others = await Promise.all([
      goOnId('ferret-b', login, '4'),
      goOnId('ferret-a', { id: 'codex-work' as never }, '4'),
      goOnId('ferret-a', login, '5'),
      goOnId('ferret-a', login, '4', 1),
      goOnId('ferret-a', login, '4', 2),
    ]);
    expect(new Set([one, ...others]).size).toBe(6);
    // Names that differ only at their far end are still two.
    const [ferret, name] = ['f'.repeat(120), 'a'.repeat(60)];
    const long = (ferretEnd: string, loginEnd: string): Promise<string> =>
      goOnId(
        `${ferret}${ferretEnd}`,
        { id: `${name}${loginEnd}` as never },
        '1234567890 since 2026-11-01T10:00:00.000Z',
        99_999,
      );
    expect(new Set([await long('1', 'x'), await long('2', 'x'), await long('1', 'y')]).size).toBe(3);
    expect(`${await long('1', 'x')}-restarted`).toMatch(/^[A-Za-z0-9_.:-]{1,128}$/u);
  });

  it('reads nothing from a summary it does not understand', () => {
    expect(ferretFactsOf(null)).toBeUndefined();
    expect(ferretFactsOf({ id: 'f1', state: 'dancing' })).toBeUndefined();
  });

  it('names the login, and nothing else, in the message', () => {
    const secretive = { id: 'claude-work' as never, store: 'ferretry' as const, email: 'you@example.com' };
    expect(goOnMessage(secretive)).toBe('The login claude-work is signed in again. Go on from where you stopped.');
    expect(goOnMessage({ ...secretive, store: 'environment' })).toBe(
      'The login claude-work has its key again. Go on from where you stopped.',
    );
  });
});
