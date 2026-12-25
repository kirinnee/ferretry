/**
 * One stop, one sentence: the item on the agenda, the card behind it and the message to the lead say the SAME stored words for every kind
 * of stop. Only the way on is added, each in its own place.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MONEY_SETTLED_ITEM } from '../../contract/money-words.ts';
import { ROUND_TIMES } from '../../contract/round-run.ts';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import { moneyRecovery } from '../../daemon/lib/rounds/money-recovery.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';

type World = Awaited<ReturnType<typeof moneyWorld>>;

async function world(): Promise<World> {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  const approved = { ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true };
  w.deps.facts = async () => approved;
  w.r.fakes.task = approved;
  return w;
}
const end = (w: World, id: string): void => {
  const record = w.records.get(id);
  if (record === undefined) throw new Error(`no ${id}`);
  w.records.set(id, { ...record, state: 'stopped', stateAt: new Date(w.r.fakes.now).toISOString() } as never);
  w.r.fakes.advance(1_000);
};
const fresh = (w: World, id: string): void => {
  w.spends.set(id, { ...(w.spends.get(id) as object), readAtMs: w.r.fakes.now } as never);
};
const limit = (w: World, patch: object): void => {
  const usual = w.deps.limits();
  w.deps.limits = () => ({ ...usual, ...patch });
};

const RECORD =
  'Stopped. We could not end Invented (`builder`): its record cannot be read. It may still run and spend. Take it out of this run to go on.';
const SETTLED = 'Stopped: Invented went on in a new conversation, so we cannot say exactly what it spent.';
const AGENTS =
  'Stopped: Invented started agents of its own, and we cannot see what they spent. Take it out of this run, then press Go on.';
const AGENTS_UNREAD =
  'Stopped: we could not read whether Invented started agents of its own. Take it out of this run, then press Go on.';
/** What the card needs of the board: the task stalled on this stop, and the owner has not answered. */
const cardOf = (w: World) =>
  moneyRecovery({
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
        lastReason: 'money stop',
      }),
    },
  });
const kinds: readonly [string, string, (w: World) => Promise<void>][] = [
  [
    'the limit of one run is reached',
    'Used $3.10. The limit for one run is $3.00.',
    async w => {
      await w.add('builder', 3.1);
      await w.money.tick();
    },
  ],
  [
    'the amount of the spec is reached',
    'Used $3.10. The spec allows $2.00.',
    async w => {
      limit(w, { runUsd: { value: 2, setBy: 'spec' }, loopUsdPerDay: { value: 2, setBy: 'spec' } });
      await w.add('builder', 3.1);
      await w.money.tick();
    },
  ],
  [
    'a day limit is reached',
    'This project used $2.50 today. Its limit is $2.00 a day.',
    async w => {
      limit(w, { projectUsdPerDay: { value: 2, setBy: 'project' } });
      await w.add('builder', 2.5);
      await w.money.tick();
    },
  ],
  [
    'too little is left for one more',
    'Used $2.80 of $3.00. The $0.20 left is too little to start the next ferret.',
    async w => {
      await w.add('builder', 2.8);
      end(w, 'builder');
      fresh(w, 'builder');
      await w.money.tick();
      await w.money.check(w.run, true, 'seat-2');
      await w.money.tick();
    },
  ],
  [
    'this task’s own ferrets fill the rest',
    "Used $2.50 of $3.00. The rest is set aside for this task's ferrets that have already started. When they are done, press Go on here.",
    async w => {
      await w.add('builder', 2.4);
      end(w, 'builder');
      fresh(w, 'builder');
      await w.add('reviewer', 0.1);
      await w.money.check(w.run, true, 'seat-2');
      await elapse(w, ROUND_TIMES.reviewMs + 30_000, async () => fresh(w, 'reviewer'));
      fresh(w, 'reviewer');
      await w.money.check(w.run, true, 'seat-2');
      await w.money.tick();
    },
  ],
  [
    'this task’s own ferrets hold their reserves at $2.69 of $3.00',
    "Used $2.69 of $3.00. The rest is set aside for this task's ferrets that have already started. When they are done, press Go on here.",
    async w => {
      await w.add('builder', 2.59);
      end(w, 'builder');
      fresh(w, 'builder');
      await w.add('reviewer', 0.1);
      await w.money.check(w.run, true, 'seat-2');
      await elapse(w, ROUND_TIMES.reviewMs + 30_000, async () => fresh(w, 'reviewer'));
      fresh(w, 'reviewer');
      await w.money.check(w.run, true, 'seat-2');
      await w.money.tick();
    },
  ],
  [
    'this task’s own ferrets hold their reserves at $2.70 of $3.00',
    'Used $2.70 of $3.00. The $0.30 left is too little to start the next ferret.',
    async w => {
      await w.add('builder', 2.6);
      end(w, 'builder');
      fresh(w, 'builder');
      await w.add('reviewer', 0.1);
      await w.money.check(w.run, true, 'seat-2');
      await elapse(w, ROUND_TIMES.reviewMs + 30_000, async () => fresh(w, 'reviewer'));
      fresh(w, 'reviewer');
      await w.money.check(w.run, true, 'seat-2');
      await w.money.tick();
    },
  ],
  [
    'this task’s own ferrets hold their reserves at $2.71 of $3.00',
    'Used $2.71 of $3.00. The $0.29 left is too little to start the next ferret.',
    async w => {
      await w.add('builder', 2.61);
      end(w, 'builder');
      fresh(w, 'builder');
      await w.add('reviewer', 0.1);
      await w.money.check(w.run, true, 'seat-2');
      await elapse(w, ROUND_TIMES.reviewMs + 30_000, async () => fresh(w, 'reviewer'));
      fresh(w, 'reviewer');
      await w.money.check(w.run, true, 'seat-2');
      await w.money.tick();
    },
  ],
  [
    'the record of a ferret cannot be read for five minutes',
    RECORD,
    async w => {
      await w.add('builder', 0.5);
      const get = w.ferrets.get.bind(w.ferrets);
      w.ferrets.get = async id => {
        if (id === 'builder') throw new Error('invented: the record is damaged');
        return await get(id);
      };
      await w.money.tick();
      await elapse(w, 5 * 60_000 + 30_000, async () => await w.money.tick());
      await w.money.tick();
    },
  ],
  [
    'a ferret started agents of its own',
    AGENTS,
    async w => {
      await w.add('builder', 0.5);
      w.inner.set('builder', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
      await w.money.tick();
      await elapse(w, 5 * 60_000 + 30_000, async () => await w.money.tick());
      await w.money.tick();
    },
  ],
  [
    'the files that would show agents of its own cannot be read',
    AGENTS_UNREAD,
    async w => {
      await w.add('builder', 0.5);
      w.inner.set('builder', { files: 0, unreadable: true });
      await w.money.tick();
      await elapse(w, 5 * 60_000 + 30_000, async () => await w.money.tick());
      await w.money.tick();
    },
  ],
  [
    'a ferret that went on in a new conversation (a floor that is final)',
    SETTLED,
    async w => {
      await w.add('builder', 0.5);
      w.spends.set('builder', {
        status: 'partial',
        readAtMs: w.r.fakes.now,
        incompleteBecause: 'earlier-conversation',
        note: 'Figures are a floor: an earlier conversation of this ferret is not counted (its transcript was replaced).',
        turns: 1,
        calls: 1,
        inputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 1,
        cost: { usdMicros: 500_000, unpricedCalls: 0 },
      } as never);
      await w.money.tick();
      await elapse(w, 5 * 60_000 + 30_000, async () => await w.money.tick());
      await w.money.tick();
    },
  ],
  [
    'the settings of the limits cannot be read for five minutes',
    'Stopped: the settings for the loop limits could not be read for five minutes (loops.yaml). Repair the file, then press Go on.',
    async w => {
      await w.add('builder', 0.5);
      w.settings.file = 'loops.yaml';
      await w.money.tick();
      await elapse(w, 5 * 60_000 + 30_000, async () => await w.money.tick());
      await w.money.tick();
    },
  ],
  [
    'a floor that is final AND agents of its own: the agents are said, the floor never hides them',
    AGENTS,
    async w => {
      await w.add('builder', 0.5);
      w.spends.set('builder', {
        status: 'partial',
        readAtMs: w.r.fakes.now,
        incompleteBecause: 'earlier-conversation',
        note: 'Figures are a floor: an earlier conversation of this ferret is not counted (its transcript was replaced).',
        turns: 1,
        calls: 1,
        inputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 1,
        cost: { usdMicros: 500_000, unpricedCalls: 0 },
      } as never);
      w.inner.set('builder', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
      await w.money.tick();
      await elapse(w, 5 * 60_000 + 30_000, async () => await w.money.tick());
      await w.money.tick();
    },
  ],
  [
    'a spend that stays unread for five minutes',
    'Stopped: for five minutes we could not find out what Invented has spent.',
    async w => {
      await w.add('builder', 0.5);
      w.spends.delete('builder');
      await w.money.tick();
      await elapse(w, 5 * 60_000 + 30_000, async () => await w.money.tick());
      await w.money.tick();
    },
  ],
];

describe('the item, the card and the message to the lead say one sentence', () => {
  for (const [what, sentence, drive] of kinds)
    test(what, async () => {
      const w = await world();
      await drive(w);
      const [stop, ...more] = await w.store.stops();
      if (stop === undefined) throw new Error('no stop');
      expect(more).toHaveLength(0);
      expect(stop.sentence).toBe(sentence);
      // The members are stopped and their stops answered, so the card is past "Stopping. This takes a few seconds."
      await w.money.tick();

      const asks = new StubAsksV2Store().view('loops');
      await moneyItems({ displayZone: () => undefined, recoveryPending: async () => true, asks: () => asks }).reconcile(
        [stop],
      );
      const row = (await asks.find({ state: ['open'] })).rows[0];
      const item = row === undefined ? undefined : await asks.show(row.id);
      expect(item?.context?.split('\n')[0], 'the item').toBe(sentence);
      if (
        [RECORD, AGENTS, AGENTS_UNREAD, SETTLED].includes(sentence) ||
        sentence.includes('settings for the loop limits')
      )
        expect(item?.context, 'Usage has nothing to show for it').not.toContain('Usage');
      if (sentence === SETTLED) expect(item?.context).toContain(MONEY_SETTLED_ITEM);

      await w.r.ticks(1);
      const told = w.r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);
      expect(
        told.filter(message => message.includes(sentence)),
        'the lead, once',
      ).toHaveLength(1);
      expect(told, 'and nothing else').toHaveLength(1);

      const recovery = cardOf(w);
      const card = (await recovery.read(stop.key)).runs[0];
      expect(card?.sentence.startsWith(sentence), `the card: ${String(card?.sentence)}`).toBe(true);
    });
});

test('a repaired settings file: the card stops asking for the repair, names what is left, and Go on lets the task start', async () => {
  const w = await world();
  await w.add('builder', 0.5);
  w.settings.file = 'loops.yaml';
  await elapse(w, 6 * 60_000, async () => await w.money.tick());
  await w.money.tick();
  const [stop] = await w.store.stops();
  if (stop === undefined) throw new Error('no stop');
  const card = async () => (await cardOf(w).read(stop.key)).runs[0];
  const broken = await card();
  expect(broken?.sentence).toContain('Repair the file, then press Go on');
  expect(broken?.money?.allowAvailable).toBe(false);

  w.settings.file = undefined;
  fresh(w, 'builder');
  const repaired = await card();
  expect(repaired?.sentence).toBe('May use up to $3.00 more. Press Go on here.');
  expect(repaired?.money?.sentence).toBe('May use up to $3.00 more. Press Go on here.');
  expect(repaired?.money?.allowAvailable).toBe(true);

  w.settings.file = 'loops.yaml';
  expect((await card())?.sentence, 'broken again').toContain('Repair the file, then press Go on');

  w.settings.file = undefined;
  await w.money.allow('F12', await w.money.snapshot('F12'));
  expect((await w.store.run('F12', 1))?.stopKey).toBeNull();
});
