/**
 * The number of a kind when plans differ in size (`contract/quota-together.ts`): Claude is weighed by plan size (Pro 1, Max 5,
 * Ultra 10) only when EVERY counted login names its plan; one unknown plan counts them all equal and names it. Codex is weighed by
 * price the same way (Plus 1, Pro 100 5, Pro 200 10, Pro 500 25). Every name and number here is invented.
 */
import { describe, expect, it } from 'bun:test';
import type { LoginView } from '../../../contract/index.ts';
import { quotaTogether } from '../../../contract/quota-together.ts';
import { sampleLogin } from '../../../contract/testing/index.ts';

const NOW = Date.parse('2026-11-01T18:00:00.000Z');
const ZONE = 'America/Los_Angeles';
const week = (used: number) => ({
  fiveHour: {},
  weekly: { usedPercent: used, resetsAt: new Date(NOW + 3 * 24 * 3_600_000).toISOString() },
});

const login = (
  id: string,
  label: string,
  used: number,
  plan: string | undefined,
  harness: 'claude-code' | 'codex' = 'claude-code',
): LoginView => {
  const base = sampleLogin(id, {
    store: 'ferretry',
    label,
    usage: week(used) as LoginView['usage'],
    ...(harness === 'codex' ? { harness: 'codex', harnesses: ['codex'] } : {}),
  });
  return { ...base, status: { ...base.status, ...(plan === undefined ? {} : { planType: plan }) } };
};
const kindOf = (logins: readonly LoginView[], id: string) => {
  const kind = quotaTogether(logins, NOW, ZONE).kinds.find(candidate => candidate.id === id);
  if (kind === undefined) throw new Error(`no ${id}`);
  return kind;
};

describe('Claude, weighed by plan size', () => {
  it('Ultra 20% left and Pro 80% left is 25%, not 50% (10 times Pro, not 20)', () => {
    const kind = kindOf([login('a', 'big', 80, 'ultra'), login('b', 'small', 20, 'pro')], 'claude');
    expect(kind.weighed).toBe(true);
    expect(kind.percent).toBe(25);
    expect(kind.how).toEqual({ words: 'Weighed by plan size: Ultra 10, Pro 1.', onPage: false });
  });
  it('says the sizes of the plans that are there, the biggest first', () => {
    const kind = kindOf(
      [login('a', 'a', 50, 'pro'), login('b', 'b', 50, 'max'), login('c', 'c', 50, 'ultra')],
      'claude',
    );
    expect(kind.how?.words).toBe('Weighed by plan size: Ultra 10, Max 5, Pro 1.');
    expect(kind.percent).toBe(50);
  });
  it('one plan unknown counts everybody equal and names that login, on the page itself', () => {
    const kind = kindOf([login('a', 'big', 80, 'ultra'), login('b', 'small', 20, undefined)], 'claude');
    expect(kind.weighed).toBe(false);
    expect(kind.percent).toBe(50);
    expect(kind.how).toEqual({ words: 'Counted as equal: the plan of small is not known.', onPage: true });
  });
  it('a word that is not one of ours (even one every object has) is an unknown plan, never a size', () => {
    const kind = kindOf([login('a', 'a', 80, 'toString'), login('b', 'b', 20, 'pro')], 'claude');
    expect(kind.weighed).toBe(false);
    expect(kind.how?.onPage).toBe(true);
  });
  it('the same plan twice, or one login, has nothing to explain', () => {
    expect(kindOf([login('a', 'a', 80, 'max'), login('b', 'b', 20, 'max')], 'claude').how).toBeUndefined();
    expect(kindOf([login('a', 'a', 80, 'ultra')], 'claude').how).toBeUndefined();
  });
});

describe('Codex, weighed by price', () => {
  it('Pro 200 20% left and Plus 80% left is 25%: weighed 10 to 1, and the sizes are said by price', () => {
    const kind = kindOf([login('a', 'a', 80, 'pro', 'codex'), login('b', 'b', 20, 'plus', 'codex')], 'chatgpt');
    expect(kind.weighed).toBe(true);
    // (20 x 10 + 80 x 1) / 11 = 25.45
    expect(kind.percent).toBe(25);
    expect(kind.how).toEqual({
      words: 'Weighed by plan size: Pro 200 10, Plus 1. Codex by price: OpenAI does not say how big each plan is.',
      onPage: false,
    });
  });
  it('says the sizes of the plans that are there, the biggest first', () => {
    const kind = kindOf(
      [
        login('a', 'a', 50, 'plus', 'codex'),
        login('b', 'b', 50, 'prolite', 'codex'),
        login('c', 'c', 50, 'promax', 'codex'),
        login('d', 'd', 50, 'pro', 'codex'),
      ],
      'chatgpt',
    );
    expect(kind.how?.words).toStartWith('Weighed by plan size: Pro 500 25, Pro 200 10, Pro 100 5, Plus 1.');
    expect(kind.percent).toBe(50);
  });
  it('one plan word that is not one of ours (team, business, free) counts everybody equal and names that login, on the page itself', () => {
    for (const word of ['team', 'business', 'free']) {
      const kind = kindOf([login('a', 'big', 80, 'pro', 'codex'), login('b', 'small', 20, word, 'codex')], 'chatgpt');
      expect(kind.weighed).toBe(false);
      expect(kind.percent).toBe(50);
      expect(kind.how).toEqual({ words: "Counted as equal: the size of small's plan is not known.", onPage: true });
    }
  });
  it('two logins on the same plan word whose size is not known (Team and Team) need no sentence: the plain mean is exact', () => {
    for (const word of ['team', 'business', 'free']) {
      const kind = kindOf([login('a', 'a', 80, word, 'codex'), login('b', 'b', 20, word, 'codex')], 'chatgpt');
      expect(kind.how).toBeUndefined();
      expect(kind.percent).toBe(50);
    }
  });
  it('Team and Business say the size of the first plan is not known; one login with no plan word says the plan is not known', () => {
    const two = kindOf([login('a', 'a', 80, 'team', 'codex'), login('b', 'b', 20, 'business', 'codex')], 'chatgpt');
    expect(two.how).toEqual({ words: "Counted as equal: the size of a's plan is not known.", onPage: true });
    const none = kindOf([login('a', 'a', 80, undefined, 'codex'), login('b', 'b', 20, 'team', 'codex')], 'chatgpt');
    expect(none.how).toEqual({ words: 'Counted as equal: the plan of a is not known.', onPage: true });
  });
  it('the same plan on every login, or one login, needs no sentence', () => {
    expect(
      kindOf([login('a', 'a', 80, 'pro', 'codex'), login('b', 'b', 20, 'pro', 'codex')], 'chatgpt').how,
    ).toBeUndefined();
    expect(kindOf([login('a', 'a', 80, 'promax', 'codex')], 'chatgpt').how).toBeUndefined();
  });
});

describe('the five hours stop a maker', () => {
  const FIVE_BACK = NOW + 80 * 60_000;
  const emptyFive = (id: string, label: string, back: number | undefined, used = 40) => {
    const base = login(id, label, used, 'pro');
    return {
      ...base,
      usage: {
        ...base.usage,
        fiveHour: { usedPercent: 100, ...(back === undefined ? {} : { resetsAt: new Date(back).toISOString() }) },
      },
    } as LoginView;
  };
  it('names the first time one is back when EVERY counted login is empty', () => {
    const kind = kindOf([emptyFive('a', 'a', FIVE_BACK), emptyFive('b', 'b', FIVE_BACK + 30 * 60_000)], 'claude');
    expect(kind.fiveStop?.logins).toBe(2);
    expect(kind.fiveStop?.until).toMatch(/\d:\d\d\u00a0(AM|PM)$/u);
    expect(kind.percent).toBe(60);
  });
  it('says nothing when one login still has its five hours, or an empty one has no time back', () => {
    expect(kindOf([emptyFive('a', 'a', FIVE_BACK), login('b', 'b', 40, 'pro')], 'claude').fiveStop).toBeUndefined();
    expect(kindOf([emptyFive('a', 'a', undefined)], 'claude').fiveStop).toBeUndefined();
  });
  it('case 1: a login with no week left is not waited for: the time is the first of the logins that still have a week', () => {
    const kind = kindOf(
      [emptyFive('a', 'a', FIVE_BACK, 100), emptyFive('b', 'b', FIVE_BACK + 160 * 60_000, 40)],
      'claude',
    );
    expect(kind.fiveStop?.logins).toBe(1);
    const alone = kindOf([emptyFive('b', 'b', FIVE_BACK + 160 * 60_000, 40)], 'claude');
    expect(kind.fiveStop?.until).toBe(alone.fiveStop?.until);
  });
  it('case 2: the only login has no week left: no box, the week itself is empty', () => {
    expect(kindOf([emptyFive('a', 'a', FIVE_BACK, 100)], 'claude').fiveStop).toBeUndefined();
  });
  it('case 3: a login with no week and its five hours left does not hide the stop of the one that still has a week', () => {
    const withFive = {
      ...login('a', 'a', 100, 'pro'),
      usage: {
        fiveHour: { usedPercent: 10 },
        weekly: { usedPercent: 100, resetsAt: new Date(NOW + 3 * 86_400_000).toISOString() },
      },
    } as LoginView;
    const kind = kindOf([withFive, emptyFive('b', 'b', FIVE_BACK, 40)], 'claude');
    expect(kind.fiveStop?.logins).toBe(1);
  });
});
