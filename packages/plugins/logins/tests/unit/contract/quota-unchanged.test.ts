/**
 * What the one credit table (`contract/quota-together.ts`: Codex by price, the same unit as Claude) must NOT move: the week and the five
 * hours of ONE login, the number of a kind whose logins are on one plan, a Claude total, and the answer a room-reading caller gets
 * (`row.week`, `row.five`, `kind.percent` defined). The expected values are the old code's: this file reads only what the old code also
 * exported, so it passes on the commit before the table and on this one alike. Every name and number here is invented.
 */
import { describe, expect, it } from 'bun:test';
import type { LoginView } from '../../../contract/index.ts';
import { quotaTogether } from '../../../contract/quota-together.ts';
import { sampleLogin } from '../../../contract/testing/index.ts';

const NOW = Date.parse('2026-11-01T18:00:00.000Z');
const ZONE = 'America/Los_Angeles';
const DAY = 24 * 3_600_000;
const FIVE_BACK = NOW + 80 * 60_000;

const login = (
  id: string,
  used: number,
  plan: string | undefined,
  harness: 'claude-code' | 'codex',
  five: { used: number; back?: number } = { used: 30 },
): LoginView => {
  const base = sampleLogin(id, {
    store: 'ferretry',
    label: id,
    usage: {
      fiveHour: {
        usedPercent: five.used,
        ...(five.back === undefined ? {} : { resetsAt: new Date(five.back).toISOString() }),
      },
      weekly: { usedPercent: used, resetsAt: new Date(NOW + 3 * DAY).toISOString() },
    } as LoginView['usage'],
    ...(harness === 'codex' ? { harness: 'codex', harnesses: ['codex'] } : {}),
  });
  return { ...base, status: { ...base.status, ...(plan === undefined ? {} : { planType: plan }) } };
};
const answer = (logins: readonly LoginView[], kindId: string) => {
  const together = quotaTogether(logins, NOW, ZONE);
  const kind = together.kinds.find(candidate => candidate.id === kindId);
  if (kind === undefined) throw new Error(`no ${kindId}`);
  return { kind, rows: together.rows };
};

describe('ONE login: whatever its plan word, its week and its five hours are what they were', () => {
  const words = ['plus', 'prolite', 'pro', 'promax', 'team', 'business', 'free', 'zeta', undefined];
  it('a Codex login with a week 37% used reads 63% left, a number of 63, whatever the plan word', () => {
    for (const word of words) {
      const { kind, rows } = answer([login('cx', 37, word, 'codex')], 'chatgpt');
      expect([word, rows[0]?.week, kind.percent]).toEqual([word, 63, 63]);
    }
  });
  it('the whole row is the same but for the plan it names and its worth in credits; the "five hours stop" is the same', () => {
    const empty = { used: 100, back: FIVE_BACK };
    const seen = words.map(word => {
      const { kind, rows } = answer([login('cx', 37, word, 'codex', empty)], 'chatgpt');
      return { row: { ...rows[0], size: undefined, credits: undefined }, stop: kind.fiveStop, five: rows[0]?.five };
    });
    for (const each of seen) expect(each).toEqual(seen[0] as (typeof seen)[number]);
    expect(seen[0]?.five).toBe(0);
    expect(seen[0]?.stop?.logins).toBe(1);
    expect(seen[0]?.stop?.until).toMatch(/\d:\d\d\u00a0(AM|PM)$/u);
  });
  it('a Claude login is as before', () => {
    for (const word of ['pro', 'max', 'ultra', undefined]) {
      const { kind, rows } = answer([login('cl', 37, word, 'claude-code')], 'claude');
      expect([rows[0]?.week, kind.percent]).toEqual([63, 63]);
    }
  });
});

describe('logins of ONE plan: the number is the plain mean, whatever the plan', () => {
  it('Codex, two logins of one plan word: 20% left and 80% left is 50%', () => {
    for (const word of ['plus', 'prolite', 'pro', 'promax', 'team']) {
      const { kind } = answer([login('a', 80, word, 'codex'), login('b', 20, word, 'codex')], 'chatgpt');
      expect([word, kind.percent]).toEqual([word, 50]);
    }
  });
});

describe('Claude: the same totals as before', () => {
  it('Ultra 20% left with Pro 80% left is 25%; a plan not known counts all equal (50%)', () => {
    expect(
      answer([login('a', 80, 'ultra', 'claude-code'), login('b', 20, 'pro', 'claude-code')], 'claude').kind.percent,
    ).toBe(25);
    expect(
      answer([login('a', 80, 'ultra', 'claude-code'), login('b', 20, undefined, 'claude-code')], 'claude').kind.percent,
    ).toBe(50);
  });
  it('Ultra 60 left, Max 80 left, Pro 100 left is (600 + 400 + 100) / 16 = 69%', () => {
    const logins = [
      login('a', 40, 'ultra', 'claude-code'),
      login('b', 20, 'max', 'claude-code'),
      login('c', 0, 'pro', 'claude-code'),
    ];
    expect(answer(logins, 'claude').kind.percent).toBe(69);
  });
});
