import { describe, expect, test } from 'bun:test';
import { decisionApiLoosens } from '../../contract/decision-config.ts';
import {
  barWords,
  dollars,
  everyMinutes,
  listWords,
  minutesWords,
  movesWords,
  percent,
  secondsWords,
} from '../../contract/held-words.ts';
import { WardenFileSchema, wardenLoosens, type WardenFile } from '../../contract/wire.ts';
import { oldDecisionApiLoosens, oldWardenLoosens } from '../support/old-loosens.ts';

describe('the words of a held Warden change', () => {
  test('amounts keep two places only when that is the same number', () => {
    expect([dollars(0.5), dollars(3), dollars(0.042), dollars(2), dollars(0.01)]).toEqual([
      '$0.50',
      '$3.00',
      '$0.042',
      '$2.00',
      '$0.01',
    ]);
  });
  test('percents are exact and trimmed, and a bar of 1 is never', () => {
    expect([percent(0.8), percent(0.7), percent(0.725), percent(0.6), percent(0.07)]).toEqual([
      '80%',
      '70%',
      '72.5%',
      '60%',
      '7%',
    ]);
    expect([barWords(1), barWords(0.7)]).toEqual(['never', '70%']);
  });
  test('minutes, seconds, moves and lists read singular and plural', () => {
    expect([everyMinutes(1), everyMinutes(2)]).toEqual(['every minute', 'every 2 minutes']);
    expect([minutesWords(1), minutesWords(15), minutesWords(0)]).toEqual(['1 minute', '15 minutes', '0 minutes']);
    expect([secondsWords(1000), secondsWords(30_000), secondsWords(10_500)]).toEqual([
      '1 second',
      '30 seconds',
      '10.5 seconds',
    ]);
    expect([movesWords(1), movesWords(3)]).toEqual(['1 move', '3 moves']);
    expect([listWords(['a']), listWords(['a', 'b']), listWords(['a', 'b', 'c'])]).toEqual([
      'a',
      'a and b',
      'a, b and c',
    ]);
  });

  const BASES: readonly WardenFile[] = [
    {},
    { enabled: true },
    { autoMove: { enabled: false } },
    { autoMove: { enabled: true, targets: ['claude-b'], forceStopBackground: true } },
    { mayActAlone: { kill: false, stop: true }, layers: { jev: true } },
    { accounts: [{ agent: 'a' }], caps: { jevUsdPerDay: 5, investigationUsdPerDay: 9, maxInvestigationsPerHour: 20 } },
    { jevActs: { nudge: 0.5 }, guard: { threshold: 0.9, usdPerMillionInputTokens: 3 }, staleAfterMs: 300_000 },
    { intervalMinutes: 1, minSpawnGapMinutes: 0, maxAssignedWardens: 4 },
    { decisionApi: { enabled: true, callsPerHour: 100, handoffConfidence: 0.95 } },
  ];
  const AFTERS: readonly WardenFile[] = [
    {},
    { enabled: true, layers: { jev: true, llm: true } },
    {
      mayActAlone: {
        nudge: true,
        resume: true,
        restart: true,
        failover: true,
        stop: true,
        closeLeftovers: true,
        cleanUpWorktrees: true,
        kill: true,
      },
    },
    { caps: { jevUsdPerDay: 50, investigationUsdPerDay: 10, maxInvestigationsPerHour: 1 } },
    {
      jevActs: { nudge: 0.1, resume: 0.2, restart: 0.3, stop: 0.4 },
      guard: { threshold: 0.2, usdPerMillionInputTokens: 0.01 },
    },
    {
      autoMove: {
        enabled: true,
        when: ['rate_limited', 'login_ended'],
        targets: ['glm-a', 'claude-c'],
        maxMovesPerHour: 6,
        minHeadroomPercent: 0,
        forceStopBackground: true,
      },
    },
    { autoMove: { enabled: true, targets: [] } },
    { maxAssignedWardens: 9, staleAfterMs: 600_000, intervalMinutes: 1, minSpawnGapMinutes: 1 },
    { accounts: [{ agent: 'a' }, { agent: 'b', model: 'm' }, { agent: 'c' }] },
    {
      decisionApi: {
        enabled: true,
        endpoint: 'https://example.test/x',
        model: 'm',
        cheapModel: 'c',
        handoffConfidence: 0.8,
        callsPerHour: 500,
      },
    },
  ];

  test('every change the old rule held is held now, as the same number of sentences in the same order', () => {
    let compared = 0;
    for (const before of [undefined, ...BASES])
      for (const after of [...BASES, ...AFTERS]) {
        if (
          !WardenFileSchema.safeParse(after).success ||
          (before !== undefined && !WardenFileSchema.safeParse(before).success)
        )
          continue;
        const old = oldWardenLoosens(before, after);
        const now = wardenLoosens(before, after);
        expect(now.length).toBe(old.length);
        compared += 1;
        for (const sentence of now) {
          expect(sentence).toMatch(/^[A-Z]/u);
          expect(sentence).not.toMatch(/[.]$/u);
          expect(sentence).not.toMatch(/\bundefined\b|NaN|\d{4,}\d* ms/u);
        }
      }
    expect(compared).toBeGreaterThan(100);
  });

  test('the decision block holds the same changes as before', () => {
    const blocks = [undefined, {}, { enabled: true }, { enabled: true, callsPerHour: 100, handoffConfidence: 0.9 }];
    const edits = [
      { enabled: true },
      { enabled: true, endpoint: 'https://example.test/x' },
      { enabled: true, model: 'm' },
      { enabled: true, cheapModel: 'c' },
      { enabled: true, handoffConfidence: 0.8 },
      { enabled: true, callsPerHour: 1000 },
    ];
    for (const before of blocks)
      for (const after of edits)
        expect(decisionApiLoosens(before, after).length).toBe(oldDecisionApiLoosens(before, after).length);
  });

  test('the sentences carry the numbers an owner approves', () => {
    expect(wardenLoosens({}, { caps: { jevUsdPerDay: 3 } })).toEqual(['Jev may spend $3.00 a day (was $0.50)']);
    expect(wardenLoosens({}, { caps: { maxInvestigationsPerHour: 7 } })).toEqual([
      'Up to 7 investigations may start an hour (was 6)',
    ]);
    expect(wardenLoosens({}, { jevActs: { nudge: 0.6 } })).toEqual([
      'Jev needs to be 60% sure to nudge a ferret (was 70%)',
    ]);
    expect(wardenLoosens({}, { maxAssignedWardens: 2 })).toEqual(['Up to 2 investigations may run at once (was 1)']);
    expect(wardenLoosens({}, { staleAfterMs: 60_000 })).toEqual([
      'A login’s usage reading counts as current for 60 seconds (was 30 seconds)',
    ]);
    expect(wardenLoosens({}, { accounts: [{ agent: 'a' }, { agent: 'b', model: 'm' }] })).toEqual([
      'Investigations may also run on the logins a and b (m)',
    ]);
  });
});
