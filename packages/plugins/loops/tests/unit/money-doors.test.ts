/**
 * One rule for every refused start: "by itself" is said only where something keeps the start. The runner's saved seat is asked again at
 * every look; `fy round start`, the app and `fy new` are kept by nobody, so they are told to start again. And what the runner answers for
 * each refusal is the row of ROUND_WAITS that is true for it.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { cannotEndWords } from '../../contract/ferret-words.ts';
import { type MoneyNext, moneyStopSentence } from '../../contract/money-words.ts';
import {
  decideMoney,
  MONEY_UNKNOWN_GRACE_MS,
  type MoneyDecision,
  type MoneyInput,
  type MoneySession,
} from '../../daemon/lib/rounds/money.ts';
import { moneyRecovery } from '../../daemon/lib/rounds/money-recovery.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneySource } from '../../daemon/lib/rounds/money-source.ts';
import { ROUND_WAITS, type StepOutcome } from '../../daemon/lib/rounds/round-waits.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';
import { facts } from '../support/rounds-facts.ts';
import { rig, type Rig } from '../support/rounds-rig.ts';

const run = { task: 'F12', generation: 2, project: 'invented-project', startedAt: 100 };
const other = { task: 'F99', generation: 1, project: 'invented-project', startedAt: 100 };
const usual = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
/** A day of $10.00 set for the project: one reserve is $1.00. */
const limits = { ...usual, projectUsdPerDay: { value: 10, setBy: 'project' as const } };
const input = (patch: Partial<MoneyInput> = {}): MoneyInput => ({
  run,
  runs: [run, other],
  sessions: [],
  limits,
  now: 1000,
  day: { startMs: 0, endMs: 10_000 },
  start: true,
  unknownForMs: 0,
  ...patch,
});
const ferret = (id: string, patch: Partial<MoneySession> = {}): MoneySession => ({
  id,
  name: id,
  ...other,
  endedAt: null,
  live: true,
  usdMicros: 2_200_000,
  ...patch,
});
const refusal = (patch: Partial<MoneyInput>): Exclude<MoneyDecision, { kind: 'allow' }> => {
  const result = decideMoney(input(patch));
  if (result.kind === 'allow') throw new Error('expected a refusal');
  return result;
};
const unread: Partial<MoneySession> = { usdMicros: undefined, unknown: 'Not read yet.', notReadYet: true };
const gone: Partial<MoneySession> = {
  ...run,
  generation: 1,
  closed: true,
  live: false,
  endedAt: 500,
  usdMicros: undefined,
};
/** Three ferrets of another run fill the project day with their reserves: $6.60 used of $10.00. */
const full = ['a', 'b', 'c'].map(id => ferret(id));

describe('what comes next, by who asked', () => {
  const PROMISE = /by itself|by ourselves/u;
  const cases: readonly [string, readonly MoneySession[], Record<MoneyNext, string>][] = [
    [
      'only reserves of others fill the day',
      full,
      {
        lead: 'It goes on by itself when one of them is done.',
        ferret: 'Nothing was started. Start it again when one of them is done.',
        rounds: 'Nothing was started. Start the rounds again when one of them is done.',
        card: 'When they are done, press Go on here.',
      },
    ],
    [
      'another run’s ferret is not read yet',
      [ferret('peggie', unread)],
      {
        lead: 'We check again by ourselves.',
        ferret: 'Nothing was started. Start it again in a few minutes.',
        rounds: 'Nothing was started. Start the rounds again in a few minutes.',
        card: 'We do not know yet what peggie has spent.',
      },
    ],
    [
      'a ferret of this task left without a figure',
      [ferret('peggie', gone)],
      {
        lead: 'We could not find out what peggie spent before it ended. This task can start new ferrets again after midnight.',
        ferret: 'Nothing was started. Start it again after midnight.',
        rounds: 'Nothing was started. Start the rounds again after midnight.',
        card: 'Take peggie out of this run to go on now. Otherwise this task can start new ferrets again after midnight.',
      },
    ],
  ];
  for (const [what, sessions, ends] of cases)
    test(what, () => {
      for (const next of ['lead', 'ferret', 'rounds', 'card'] as const) {
        const { sentence } = refusal({ sessions, next });
        expect(sentence.endsWith(ends[next]), `${next}: ${sentence}`).toBe(true);
        if (next !== 'lead') expect(sentence, next).not.toMatch(PROMISE);
      }
      expect(refusal({ sessions }).sentence, 'nobody named: no promise').not.toMatch(PROMISE);
    });
});

describe('one order for what is said when a spend is not known', () => {
  const NO_PRICE = 'A model has no price. Set its price in Usage’s price list.';
  const priceless: Partial<MoneySession> = { usdMicros: 100_000, unknown: NO_PRICE, because: 'price' };

  test('a price a person can set never hides behind a ferret that is only not read yet', () => {
    const pair = [ferret('peggie', { ...unread, ...run }), ferret('nova', { ...priceless, ...run })];
    for (const sessions of [pair, [...pair].reverse()]) {
      const waiting = refusal({ sessions, next: 'lead' });
      expect(waiting.because).toBe('price');
      expect(waiting.sentence).toContain(`nova: ${NO_PRICE}`);
      expect(waiting.sentence).not.toContain('peggie');
      const over = refusal({ sessions, start: false, unknownForMs: MONEY_UNKNOWN_GRACE_MS });
      expect(over.kind).toBe('stop');
      expect(over.sentence).toContain(`nova: ${NO_PRICE}`);
    }
  });

  test('Usage’s calls without a price become that named reason, and no other partial read does', async () => {
    const source = moneySource({
      usage: () => ({
        sessionSpend: async ids =>
          new Map(
            ids.map(id => [
              id,
              {
                status: 'partial',
                readAtMs: 1,
                turns: 1,
                calls: 1,
                inputTokens: 1,
                cachedInputTokens: 0,
                outputTokens: 1,
                cost: { usdMicros: 100_000, unpricedCalls: id === 'nova' ? 1 : 0 },
              },
            ]),
          ),
      }),
      rememberFinal: async () => {},
    });
    const [nova, kit] = await source.read(['nova', 'kit'].map(id => ({ id, ...run, endedAt: null, live: true })));
    expect(nova?.because).toBe('price');
    expect(kit?.unknown).toBeDefined();
    expect(kit?.because).toBeUndefined();
  });

  test('a ferret of an OLDER run cannot be taken out on this card, so the card does not say so', () => {
    const { sentence } = refusal({ sessions: [ferret('peggie', { ...gone, generation: 0 })], next: 'card' });
    expect(sentence).toEndWith('This task can start new ferrets again after midnight.');
    expect(sentence).not.toContain('Take peggie');
  });

  test('$2.69, $2.70 and $2.71 of $3.00: the decision, the stop and the words of the card turn at the same cent', () => {
    for (const [used, fit] of [
      [2.69, true],
      [2.7, false],
      [2.71, false],
    ] as const) {
      const mine = ferret('nova', { ...run, usdMicros: used * 1_000_000 });
      const waits = refusal({ sessions: [mine], next: 'lead' });
      expect(waits.refusal.kind === 'needs-yes' && waits.refusal.passes === true, String(used)).toBe(fit);
      const stop = refusal({ sessions: [mine], settleTight: true, liveWaitedOut: true });
      expect(stop.kind).toBe('stop');
      expect(stop.sentence).toBe(moneyStopSentence('run', used, 3));
      expect(stop.sentence.includes('set aside'), String(used)).toBe(fit);
    }
  });

  test('a start by hand that no longer fits is told that nothing was started, and what to do', () => {
    const mine = ferret('nova', { ...run, live: false, endedAt: 500, usdMicros: 2_800_000 });
    expect(refusal({ sessions: [mine], next: 'ferret' }).sentence).toEndWith(
      'The $0.20 left is too little to start the next ferret. Nothing was started. Raise the limit or approve a spec with a higher amount, then start it again.',
    );
    const full = refusal({ sessions: [ferret('nova', { ...run, usdMicros: 3_100_000 })], next: 'ferret' });
    expect(full.sentence, 'the words of the stop stay clean').toBe('Used $3.10. The limit for one run is $3.00.');
    expect(full.kind === 'stop' ? full.byHand : undefined).toBe(
      ' Nothing was started. Raise the limit or approve a spec with a higher amount, then start it again.',
    );
    const theirs = ferret('nova', { live: false, endedAt: 500, usdMicros: 9_200_000 });
    expect(refusal({ sessions: [theirs], next: 'rounds' }).sentence).toEndWith(
      'Nothing was started. Start the rounds again after midnight, or raise the limit.',
    );
    expect(refusal({ sessions: [mine], next: 'lead' }).sentence).not.toContain('Nothing was started');
  });
});

describe('a price list that cannot be read, and figures that are only old', () => {
  const list: Partial<MoneySession> = {
    usdMicros: undefined,
    unknown: 'pending',
    notReadYet: true,
    because: 'price-list',
  };
  const old: Partial<MoneySession> = { usdMicros: 800_000, unknown: 'old', stale: true };

  const inner: Partial<MoneySession> = { usdMicros: 600_000, unknown: 'agents', because: 'inner-agents' };

  test('agents of its own never become known by themselves: nobody is promised that', () => {
    const { sentence } = refusal({ sessions: [ferret('wren', { ...run, ...inner })], next: 'lead' });
    expect(sentence).toEndWith('No new ferret may start until that is settled.');
    expect(sentence).not.toContain('by ourselves');
  });

  test('one order: price, price list, agents of its own, and only then "not read yet"', () => {
    const price: Partial<MoneySession> = { usdMicros: 100_000, unknown: 'A model has no price.', because: 'price' };
    const all: [string, Partial<MoneySession>, string][] = [
      ['nova', price, 'nova: A model has no price.'],
      ['kit', list, 'The price list could not be read, so we cannot say what kit has spent.'],
      ['wren', inner, 'wren started agents of its own, and we cannot see what they spent.'],
      ['peggie', unread, 'We do not know yet what peggie has spent.'],
    ];
    for (let from = 0; from < all.length; from += 1) {
      const rest = all.slice(from).map(([id, what]) => ferret(id, { ...run, ...what }));
      const { sentence } = refusal({ sessions: [...rest].reverse(), next: 'lead' });
      expect(sentence).toContain(all[from]?.[2] ?? 'nothing');
      for (const [, , words] of all.slice(from + 1)) expect(sentence).not.toContain(words);
    }
  });

  test('only OLD figures stop after two looks; one that has no figure at all stops at five minutes', () => {
    const over = { start: false, unknownForMs: MONEY_UNKNOWN_GRACE_MS };
    const aged = ferret('peggie', { ...run, ...old });
    expect(refusal({ ...over, sessions: [aged], staleLooks: 1 }).kind).toBe('refuse');
    expect(refusal({ ...over, sessions: [aged], staleLooks: 2 }).kind).toBe('stop');
    expect(refusal({ ...over, sessions: [aged, ferret('kit', { ...run, ...unread })], staleLooks: 1 }).kind).toBe(
      'stop',
    );
  });

  test('a stop names this run’s own ferrets, never one of another run that a start happened to meet', () => {
    const nova = ferret('nova', { usdMicros: 1, unknown: 'A model has no price.', because: 'price' });
    const answer = refusal({
      sessions: [nova, ferret('peggie', { ...run, ...unread })],
      unknownForMs: MONEY_UNKNOWN_GRACE_MS,
    });
    expect(answer.kind).toBe('stop');
    expect(answer.sentence).toBe('Stopped: for five minutes we could not find out what peggie has spent.');
  });

  test('Usage’s "pending" with the price list as its reason says the price list', async () => {
    const source = moneySource({
      usage: () => ({
        sessionSpend: async ids =>
          new Map(ids.map(id => [id, { status: 'pending', note: 'x', incompleteBecause: 'price-list' }])),
      }),
      rememberFinal: async () => {},
    });
    const [kit] = await source.read([{ id: 'kit', ...run, endedAt: null, live: true }]);
    expect(kit?.because).toBe('price-list');
  });
});

test('Take out really lets the next one start: a ferret that left without a figure, on the card of its own run', async () => {
  const w = await moneyWorld();
  const known = await w.deps.facts('F12');
  if (known === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...known, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('peggie', 0.5);
  w.spends.delete('peggie');
  await w.money.tick();
  // Five minutes unread make the stop, five more close its row without a figure.
  await elapse(w, 11 * 60_000, async () => await w.money.tick());
  await w.money.tick();
  expect((await w.store.member('peggie', w.run))?.closed).toBe(true);
  const card = await w.money.snapshot('F12');
  expect(card.allowAvailable).toBe(false);
  expect(card.refusal).toEqual({ kind: 'unknown', because: 'left-unread' });
  expect(card.sentence).toBe(
    'We could not find out what Invented spent before it ended. Take Invented out of this run to go on now. Otherwise this task can start new ferrets again after midnight.',
  );
  await w.money.detach('F12', card, 'peggie');
  const after = await w.money.snapshot('F12');
  expect(after.allowAvailable).toBe(true);
  await w.money.allow('F12', after);
  expect((await w.store.run('F12', 1))?.stopKey).toBeNull();
});

test('a start by hand at a limit that is reached: the caller is told what to do, the stop and its item are not', async () => {
  const w = await moneyWorld();
  await w.add('peggie', 3.1);
  const answer = await w.money.admit({
    ferret: 'fresh',
    run: { task: 'F12', generation: 1 },
    by: 'start',
    signal: new AbortController().signal,
  });
  expect(answer.allow ? '' : answer.sentence).toEndWith(
    'Raise the limit or approve a spec with a higher amount, then start it again.',
  );
  expect((await w.store.stops())[0]?.sentence).toBe('Used $3.10. The limit for one run is $3.00.');
});

test('one sentence for a ferret that cannot be ended, with the id its terminal is found by', () => {
  expect(cannotEndWords([{ id: 'invented-1', name: 'wren' }])).toBe(
    'We could not end wren (`invented-1`): its record cannot be read. It may still run and spend. Take it out of this run to go on.',
  );
  expect(cannotEndWords([{ id: 'invented-1' }])).toStartWith('We could not end `invented-1`: its record');
  expect(cannotEndWords([{ id: 'invented-1', name: 'wren' }, { id: 'invented-2' }])).toContain(
    'wren (`invented-1`) and `invented-2`: their records cannot be read. They may still run and spend. Take them out',
  );
});

test('a ferret that cannot be ended: the card says so instead of "Stopping", also after a restart, and Take out ends it', async () => {
  const w = await moneyWorld();
  const known = await w.deps.facts('F12');
  if (known === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...known, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('nova', 0.5);
  await w.add('wren', 0.4);
  // A damaged record: Ferrets leaves it out, and its list is not whole until a restart mends it.
  const get = w.ferrets.get.bind(w.ferrets);
  w.ferrets.get = async id => (id === 'wren' ? undefined : await get(id));
  (w.ferrets as { rosterComplete: unknown }).rosterComplete = async () => false;
  (w.ferrets as { unreadableRecords: unknown }).unreadableRecords = async () => new Set(['wren']);
  await elapse(w, 12 * 60_000, async () => await w.money.tick());
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(1);
  for (const money of [w.money, new MoneyService(w.deps)]) {
    const card = await money.snapshot('F12');
    expect(card.sentence).toBe(
      'We could not end `wren`: its record cannot be read. It may still run and spend. Take it out of this run to go on.',
    );
    expect(card.stopping).toBeUndefined();
    expect(card.refusal).toEqual({ kind: 'unknown', because: 'cannot-end' });
  }
  await w.money.detach('F12', await w.money.snapshot('F12'), 'wren');
  const after = await w.money.snapshot('F12');
  expect(after.sentence, 'it is taken out, so nobody is told to take it out').toMatch(
    /^May use up to \$\d+\.\d\d more\. Press Go on here\.$/u,
  );
  const [stop] = await w.store.stops();
  const page = await moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: {
      facts: w.deps.facts,
      hold: async () => ({
        stage: 'stalled',
        title: 'Sort the pine ledger',
        hold: { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' },
      }),
    },
  }).read(stop?.key ?? '');
  expect(page.runs[0]?.sentence).toBe(after.sentence);
  expect(after.refusal?.because).toBeUndefined();
  expect(after.allowAvailable).toBe(true);
});

describe('each door says it for its own caller', () => {
  const never = new AbortController().signal;
  /** A living ferret of another run whose spend Usage has not read. */
  const world = async () => {
    const w = await moneyWorld();
    await w.add('peggie', 0.1);
    const record = w.records.get('peggie');
    if (record === undefined) throw new Error('no record');
    w.records.set('peggie', { ...record, loopRun: { task: 'F99', generation: 1 } });
    await w.store.release('peggie', w.run);
    await w.store.admit({
      id: 'peggie',
      ...other,
      startedAt: w.r.fakes.now,
      project: w.run.project,
      endedAt: null,
      live: true,
    });
    w.spends.delete('peggie');
    return w;
  };
  const KEPT = 'We check again by ourselves.';

  test('the runner’s seat is asked again at every look, by its check and at the door', async () => {
    const w = await world();
    const seat = await w.money.check(w.run, true, 'seat-1');
    expect(seat.kind === 'allow' ? '' : seat.sentence).toEndWith(KEPT);
    const door = await w.money.admit({ ferret: 'builder', run: w.run, by: 'start', intent: 'seat-1', signal: never });
    expect(door.allow ? '' : door.sentence).toEndWith(KEPT);
  });

  test('fy new and a resume by hand are over: start it again', async () => {
    const w = await world();
    const door = await w.money.admit({ ferret: 'helper', run: w.run, by: 'start', signal: never });
    expect(door.allow ? '' : door.sentence).toEndWith('Nothing was started. Start it again in a few minutes.');
  });

  test('fy round start and the app get a 409 that says to start the rounds again', async () => {
    const w = await world();
    const refused = await w.money
      .start(facts({ task: 'F50' }), async () => 'started')
      .then(
        () => undefined,
        (error: unknown) => error as { status: number; message: string },
      );
    expect(refused?.status).toBe(409);
    expect(refused?.message).toEndWith('Nothing was started. Start the rounds again in a few minutes.');
  });

  test('the card of a stopped task, and its Go on, say to press Go on when they are done: nothing goes on by itself there', async () => {
    const w = await moneyWorld();
    const known = await w.deps.facts('F12');
    if (known === undefined) throw new Error('no facts');
    w.deps.facts = async () => ({ ...known, specVersion: 1, specDigest: '1:invented', specApproved: true });
    await w.add('builder', 3.1);
    await w.money.tick();
    await w.money.tick();
    // A day of $10.00: three living ferrets of another run at $1.20 each, so $6.70 is used and their reserves fill the rest.
    const usualNow = w.deps.limits();
    w.deps.limits = () => ({ ...usualNow, projectUsdPerDay: { value: 10, setBy: 'project' } });
    for (const id of ['a', 'b', 'c']) {
      await w.add(id, 1.2);
      await w.store.release(id, w.run);
      await w.store.admit({
        id,
        ...other,
        startedAt: w.r.fakes.now,
        project: w.run.project,
        endedAt: null,
        live: true,
      });
      w.records.set(id, { ...w.records.get(id), loopRun: { task: 'F99', generation: 1 } } as never);
    }
    const card = await w.money.snapshot('F12');
    expect(card.allowAvailable).toBe(false);
    expect(card.sentence).toEndWith('When they are done, press Go on here.');
    const pressed = await w.money.allow('F12', card).then(
      () => undefined,
      (error: unknown) => error as { status: number; message: string },
    );
    expect(pressed?.status).toBe(409);
    expect(pressed?.message).toEndWith('When they are done, press Go on here.');
  });

  test('a task that cannot be read is said as such, and never as if it were a ferret', async () => {
    const w = await moneyWorld();
    w.deps.facts = async () => undefined;
    const answer = await w.money.check(w.run, false);
    expect(answer.kind === 'allow' ? '' : answer.sentence).toBe(
      'No new ferret may start until spend is known. The task’s approved limits could not be read. We check again by ourselves.',
    );
  });

  test('a ferret whose own record cannot be read is not "not read yet": its reason stays', async () => {
    const source = moneySource({
      usage: () => ({
        sessionSpend: async ids => new Map(ids.map(id => [id, { status: 'pending', note: 'Not read yet.' }])),
      }),
      rememberFinal: async () => {},
    });
    const [plain, broken] = await source.read([
      { id: 'peggie', ...run, endedAt: null, live: true },
      { id: 'nova', ...run, endedAt: null, live: true, readProblem: 'This ferret’s state could not be read.' },
    ]);
    expect(plain?.notReadYet).toBe(true);
    expect(broken?.notReadYet).toBeUndefined();
    expect(broken?.unknown).toBe('This ferret’s state could not be read.');
    expect(broken?.because).toBe('record-unread');
  });

  test('a ferret whose record cannot be read: the card says to take it out, the lead that we check again', () => {
    const broken: Partial<MoneySession> = { ...run, usdMicros: undefined, unknown: 'x', because: 'record-unread' };
    const said = (next: MoneyNext, generation: number) =>
      refusal({ sessions: [ferret('nova', { ...broken, generation })], next }).sentence;
    const start = 'No new ferret may start until spend is known. We could not read nova, so it may still be running.';
    expect(said('card', 1)).toBe(`${start} Take it out of this run to go on.`);
    expect(said('card', 0), 'a ferret of an older run is not on this card').toBe(start);
    expect(said('lead', 2)).toBe(`${start} We check again by ourselves.`);
  });
});

describe('the runner answers the row that is true, and the row says who is told', () => {
  const watched = (r: Rig): StepOutcome[] => {
    const seen: StepOutcome[] = [];
    const step = r.runner.step.bind(r.runner);
    r.runner.step = async row => {
      const outcome = await step(row);
      seen.push(outcome);
      return outcome;
    };
    return seen;
  };
  /** The runner asks twice: may the run go on at all (`start` false), then for the seat. */
  const answering = async (seat: MoneyDecision, own: MoneyDecision = { kind: 'allow', unknownForMs: 0 }) => {
    const r = await rig();
    await r.ticks(1);
    r.fakes.money.check = async (_run, start) => (start ? seat : own);
    return { r, seen: watched(r) };
  };
  const toLead = (r: Rig): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);

  const seats: readonly [keyof typeof ROUND_WAITS, Partial<MoneyInput>][] = [
    ['other-unknown', { sessions: [ferret('peggie', unread)], next: 'lead' }],
    ['left-unread', { sessions: [ferret('peggie', gone)], next: 'lead' }],
    ['others-reserve', { sessions: full, next: 'lead' }],
    ['own-idle', { sessions: [ferret('nova', { ...run, usdMicros: 2_800_000 })], settleTight: true, next: 'lead' }],
    ['own-idle', { sessions: [ferret('nova', { ...run, usdMicros: 2_500_000 })], settleTight: true, next: 'lead' }],
    ['runs-of-day', { runs: Array.from({ length: 50 }, (_, n) => ({ ...run, generation: n + 10 })) }],
  ];
  for (const [index, [reason, patch]] of seats.entries())
    test(`${String(index + 1)} ${reason}: named, told to the lead once, in the words of its row`, async () => {
      const { r, seen } = await answering(refusal(patch));
      await r.ticks(5);
      expect(seen).toEqual(Array.from({ length: 5 }, () => ({ waits: reason }) as StepOutcome));
      expect(toLead(r)).toHaveLength(1);
      expect(toLead(r)[0]).toMatch(ROUND_WAITS[reason].words);
      expect(toLead(r)[0]).not.toContain('..');
      expect(r.fakes.started).toHaveLength(0);
    });

  test('task-unread: the Board does not answer at a start: named, and told once', async () => {
    const w = await moneyWorld();
    w.deps.facts = async () => undefined;
    const { r, seen } = await answering(await w.money.check(w.run, true, 'seat-1'));
    await r.ticks(3);
    expect(seen).toEqual(Array.from({ length: 3 }, () => ({ waits: 'task-unread' }) as StepOutcome));
    expect(toLead(r)).toHaveLength(1);
    expect(toLead(r)[0]).toMatch(ROUND_WAITS['task-unread'].words);
  });

  test('the run’s own unread ferret, or Usage off: named, and nobody is told (its end is the telling)', async () => {
    for (const patch of [{ sessions: [ferret('nova', { ...unread, ...run })] }, { day: undefined }]) {
      const own = refusal({ ...patch, start: false, next: 'lead' });
      const { r, seen } = await answering({ kind: 'allow', unknownForMs: 0 }, own);
      await r.ticks(5);
      expect(seen).toEqual(Array.from({ length: 5 }, () => ({ waits: 'spend-unknown' }) as StepOutcome));
      expect(toLead(r)).toHaveLength(0);
      const over = refusal({ ...patch, start: false, unknownForMs: MONEY_UNKNOWN_GRACE_MS });
      expect(over.kind).toBe('stop');
      expect(over.sentence).toMatch(ROUND_WAITS['spend-unknown'].words);
    }
  });

  test('the same before the first round is open: named, no round, nobody told', async () => {
    const r = await rig();
    const own = refusal({ sessions: [ferret('nova', { ...unread, ...run })], start: false, next: 'lead' });
    r.fakes.money.check = async () => own;
    const seen = watched(r);
    await r.ticks(2);
    expect(seen).toEqual([{ waits: 'spend-unknown' }, { waits: 'spend-unknown' }]);
    expect(await r.round()).toBeUndefined();
    expect(toLead(r)).toHaveLength(0);
  });

  test('a decision that is already a stop is a plain no: the stop is told, never also "waits to start"', async () => {
    const { r, seen } = await answering(
      refusal({
        sessions: [ferret('nova', { ...run, live: false, endedAt: 500, usdMicros: 2_800_000 })],
        settleTight: true,
      }),
    );
    await r.ticks(3);
    expect(seen).toEqual(Array.from({ length: 3 }, () => ({ waits: 'money-says-no' }) as StepOutcome));
    expect(toLead(r)).toHaveLength(0);
  });

  test('a second money reason is a second line: first unread, then only reserves', async () => {
    const { r } = await answering(refusal({ sessions: [ferret('peggie', unread)], next: 'lead' }));
    await r.ticks(3);
    const reserves = refusal({ sessions: full, next: 'lead' });
    r.fakes.money.check = async (_run, start) => (start ? reserves : { kind: 'allow', unknownForMs: 0 });
    await r.ticks(3);
    expect(toLead(r)).toHaveLength(2);
    expect(toLead(r)[0]).toContain('We do not know yet what peggie has spent.');
    expect(toLead(r)[1]).toContain('set aside for ferrets that have already started');
  });

  test('every reason the runner owns is returned somewhere in it', async () => {
    const text = await Bun.file(new URL('../../daemon/lib/rounds/runner.ts', import.meta.url)).text();
    const missing = Object.entries(ROUND_WAITS)
      .filter(([key, row]) => row.where === 'runner' && !text.includes(`'${key}'`))
      .map(([key]) => key);
    expect(missing).toEqual([]);
  });
});

describe('a project has no day limit of its own unless somebody set one', () => {
  const plain = { limits: usual, sessions: [ferret('nova', { usdMicros: 40_000_000 })] };
  test('$40 on a computer that allows $40: one answer, by the computer, never by the project', () => {
    const over = refusal({ ...plain, start: false });
    expect(over.kind).toBe('stop');
    expect(over.bound?.scope).toBe('machine-day');
    expect(over.sentence).toBe('All loops on this computer used $40.00 today. Their limit is $40.00 a day.');
    // Without the computer's own limit nothing at all speaks for the project.
    const free = { ...usual, machineUsdPerDay: { value: 1_000, setBy: 'machine' as const } };
    expect(decideMoney(input({ ...plain, limits: free, start: false })).kind).toBe('allow');
  });
  test('the same for runs a day; a limit somebody did set still holds and names the project', () => {
    const runs = Array.from({ length: 150 }, (_, n) => ({ ...other, generation: n + 1 }));
    expect(refusal({ limits: usual, runs }).sentence).toStartWith('This computer has used its 150 runs for today.');
    const set = { ...usual, projectRunsPerDay: { value: 20, setBy: 'project' as const } };
    expect(refusal({ limits: set, runs: runs.slice(0, 20) }).sentence).toStartWith('This project has used its 20 runs');
    expect(refusal({ limits, sessions: [ferret('nova', { usdMicros: 10_000_000 })], start: false }).sentence).toBe(
      'This project used $10.00 today. Its limit is $10.00 a day.',
    );
  });
});

test('p: just under a limit, those that left are named only when they alone make it final', () => {
  const left = (id: string): MoneySession =>
    ferret(id, { ...run, live: false, endedAt: 500, closed: true, finalPartial: true, usdMicros: 0 });
  const mine = (id: string, usdMicros = 0): MoneySession => ferret(id, { ...run, usdMicros });
  const at = { settleTight: true, liveWaitedOut: true, limits: usual } as const;
  // $2.20 of $3.00, a reserve is $0.30: the one that left and the seat reach $2.80, so two living ones are what fills it.
  const beside = refusal({ ...at, sessions: [left('peggie'), mine('nova', 2_200_000), mine('kit')] });
  expect(beside.kind).toBe('stop');
  expect(beside.sentence).toContain("The rest is set aside for this task's ferrets that have already started.");
  // $2.50: the one that left and the seat alone reach $3.10.
  const alone = refusal({ ...at, sessions: [left('peggie'), mine('nova', 2_500_000)] });
  expect(alone.kind).toBe('stop');
  expect(alone.sentence).toContain('because the last costs of 1 ferret could not be read');
});

describe('a ferret whose record is damaged (Ferrets leaves it out and its list is not whole)', () => {
  type World = Awaited<ReturnType<typeof moneyWorld>>;
  const damaged = async (usd: readonly [nova: number, wren: number]): Promise<World> => {
    const w = await moneyWorld();
    const known = await w.deps.facts('F12');
    if (known === undefined) throw new Error('no facts');
    w.deps.facts = async () => ({ ...known, specVersion: 1, specDigest: '1:invented', specApproved: true });
    await w.add('nova', usd[0]);
    await w.add('wren', usd[1]);
    const get = w.ferrets.get.bind(w.ferrets);
    w.ferrets.get = async id => (id === 'wren' ? undefined : await get(id));
    (w.ferrets as { rosterComplete: unknown }).rosterComplete = async () => false;
    (w.ferrets as { unreadableRecords: unknown }).unreadableRecords = async () => new Set(['wren']);
    await elapse(w, 12 * 60_000, async () => await w.money.tick());
    await w.money.tick();
    return w;
  };

  test('it is closed with an end, so it counts today and on no later day', async () => {
    const w = await damaged([0.1, 2.6]);
    const wren = await w.store.member('wren');
    expect(wren).toMatchObject({ closed: true, finalPartial: true, detached: 0 });
    expect(wren?.endedAt).toBeLessThanOrEqual(w.r.fakes.now);
    const other = () => ({ ...w.run, task: 'F99', generation: 1, startedAt: w.r.fakes.now });
    const day = { value: 2.5, setBy: 'machine' as const };
    const limits = w.deps.limits();
    w.deps.limits = () => ({ ...limits, machineUsdPerDay: day });
    const today = await w.money.check(other(), true);
    expect(today.kind === 'allow' ? 'allow' : today.sentence).toContain('today');
    w.r.fakes.advance(36 * 60 * 60_000);
    const later = await w.money.check(other(), true);
    expect(later.kind === 'allow' ? 'allow' : later.sentence).toBe('allow');
  });

  test('a stop with an AMOUNT says it on the card too, also after a restart, and Take out ends it', async () => {
    const w = await damaged([3.1, 0.4]);
    const [stop] = await w.store.stops();
    expect(stop).toMatchObject({ scope: 'run', limitUsd: 3 });
    const words =
      'We could not end `wren`: its record cannot be read. It may still run and spend. Take it out of this run to go on.';
    const page = async (money: MoneyService) =>
      await moneyRecovery({
        money,
        store: w.store,
        runs: w.r.runs,
        ferrets: w.ferrets,
        board: {
          facts: w.deps.facts,
          hold: async () => ({
            stage: 'stalled',
            title: 'Sort the pine ledger',
            hold: { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' },
          }),
        },
      }).read(stop?.key ?? '');
    for (const money of [w.money, new MoneyService(w.deps)])
      expect((await page(money)).runs[0]).toMatchObject({ sentence: words, recovery: 'unknown' });
    await w.money.detach('F12', await w.money.snapshot('F12'), 'wren');
    expect((await page(w.money)).runs[0]?.sentence).not.toContain('could not end');
  });
});

describe('the card names the ferret that holds it NOW, and only one of its own run can be taken out there', () => {
  const inner: Partial<MoneySession> = { usdMicros: 600_000, unknown: 'agents', because: 'inner-agents' };
  const next = { ...run, generation: run.generation + 1 };

  test('another task’s ferret whose run has the same number is not offered', () => {
    const damaged: Partial<MoneySession> = { usdMicros: 100_000, unknown: 'damaged', because: 'record-unread' };
    for (const what of [inner, damaged]) {
      const mine = refusal({
        run: next,
        sessions: [ferret('peggie', { ...what, task: run.task, generation: run.generation })],
        next: 'card',
      });
      const theirs = refusal({
        run: next,
        sessions: [ferret('peggie', { ...what, task: 'F99', generation: run.generation })],
        next: 'card',
      });
      expect(mine.sentence).toContain('out of this run');
      expect(theirs.sentence).toContain('peggie');
      expect(theirs.sentence).not.toContain('out of this run');
    }
  });

  type World = Awaited<ReturnType<typeof moneyWorld>>;
  const world = async (): Promise<World> => {
    const w = await moneyWorld();
    const known = await w.deps.facts('F12');
    if (known === undefined) throw new Error('no facts');
    w.deps.facts = async () => ({ ...known, specVersion: 1, specDigest: '1:invented', specApproved: true });
    return w;
  };
  const card = async (w: World): Promise<string | undefined> => {
    const [stop] = await w.store.stops();
    const page = await moneyRecovery({
      money: w.money,
      store: w.store,
      runs: w.r.runs,
      ferrets: w.ferrets,
      board: {
        facts: w.deps.facts,
        hold: async () => ({
          stage: 'stalled',
          title: 'Sort the pine ledger',
          hold: { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' },
        }),
      },
    }).read(stop?.key ?? '');
    return page.runs[0]?.sentence;
  };
  const called = (w: World, id: string): void => {
    const record = w.records.get(id);
    if (record !== undefined) w.records.set(id, { ...record, name: id });
  };

  test('a stop at the amount does not hide that a ferret started agents of its own', async () => {
    const w = await world();
    await w.add('peggie', 3.1);
    called(w, 'peggie');
    w.inner.set('peggie', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
    await w.money.tick();
    expect((await w.store.stops())[0]?.scope).toBe('run');
    expect(await card(w)).toBe(
      'peggie started agents of its own, and we cannot see what they spent. No new ferret may start until that is settled. Take it out of this run to go on.',
    );
  });

  test('taken out: the card no longer names it, but the ferret of another task that holds it now', async () => {
    const w = await world();
    await w.add('peggie', 0.5);
    called(w, 'peggie');
    w.inner.set('peggie', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
    await elapse(w, 5 * 60_000 + 30_000, async () => await w.money.tick());
    await w.money.tick();
    expect((await w.store.stops())[0]).toMatchObject({ because: 'inner-agents', ferrets: ['peggie'] });
    expect(await card(w)).toContain('Take it out of this run, then press Go on.');
    await w.add('wren', 0.1);
    called(w, 'wren');
    const wren = w.records.get('wren');
    if (wren === undefined) throw new Error('no wren');
    await w.store.closeMembership({ ...(await w.store.member('wren')) } as never, 100_000, false, true);
    w.records.set('wren', { ...wren, name: 'wren', loopRun: { task: 'F99', generation: w.run.generation } } as never);
    await w.store.admit({
      id: 'wren',
      task: 'F99',
      generation: w.run.generation,
      project: w.run.project,
      startedAt: w.r.fakes.now,
      endedAt: null,
      live: true,
    });
    w.inner.set('wren', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
    await w.money.detach('F12', await w.money.snapshot('F12'), 'peggie');
    const now = await card(w);
    expect(now).toContain('wren started agents of its own');
    expect(now).not.toContain('peggie');
    expect(now).not.toContain('out of this run');
  });

  test('while a ferret of the run still works, the card says "Stopping" as a fact of its own', async () => {
    const w = await world();
    await w.add('peggie', 3.1);
    (w.ferrets as { stop: unknown }).stop = async () => {};
    await w.money.tick();
    expect(await w.money.snapshot('F12')).toMatchObject({
      stopping: true,
      allowAvailable: false,
      sentence: 'Stopping. This takes a few seconds.',
    });
  });

  test('closed with a whole figure and damaged later: its end was seen, so nothing is "Stopping" for ever', async () => {
    const w = await world();
    await w.add('peggie', 3.1);
    await w.money.tick();
    w.r.fakes.advance(1_000);
    w.spends.set('peggie', { ...(w.spends.get('peggie') as object), readAtMs: w.r.fakes.now } as never);
    await elapse(w, 60_000, async () => await w.money.tick());
    await w.money.tick();
    const closed = await w.store.member('peggie');
    expect(closed).toMatchObject({ closed: true, finalPartial: false });
    w.ferrets.get = async () => undefined;
    (w.ferrets as { rosterComplete: unknown }).rosterComplete = async () => false;
    const snapshot = await w.money.snapshot('F12');
    expect(snapshot.stopping).toBeUndefined();
    expect(snapshot.allowAvailable).toBe(true);
  });
});
