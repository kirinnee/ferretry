/**
 * The press of "Check now" under a kind with no number (`contract/quota-check.ts`): one row each. Every name and number is invented.
 * The checks, the sentence for a refusal and the clock are passed in, so nothing here reaches a network.
 */
import type { Instant } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import type { LoginView } from '../../../contract/index.ts';
import {
  aboutThisLoginOnly,
  checkTogetherKind,
  NO_NUMBER_WORDS,
  NO_NUMBER_WORDS_SIGNED_OUT,
} from '../../../contract/quota-check.ts';
import { sampleLogin } from '../../../contract/testing/index.ts';

const NOW = Date.parse('2026-11-01T18:00:00.000Z');
const DAY = 86_400_000;
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;
const unmeasured = (id: string, store: LoginView['store'] = 'ferretry'): LoginView =>
  sampleLogin(id, { store, label: id, usage: { fiveHour: {}, weekly: {} } });
const measured = (id: string, used: number, store: LoginView['store'] = 'ferretry'): LoginView =>
  sampleLogin(id, {
    store,
    label: id,
    usage: { fiveHour: {}, weekly: { usedPercent: used, resetsAt: iso(NOW + DAY) } },
  });

const hands = (answers: Readonly<Record<string, LoginView | Error>>, asked: string[] = []) => ({
  check: async (loginId: string): Promise<LoginView> => {
    asked.push(loginId);
    const answer = answers[loginId];
    if (answer === undefined) throw new Error(`no check for ${loginId}`);
    if (answer instanceof Error) throw answer;
    return answer;
  },
  said: (error: unknown): string => (error instanceof Error ? error.message : 'no answer'),
  now: () => NOW,
});

describe('checking the logins of one kind', () => {
  it('checks each login once, one after another, and says a number stands', async () => {
    const asked: string[] = [];
    const said = await checkTogetherKind(
      ['ada', 'bea'],
      hands({ ada: measured('ada', 60), bea: measured('bea', 20) }, asked),
    );
    expect(asked).toEqual(['ada', 'bea']);
    expect(said).toEqual({ kind: 'number' });
  });

  it('says a number stands when only one of them brought one', async () => {
    expect(
      await checkTogetherKind(['ada', 'bea'], hands({ ada: unmeasured('ada'), bea: measured('bea', 20) })),
    ).toEqual({
      kind: 'number',
    });
  });

  it('a login that still counts by its old number was not helped: the press says so, and a number read now is one', async () => {
    const read = (id: string, at: number): LoginView => {
      const login = measured(id, 60);
      return { ...login, usage: { ...login.usage, at: iso(at) } };
    };
    const old = read('ada', NOW - 3 * 3_600_000);
    expect(await checkTogetherKind(['ada'], hands({ ada: old }))).toEqual({
      kind: 'no-number',
      words: NO_NUMBER_WORDS,
    });
    expect(await checkTogetherKind(['ada', 'bea'], hands({ ada: old, bea: read('bea', NOW) }))).toEqual({
      kind: 'number',
    });
  });

  it('says what to do, never a list of guesses, when the program knows no reason, for a terminal login too', async () => {
    const said = await checkTogetherKind(['main'], hands({ main: unmeasured('main', 'host') }));
    expect(said).toEqual({ kind: 'no-number', words: NO_NUMBER_WORDS });
    expect(NO_NUMBER_WORDS).toBe('No number came. Try again later, or sign in again in Logins.');
  });

  it('names Logins only where no login of the kind is known signed out: else it says no more than "try again later"', async () => {
    const said = await checkTogetherKind(['main'], hands({ main: unmeasured('main', 'host') }), { signedOut: true });
    expect(said).toEqual({ kind: 'no-number', words: NO_NUMBER_WORDS_SIGNED_OUT, linked: false });
    expect(NO_NUMBER_WORDS_SIGNED_OUT).toBe('No number came. Try again later.');
    expect(NO_NUMBER_WORDS_SIGNED_OUT).not.toContain('Logins');
    // Said the other way round: nobody signed out, the sentence still sends a person to Logins, with its link.
    const plain = await checkTogetherKind(['main'], hands({ main: unmeasured('main', 'host') }), { signedOut: false });
    expect(plain).toEqual({ kind: 'no-number', words: NO_NUMBER_WORDS });
  });

  it('says the reason the program KNOWS as itself: a login that is not ready says why in its own words', async () => {
    const signedOut = sampleLogin('main', {
      store: 'host',
      usage: { fiveHour: {}, weekly: {} },
      status: {
        word: 'needs_sign_in',
        label: 'Needs sign-in',
        reason: 'not_signed_in',
        explanation: 'Signed out. Sign in again in Logins.',
        lastCheckInconclusive: false,
      },
    });
    // The reason names its login, so with several logins of a kind a person knows which one it is about.
    expect(await checkTogetherKind(['main'], hands({ main: signedOut }))).toEqual({
      kind: 'no-number',
      words: 'Claude: Signed out. Sign in again in Logins.',
    });
  });

  it('a login the press found signed out is not said again in the answer when another login of the kind was checked', async () => {
    const signedOut = sampleLogin('main', {
      store: 'host',
      usage: { fiveHour: {}, weekly: {} },
      status: {
        word: 'needs_sign_in',
        label: 'Needs sign-in',
        reason: 'not_signed_in',
        explanation: 'Signed out. Sign in again in Logins.',
        lastCheckInconclusive: false,
      },
    });
    const said = await checkTogetherKind(['main', 'bea'], hands({ main: signedOut, bea: unmeasured('bea', 'host') }));
    expect(said).toEqual({ kind: 'no-number', words: NO_NUMBER_WORDS_SIGNED_OUT, linked: false });
  });

  it('says a login whose token ran out and renews itself in easy words, naming it', async () => {
    const renews = sampleLogin('ember', {
      label: 'ember',
      usage: { fiveHour: {}, weekly: {} },
      status: {
        word: 'refresh_due',
        label: 'Refresh due',
        reason: 'access_expired_refreshable',
        explanation: 'The access token has expired. It renews itself the next time it is used.',
        lastCheckInconclusive: false,
      },
    });
    const said = await checkTogetherKind(['ember'], hands({ ember: renews }));
    expect(said).toEqual({ kind: 'no-number', words: 'Claude · ember: no number until it is used again.' });
  });

  it('a login that works but whose kind gives no usage numbers is a known reason: trying again will not help', async () => {
    const works = sampleLogin('ember', {
      label: 'ember',
      usage: { fiveHour: {}, weekly: {} },
      status: {
        word: 'ready',
        label: 'Ready',
        reason: 'usage_scope_unavailable',
        explanation: 'Signed in. Its usage cannot be read.',
        lastCheckInconclusive: false,
      },
    });
    const said = await checkTogetherKind(['ember'], hands({ ember: works }));
    expect(said).toEqual({
      kind: 'no-number',
      words: 'Claude · ember: it works, but its kind gives no usage numbers.',
    });
  });

  const aboutThisLogin = (message: string) =>
    Object.assign(new Error(message), { status: 409, code: 'fleet_credential_unavailable' });
  const mustUnlock = (message: string) => Object.assign(new Error(message), { status: 401, code: 'step_up_required' });

  it('goes on to the next login when the refusal is about THIS login, and a number from any is a number with no error words', async () => {
    const asked: string[] = [];
    const said = await checkTogetherKind(
      ['key', 'ada'],
      hands({ key: aboutThisLogin('nothing to check'), ada: measured('ada', 60) }, asked),
    );
    expect(said).toEqual({ kind: 'number' });
    expect(asked).toEqual(['key', 'ada']);
  });

  it('stops at once when this device must unlock first: exactly one call, one sentence, nothing after it asked', async () => {
    const asked: string[] = [];
    const said = await checkTogetherKind(
      ['ada', 'bea'],
      hands({ ada: mustUnlock('Unlock this computer first.'), bea: measured('bea', 20) }, asked),
    );
    expect(said).toEqual({ kind: 'failed', words: 'Unlock this computer first.' });
    expect(asked).toEqual(['ada']);
  });

  it('stops at once when the computer does not answer', async () => {
    const asked: string[] = [];
    const said = await checkTogetherKind(['ada', 'bea'], hands({ ada: new Error('The computer is away.') }, asked));
    expect(said).toEqual({ kind: 'failed', words: 'The computer is away.' });
    expect(asked).toEqual(['ada']);
  });

  it('says the FIRST failure when every refusal was about one login and no check brought a number', async () => {
    const asked: string[] = [];
    const said = await checkTogetherKind(
      ['ada', 'bea', 'cy'],
      hands({ ada: aboutThisLogin('first words'), bea: aboutThisLogin('second words'), cy: unmeasured('cy') }, asked),
    );
    expect(said).toEqual({ kind: 'failed', words: 'first words' });
    expect(asked).toEqual(['ada', 'bea', 'cy']);
  });

  it('knows a refusal about one login from the ones that stand for every login', () => {
    expect(aboutThisLoginOnly(aboutThisLogin('x'))).toBe(true);
    expect(aboutThisLoginOnly(mustUnlock('x'))).toBe(false);
    expect(aboutThisLoginOnly(new Error('x'))).toBe(false);
    expect(aboutThisLoginOnly(undefined)).toBe(false);
  });

  it('checks nothing for an empty list and says there is no number', async () => {
    const asked: string[] = [];
    expect((await checkTogetherKind([], hands({}, asked))).kind).toBe('no-number');
    expect(asked).toEqual([]);
  });
});
