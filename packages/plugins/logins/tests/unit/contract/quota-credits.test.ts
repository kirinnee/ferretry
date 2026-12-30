/**
 * Quota in credits (`contract/quota-credits.ts`): what a maker has in total, what is left, what each refresh gives back, who is counted
 * apart. Every name and number here is invented; each expected figure is worked out by hand in the comment above its rows.
 */
import type { Instant } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import {
  CREDIT_UNIT,
  CREDIT_UNITS,
  creditsOf,
  creditText,
  creditViews,
  notKnownWords,
} from '../../../contract/quota-credits.ts';
import { CODEX_BY_PRICE, CODEX_PLAN_SIZES, CLAUDE_PLAN_SIZES, creditSizeOf } from '../../../contract/quota-together.ts';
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

describe('creditsOf', () => {
  /*
   * Claude: ada Ultra (10), 40 used = 60 left = 6 credits, refills Mon 10:00 AM and gives back 4.
   *         bea Max (5), 20 used = 80 left = 4 credits, refills Tue 10:00 AM and gives back 1.
   *         cal's plan is not known: counted apart, in no total.
   * Total 15, left 10, 10/15 = 67%. Back: Mon +4 (4/15 = 27%), Tue +1 (7%).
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
    expect(one?.unit).toBe(CREDIT_UNIT);
    // Claude's sizes are the maker's own: no "by price" line.
    expect(one?.note).toBeUndefined();
    // The two logins the percent is made of; the third (no plan word) is apart: "2 of 3 logins" is said from this count.
    expect(one?.counted).toBe(2);
  });
  it('says when each refresh comes and how much it gives back, in credits and in percent of the total, in time order', () => {
    expect(one?.back.map(each => each.words)).toEqual(['Mon 10:00 AM +4 (27%)', 'Tue 10:00 AM +1 (7%)']);
  });
  it('counts a login whose size is not known apart: named, in no total, never 0', () => {
    expect(one?.notKnown.map(each => each.name)).toHaveLength(1);
    expect(notKnownWords(one?.notKnown.map(each => each.name) ?? [])).toBe(
      'Size not known for Claude · cal: counted apart',
    );
    expect(notKnownWords(['a', 'b'])).toBe('Size not known for a, b: counted apart');
    expect(notKnownWords([])).toBeUndefined();
  });
  it('Codex counts by price in the same unit: Plus 1, Pro 100 5, Pro 200 10, Pro 500 25; a plan word that is not one of them is apart, never 0', () => {
    /*
     * x plus (1): 50 used = 0.5 left, gives back 0.5.  y prolite (5): 10 used = 4.5 left, gives back 0.5.
     * z pro (10): 20 used = 8 left, gives back 2.     w promax (25): 40 used = 15 left, gives back 10.   v team: not known, apart.
     * Total 41, left 28, 28/41 = 68%. All four refill together (Mon 10:00 AM): +13 (13/41 = 32%), 68% becomes 100%.
     */
    const [, second] = creditsOf(
      [
        logins[0] as LoginView,
        codex('x', 'plus', 50, NOW + DAY),
        codex('y', 'prolite', 10, NOW + DAY),
        codex('z', 'pro', 20, NOW + DAY),
        codex('w', 'promax', 40, NOW + DAY),
        codex('v', 'team', 10, NOW + DAY),
      ],
      NOW,
      ZONE,
    );
    expect(second?.id).toBe('chatgpt');
    expect(second?.unit).toBe(CREDIT_UNIT);
    expect([second?.total, second?.left, second?.percent]).toEqual([41, 28, 68]);
    expect(second?.line).toBe('28 of 41 credits left');
    expect(second?.back.map(each => each.words)).toEqual(['Mon 10:00 AM +13 (32%)']);
    expect(second?.becomes).toBe('Mon 10:00 AM: 68% becomes 100%');
    expect(second?.counted).toBe(4);
    expect(second?.notKnown).toHaveLength(1);
    // The quiet line that says the sizes are by price stands with the number.
    expect(second?.note).toBe('Codex by price: OpenAI does not say how big each plan is.');
    expect(CODEX_BY_PRICE).toBe(second?.note ?? '');
  });
  it('one table: the four Codex words are 1, 5, 10, 25 and the three Claude words 1, 5, 10, in the record every reader asks', () => {
    expect(CODEX_PLAN_SIZES).toEqual({ plus: 1, prolite: 5, pro: 10, promax: 25 });
    expect(CLAUDE_PLAN_SIZES).toEqual({ pro: 1, max: 5, ultra: 10 });
    // The same word is read by the kind: Pro is 1 at Claude and 10 at Codex.
    expect([creditSizeOf('claude', 'pro'), creditSizeOf('chatgpt', 'pro'), creditSizeOf('chatgpt', 'PromaX')]).toEqual([
      1, 10, 25,
    ]);
    // Another maker, an unknown word, an inherited property name and no word are never a size, and never 0.
    for (const [kind, word] of [
      ['glm', 'pro'],
      ['chatgpt', 'business'],
      ['chatgpt', 'free'],
      ['chatgpt', 'constructor'],
      ['chatgpt', undefined],
      ['claude', 'team'],
    ] as const)
      expect(creditSizeOf(kind, word)).toBeUndefined();
  });
  it('the unit is ONE definition read the same at both makers, and the page view carries the note with it', () => {
    expect(CREDIT_UNITS.claude).toBe(CREDIT_UNITS.chatgpt);
    expect(CREDIT_UNIT).toBe('1 credit = a week of a $20 plan (Claude Pro, Codex Plus)');
    const [first, second] = creditsOf([logins[0] as LoginView, codex('x', 'pro', 50, NOW + DAY)], NOW, ZONE);
    const views = creditViews([first as never, second as never]);
    expect(views.get('claude')?.unit).toBe(views.get('chatgpt')?.unit);
    expect(views.get('claude')?.note).toBeUndefined();
    expect(views.get('chatgpt')?.note).toBe(CODEX_BY_PRICE);
    expect(views.get('chatgpt')?.line).toBe('5 of 10 credits left');
  });
  it('a Codex maker whose every login has an unknown plan has no total and no "by price" line', () => {
    const [kind] = creditsOf([codex('v', 'team', 10, NOW + DAY)], NOW, ZONE);
    expect([kind?.total, kind?.percent, kind?.note]).toEqual([undefined, undefined, undefined]);
    expect(kind?.notKnown).toHaveLength(1);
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
    expect(kind?.back.map(each => each.words)).toEqual(['Mon 10:00 AM +1 (50%)']);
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
    expect(CREDIT_UNITS).toEqual({ claude: CREDIT_UNIT, chatgpt: CREDIT_UNIT });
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
