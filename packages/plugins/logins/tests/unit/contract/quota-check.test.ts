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
  NO_NUMBER_HOST,
  NO_NUMBER_OTHER,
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

  it('says why there is no number, in the words Settings › Logins has, for a terminal login', async () => {
    const said = await checkTogetherKind(['main'], hands({ main: unmeasured('main', 'host') }));
    expect(said).toEqual({ kind: 'no-number', words: NO_NUMBER_HOST });
    expect(NO_NUMBER_HOST).toContain('no sign-in file in its usual place');
  });

  it('says it differently for a login that is not a terminal’s', async () => {
    expect(await checkTogetherKind(['ada'], hands({ ada: unmeasured('ada') }))).toEqual({
      kind: 'no-number',
      words: NO_NUMBER_OTHER,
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
