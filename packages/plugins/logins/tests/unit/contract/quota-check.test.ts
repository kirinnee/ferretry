/**
 * The press of "Check now" under a kind with no number (`contract/quota-check.ts`): one row each. Every name and number is invented.
 * The checks, the sentence for a refusal and the clock are passed in, so nothing here reaches a network.
 */
import type { Instant } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import type { LoginView } from '../../../contract/index.ts';
import { checkTogetherKind, NO_NUMBER_HOST, NO_NUMBER_OTHER } from '../../../contract/quota-check.ts';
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

  it('asks every login: a refused one never keeps a healthy one from being asked, and a number from any is a number', async () => {
    const asked: string[] = [];
    const said = await checkTogetherKind(
      ['ada', 'bea'],
      hands({ ada: new Error('Unlock this computer first.'), bea: measured('bea', 60) }, asked),
    );
    expect(said).toEqual({ kind: 'number' });
    expect(asked).toEqual(['ada', 'bea']);
  });

  it('says the FIRST failure in the caller’s own sentence when no check brought a number', async () => {
    const asked: string[] = [];
    const said = await checkTogetherKind(
      ['ada', 'bea', 'cy'],
      hands(
        {
          ada: new Error('Unlock this computer first.'),
          bea: new Error('The computer is away.'),
          cy: unmeasured('cy'),
        },
        asked,
      ),
    );
    expect(said).toEqual({ kind: 'failed', words: 'Unlock this computer first.' });
    expect(asked).toEqual(['ada', 'bea', 'cy']);
  });

  it('checks nothing for an empty list and says there is no number', async () => {
    const asked: string[] = [];
    expect((await checkTogetherKind([], hands({}, asked))).kind).toBe('no-number');
    expect(asked).toEqual([]);
  });
});
