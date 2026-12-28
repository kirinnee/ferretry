/**
 * Quota in credits (`contract/quota-credits.ts`): what a maker has in total, what is left, what each refresh gives back, who is counted
 * apart. Every name and number here is invented; each expected figure is worked out by hand in the comment above its rows.
 */
import type { Instant } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import { CREDIT_UNITS, creditsOf, creditText, notKnownWords } from '../../../contract/quota-credits.ts';
import type { LoginView } from '../../../contract/index.ts';
import { sampleLogin } from '../../../contract/testing/index.ts';

/** Sunday 2026-11-01, 10:00 AM in Los Angeles (PST: 18:00 UTC). */
const NOW = Date.parse('2026-11-01T18:00:00.000Z');
const ZONE = 'America/Los_Angeles';
const DAY = 24 * 3_600_000;
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;

const week = (used: number, reset: number): LoginView['usage'] => ({
  fiveHour: {},
  weekly: { usedPercent: used, resetsAt: iso(reset) },
});
const claude = (id: string, plan: string | undefined, used: number, reset: number, extra: Partial<LoginView> = {}) => {
  const base = sampleLogin(id, { store: 'ferretry', label: id, usage: week(used, reset), ...extra });
  return { ...base, status: { ...base.status, planType: plan } } as LoginView;
};
const codex = (id: string, plan: string | undefined, used: number, reset: number) => {
  const base = sampleLogin(id, {
    harness: 'codex',
    harnesses: ['codex'],
    store: 'ferretry',
    label: id,
    usage: week(used, reset),
  });
  return { ...base, status: { ...base.status, planType: plan } } as LoginView;
};

describe('a Codex Pro login is worth what its person said', () => {
  const pro = (id: string, plan: string | undefined, size: 5 | 20 | 'unknown' | undefined) =>
    ({ ...codex(id, plan, 50, NOW + DAY), ...(size === undefined ? {} : { codexProSize: size }) }) as LoginView;
  const total = (logins: LoginView[]) => creditsOf(logins, NOW, ZONE)[0];
  it('counts Pro as 5 or 20 credits (a Plus week each) once said, with a refresh that gives back half of it', () => {
    expect(total([pro('p5', 'pro', 5)])?.total).toBe(5);
    expect(total([pro('p20', 'pro', 20)])?.total).toBe(20);
    expect(total([pro('p5', 'pro', 5), pro('plus', 'plus', undefined)])).toMatchObject({ total: 6, counted: 2 });
  });
  it('counts it apart, never guessed, with no answer and with "I do not know"', () => {
    expect(total([pro('p', 'pro', undefined)])?.total).toBeUndefined();
    expect(total([pro('p', 'pro', 'unknown')])?.notKnown.map(each => each.id)).toEqual(['p']);
  });
  it('keeps counting the answer when a refresh read no plan word, and not for a word we do not know or another plan', () => {
    expect(total([pro('p', undefined, 20)])?.total).toBe(20);
    expect(total([pro('p', 'zeta', 20)])?.total).toBeUndefined();
    expect(total([pro('p', 'plus', 20)])?.total).toBe(1);
  });
});

describe('creditsOf', () => {
  /*
   * Claude: ada Ultra (10), 40 used = 60 left = 6 credits, refills Mon 10:00 AM and gives back 4.
   *         bea Max (5), 20 used = 80 left = 4 credits, refills Tue 10:00 AM and gives back 1.
   *         cal's plan is not known: counted apart, in no total.
   * Total 15, left 10, 10/15 = 67 %. Back: Mon +4 (4/15 = 27 %), Tue +1 (7 %).
   */
  const logins = [
    claude('ada', 'ultra', 40, NOW + DAY),
    claude('bea', 'max', 20, NOW + 2 * DAY),
    claude('cal', undefined, 10, NOW + DAY),
  ];
  const [one] = creditsOf(logins, NOW, ZONE);

  it('adds the sizes of the logins whose plan is known, and says what is left of them with its percent', () => {
    expect([one?.id, one?.total, one?.left, one?.percent]).toEqual(['claude', 15, 10, 67]);
    expect(one?.line).toBe('10 of 15 credits left');
    // The percent stands once, as the big number; what the next refresh makes of it is said by credits too.
    expect(one?.becomes).toBe('Mon 10:00 AM: 67% becomes 93%');
    expect(one?.unit).toBe('1 credit = a week of Pro');
    // The two logins the percent is made of; the third (no plan word) is apart: "2 of 3 logins" is said from this count.
    expect(one?.counted).toBe(2);
  });
  it('says when each refresh comes and how much it gives back, in credits and in percent of the total, in time order', () => {
    expect(one?.back.map(each => each.words)).toEqual(['Mon 10:00 AM +4 (27 %)', 'Tue 10:00 AM +1 (7 %)']);
  });
  it('counts a login whose size is not known apart: named, in no total, never 0', () => {
    expect(one?.notKnown.map(each => each.name)).toHaveLength(1);
    expect(notKnownWords(one?.notKnown.map(each => each.name) ?? [])).toBe(
      'Size not known for Claude · cal: counted apart',
    );
    expect(notKnownWords(['a', 'b'])).toBe('Size not known for a, b: counted apart');
    expect(notKnownWords([])).toBeUndefined();
  });
  it('Codex counts Plus as one credit; Pro has no size until the person says it, so it is apart', () => {
    // plus: 50 used = 0.5 left of 1, gives back 0.5 = 100 % of the total of 1.
    const [, second] = creditsOf(
      [logins[0] as LoginView, codex('x', 'plus', 50, NOW + DAY), codex('y', 'pro', 10, NOW + DAY)],
      NOW,
      ZONE,
    );
    expect(second?.id).toBe('chatgpt');
    expect(second?.unit).toBe('1 credit = a week of Plus');
    expect([second?.total, second?.left, second?.percent]).toEqual([1, 0.5, 50]);
    expect(second?.line).toBe('0.5 of 1 credit left');
    expect(second?.back.map(each => each.words)).toEqual(['Mon 10:00 AM +0.5 (50 %)']);
    expect(second?.notKnown).toHaveLength(1);
  });
  it('a full week gives nothing back, and a refresh that already passed is not coming', () => {
    const [full] = creditsOf([claude('f', 'pro', 0, NOW + DAY), claude('p', 'pro', 50, NOW - 1)], NOW, ZONE);
    expect(full?.back).toEqual([]);
  });
  it('two refreshes in one minute are one line', () => {
    const [kind] = creditsOf(
      [claude('a', 'pro', 50, NOW + DAY), claude('b', 'pro', 50, NOW + DAY + 20_000)],
      NOW,
      ZONE,
    );
    expect(kind?.back.map(each => each.words)).toEqual(['Mon 10:00 AM +1 (50 %)']);
  });
  it('a kind whose logins are all of an unknown size has no total line and no left, only who is apart', () => {
    const [kind] = creditsOf([claude('c', undefined, 10, NOW + DAY)], NOW, ZONE);
    expect([kind?.total, kind?.left, kind?.percent, kind?.line]).toEqual([undefined, undefined, undefined, undefined]);
    expect(kind?.notKnown).toHaveLength(1);
  });
  it('a kind with no login that counts is not there, and a signed-out login is in no total', () => {
    expect(creditsOf([], NOW, ZONE)).toEqual([]);
    const out = claude('o', 'pro', 0, NOW + DAY, {
      status: {
        word: 'needs_sign_in',
        label: 'Needs sign-in',
        reason: 'not_signed_in',
        explanation: 'x',
        lastCheckInconclusive: false,
      },
    });
    expect(creditsOf([out], NOW, ZONE)).toEqual([]);
  });
  it('says what a credit is for each kind, once', () => {
    expect(CREDIT_UNITS).toEqual({ claude: '1 credit = a week of Pro', chatgpt: '1 credit = a week of Plus' });
  });
});

describe('creditText', () => {
  it('whole numbers plain, else as few decimals as say it, never finer than two', () => {
    expect([creditText(10), creditText(62.5), creditText(0.78), creditText(0.125), creditText(0.004)]).toEqual([
      '10',
      '62.5',
      '0.78',
      '0.13',
      '0',
    ]);
  });
});
