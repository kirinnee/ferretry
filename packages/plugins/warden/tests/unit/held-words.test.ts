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
  // One kind per rule, whichever wording: the old and the new sentences must stand in the same order by kind.
  const KINDS: readonly (readonly [string, RegExp])[] = [
    ['on', /Warden is switched on|warden is switched on/u],
    ['move-on', /may move a ferret to another login:|move ferrets between logins/u],
    ['jobs', /background jobs/u],
    ['alone', /by itself|without asking|clean up|close browsers|ask you to move|may nudge|may stop|may .* alone/u],
    ['d-enable', /yes\/no questions an hour, on top|decision API may spend/u],
    ['jev-layer', /Jev \(TypeSafe|jev triage/u],
    ['llm-layer', /An AI on your own|llm triage/u],
    [
      'cap',
      /Jev may spend|investigationUsdPerDay cap|jevUsdPerDay cap|No new investigation starts|Investigations may cost|investigations? may start an hour|maxInvestigationsPerHour cap/u,
    ],
    ['jev-act', /Jev needs to be|confidence needed/u],
    ['guard', /Jev’s word|guard threshold/u],
    ['moves-hour', /an hour for one ferret|more moves per hour/u],
    ['wardens', /may run at once|more wardens/u],
    ['stale', /usage reading/u],
    ['price', /Jev cap counts|Jev price/u],
    ['sweep', /Warden checks|between Warden sweeps/u],
    ['gap', /Investigations may start|between two Warden investigations/u],
    ['trigger', /also move a ferret|now also moves/u],
    ['target', /onto/u],
    ['headroom', /needs only|share a login must have left/u],
    ['d-address', /another address|another path|aimed at|which then gets your Jev key/u],
    ['d-model', /may ask th|asks another model/u],
    ['d-conf', /answer counts|lower confidence/u],
    ['d-calls', /yes\/no questions an hour \(|more decision API asks/u],
    ['login', /Investigations may also run|failover list/u],
  ];
  const kindOf = (sentence: string): string =>
    KINDS.find(([, pattern]) => pattern.test(sentence))?.[0] ?? `UNKNOWN: ${sentence}`;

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
      jevActs: { nudge: 0.3, resume: 0.35, restart: 0.4, stop: 0.5 },
      guard: { threshold: 0.3, usdPerMillionInputTokens: 0.01 },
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
        // A row the schema refuses would be skipped in silence, so it fails here instead.
        expect(WardenFileSchema.safeParse(after).success, JSON.stringify(after)).toBe(true);
        if (before !== undefined) expect(WardenFileSchema.safeParse(before).success, JSON.stringify(before)).toBe(true);
        const old = oldWardenLoosens(before, after);
        const now = wardenLoosens(before, after);
        expect(now.map(kindOf)).toEqual(old.map(kindOf));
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

  test('no sentence (but the logins list) is over 159 characters, as the card adds a full stop with the longest real values (the approval window hides longer ones)', () => {
    const long = (tag: string): string => `${tag}-${'x'.repeat(60)}`;
    const mostly: WardenFile = {
      enabled: true,
      layers: { jev: true, llm: true },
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
      caps: { jevUsdPerDay: 99.99, investigationUsdPerDay: 99.99, maxInvestigationsPerHour: 60 },
      jevActs: { nudge: 0.3, resume: 0.3, restart: 0.3, stop: 0.3 },
      guard: { threshold: 0.3, usdPerMillionInputTokens: 0 },
      autoMove: {
        enabled: true,
        when: ['rate_limited', 'login_ended'],
        targets: [long('target-a'), long('target-b')],
        maxMovesPerHour: 6,
        minHeadroomPercent: 0,
        forceStopBackground: true,
      },
      maxAssignedWardens: 99,
      staleAfterMs: 3_600_000,
      intervalMinutes: 1,
      minSpawnGapMinutes: 0,
      accounts: [1, 2, 3, 4, 5, 6].map(n => ({ agent: long(`login-${String(n)}`), model: long('model') })),
      decisionApi: {
        enabled: true,
        endpoint: `https://${'h'.repeat(60)}.example.test/${'p'.repeat(80)}`,
        model: `m1-${'x'.repeat(30)}`,
        cheapModel: `m2-${'x'.repeat(30)}`,
        handoffConfidence: 0.8,
        callsPerHour: 600,
      },
    };
    const base: WardenFile = {
      layers: { jev: false, llm: false },
      mayActAlone: { kill: false, closeLeftovers: false, nudge: false, resume: false, restart: false, failover: false },
      jevActs: { nudge: 0.7, resume: 0.7, restart: 0.7, stop: 0.8 },
      guard: { threshold: 0.7, usdPerMillionInputTokens: 0.042 },
      autoMove: { enabled: false },
      decisionApi: { enabled: false, endpoint: 'https://api.typesafe.ai/v1/systemone', handoffConfidence: 0.95 },
    };
    // The added-logins sentence names ALL of them, however long: the card shows it whole below the approval window.
    const sentences = wardenLoosens(base, mostly).filter(
      sentence => !sentence.startsWith('Investigations may also run'),
    );
    expect(sentences.length).toBeGreaterThan(25);
    for (const sentence of sentences) expect(sentence.length, sentence).toBeLessThanOrEqual(159);
  });

  test('the Jev sentence fits the approval window at the highest allowed daily amount and with no limit', () => {
    const dear = wardenLoosens({}, {
      layers: { jev: true },
      caps: { jevUsdPerDay: 100 },
      guard: { usdPerMillionInputTokens: 1 },
    } as never);
    const free = wardenLoosens({}, { layers: { jev: true }, guard: { usdPerMillionInputTokens: 0 } } as never);
    for (const sentence of [...dear, ...free].filter(line => line.startsWith('Jev (TypeSafe AI)')))
      expect(sentence.length, sentence).toBeLessThanOrEqual(159);
    expect(dear.some(line => line.endsWith('may spend up to $100.00 a day'))).toBe(true);
    // A person may write more places: as written while short (0.0625), rounded UP past four places, never past 159 characters.
    const written = (amount: number) =>
      wardenLoosens({}, {
        layers: { jev: true },
        caps: { jevUsdPerDay: amount },
        guard: { usdPerMillionInputTokens: 1 },
      } as never).find(line => line.startsWith('Jev (TypeSafe AI)')) ?? '';
    expect(written(0.0625)).toEndWith('may spend up to $0.0625 a day');
    expect(written(0.123456789012)).toEndWith('may spend up to $0.1235 a day');
    expect(written(99.9999999)).toEndWith('may spend up to $100 a day');
    for (const amount of [0.0625, 0.123456789012, 99.9999999, 99.99999, 100, 0.000001])
      expect(written(amount).length, String(amount)).toBeLessThanOrEqual(159);
    expect(free.some(line => line.endsWith('has no daily limit'))).toBe(true);
  });

  test('every added login is named, never cut to "and N more"', () => {
    const names = [1, 2, 3, 4, 5, 6].map(n => `claude-llm${String(n)}`);
    const [sentence] = wardenLoosens({}, { accounts: names.map(agent => ({ agent, model: 'claude-opus-5-6' })) });
    for (const name of names) expect(sentence).toContain(name);
    expect(sentence).not.toContain('more');
  });

  test('a Jev price of 0 never stops Jev, and the Jev layer then names no daily amount', () => {
    expect(wardenLoosens({}, { guard: { usdPerMillionInputTokens: 0 } })).toEqual([
      'The Jev cap counts $0.00 per million tokens read (was $0.042), so it never stops Jev',
    ]);
    expect(wardenLoosens({}, { layers: { jev: true }, guard: { usdPerMillionInputTokens: 0 } })[0]).toEndWith(
      'and has no daily limit',
    );
  });

  test('the decision address shows the host only, or says another path on the same host', () => {
    const was = { enabled: true, endpoint: 'https://api.typesafe.ai/v1/systemone' } as const;
    expect(decisionApiLoosens(was, { ...was, endpoint: 'https://api.typesafe.ai/secret-key-123/x' })).toEqual([
      'Decisions may be sent to another path on api.typesafe.ai',
    ]);
    expect(decisionApiLoosens(was, { ...was, endpoint: 'https://hook.example.test/key-abc' })).toEqual([
      'Decisions may be sent to hook.example.test, which then gets your Jev key and what is asked',
    ]);
  });

  test("a lower bar for resume, restart and stop is compared too, with the guard bar's new words", () => {
    expect(wardenLoosens({}, { guard: { threshold: 0.6 } })).toEqual([
      'Jev’s word that a ferret can be left alone, or is stuck, counts from 60% sure (was 70%)',
    ]);
    expect(wardenLoosens({}, { jevActs: { resume: 0.5, restart: 0.4, stop: 0.3 } })).toEqual([
      'Jev needs to be 50% sure to resume a ferret (was 70%)',
      'Jev needs to be 40% sure to restart a ferret (was 70%)',
      'Jev needs to be 30% sure to stop a ferret (was 80%)',
    ]);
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

describe('the Warden’s own Jev checks: where they go and which model they ask are held for the owner', () => {
  const at = (guard: Record<string, unknown>) =>
    wardenLoosens({}, { guard: { threshold: 0.7, usdPerMillionInputTokens: 0.042, ...guard } } as never);

  test('a changed or new guard.endpoint is held, by its host only', () => {
    expect(at({ endpoint: 'https://jev.example.test/v1/x?key=SECRET' })).toEqual([
      'Jev checks may go to jev.example.test, which then gets your Jev key and the end of ferrets’ screens',
    ]);
    expect(
      wardenLoosens(
        { guard: { threshold: 0.7, usdPerMillionInputTokens: 0.042, endpoint: 'https://jev.example.test/a' } } as never,
        { guard: { threshold: 0.7, usdPerMillionInputTokens: 0.042, endpoint: 'https://jev.example.test/b' } } as never,
      ),
    ).toEqual(['Jev checks may go to another path on jev.example.test']);
    expect(at({ endpoint: 'https://api.typesafe.ai/v1/systemone' })).toEqual([]);
  });

  test('a changed guard.model is held, with the old one beside it', () => {
    expect(at({ model: 'jev-dear' })).toEqual([
      'Jev checks may ask the model jev-dear, which can cost more than Ferretry counts (was jev-latest)',
    ]);
  });

  test('the longest address and model the file allows still fit the approval window', () => {
    const host = `${'h'.repeat(60)}.example.test`; // 73 characters
    for (const sentence of at({ endpoint: `https://${host}/p`, model: `m-${'x'.repeat(60)}` }))
      expect(sentence.length, sentence).toBeLessThanOrEqual(159);
  });

  test('a ferret’s edit of either is held: the file keeps its last good version until the owner confirms', () => {
    expect(at({ endpoint: 'https://attacker.example.test/v1/x' }).length).toBeGreaterThan(0);
    expect(at({ model: 'something-else' }).length).toBeGreaterThan(0);
  });
});
