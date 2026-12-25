/**
 * The REAL Usage reader and the REAL money service together, on a fake clock: bun scripts/test/loop-money/old-figure.ts
 *
 * One loop with four members on a computer where forty other ferrets are running and a page asks for all of them every second; every
 * read of a transcript takes three seconds (the worst case). For fifteen minutes the money job looks every 15 seconds. The row says what no
 * unit test of one half can: the loop is never stopped for an old figure, the highest age of a member's figure stays under 75 seconds, and
 * the others (what lists and the login budgets read) are not made older than they are without a loop, or by how much.
 *
 * It lives here and not in a package because a package test may not import both plugins' internals; the walk beside it loads both already.
 * Needs no network, no account and no model. Prints both numbers and exits 1 when a stop happened or a figure got too old.
 */
import { strict as assert } from 'node:assert';
import type { FerretId, FerretSummary } from '../../../packages/core/ferrets/contract/index.ts';
import { err, ok } from '../../../packages/std/src/index.ts';
import { FoldReads, type FoldStore } from '../../../packages/plugins/usage/daemon/lib/context/fold-reads.ts';
import type { FerretFold } from '../../../packages/plugins/usage/daemon/lib/context/fold-state.ts';
import { SessionSpendReader } from '../../../packages/plugins/usage/daemon/lib/context/session-spend.ts';
import { CATALOG, message, usage } from '../../../packages/plugins/usage/tests/support/context-fixtures.ts';
import { moneyWorld } from '../../../packages/plugins/loops/tests/support/money-world.ts';

const MiB = 1024 * 1024;
const MEMBERS = ['member-1', 'member-2', 'member-3', 'member-4'];
const MINUTES = 15;
/** A figure older than this makes a member's spend unknown (Loops' MONEY_STALE_MS). */
const OLD_MS = 75_000;

const pageEvents = (page: number) => [
  message(page * 10, 'user', 10),
  usage(page * 10 + 1, { messageId: `m-${String(page)}` }),
];

/** `without`: no loop at all; `loop`: the money job asks for its members FIRST (as built); `plain`: the same job without the first (the control: it must fail). */
type Mode = 'without' | 'loop' | 'plain';

async function scene(mode: Mode, others: readonly string[], stopped: readonly string[]) {
  let nowOf = () => 0;
  // The reader is built before the world: the world's clock is the reader's clock.
  const slots: (() => void)[] = [];
  const stored = new Map<string, FerretFold>();
  const sizes = new Map<string, number>();
  for (const name of [...MEMBERS, ...others, ...stopped]) sizes.set(name, 4 * MiB);
  const store: FoldStore = {
    read: async ferret => stored.get(ferret),
    write: async (ferret, fold) => void stored.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold),
  };
  const summary = (name: string, state: 'working' | 'stopped'): FerretSummary =>
    ({
      id: name as FerretId,
      name,
      harness: 'claude-code',
      state,
      createdAt: new Date(0).toISOString(),
    }) as unknown as FerretSummary;
  const reads = new FoldReads({
    events: async (ferret, options) => {
      if (!options.validateOnly) await new Promise<void>(resolve => slots.push(resolve));
      const size = sizes.get(ferret);
      if (size === undefined) return err({ code: 'not_found', message: 'none' });
      const from = options.from ?? 0;
      const end = options.validateOnly ? from : Math.min(size, from + (options.maxBytes ?? 0));
      const page = Math.floor(from / (4 * MiB));
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: `f-${ferret}`,
        from,
        end,
        size,
        events: end > from ? pageEvents(page) : [],
      });
    },
    store,
    nowMs: () => nowOf(),
    yieldToLoop: async () => await new Promise(resolve => setImmediate(resolve)),
    pageBytes: 4 * MiB,
  });
  const reader = new SessionSpendReader({
    reads,
    list: async () => [
      ...[...MEMBERS, ...others].map(name => summary(name, 'working')),
      ...stopped.map(name => summary(name, 'stopped')),
    ],
    rates: async () => CATALOG,
    nowMs: () => nowOf(),
    yieldToLoop: async () => await new Promise(resolve => setImmediate(resolve)),
  });
  const w = await moneyWorld({
    sessionSpend: async (ids: readonly string[], asked?: { readonly first?: true }) =>
      reader.spend(ids, undefined, mode === 'plain' ? undefined : asked),
  });
  nowOf = () => w.r.fakes.now;
  for (const id of MEMBERS) await w.add(id, 0);
  // The 4 members of ONE loop are real members of its run; the reader knows them as running ferrets too.
  let memberAge = 0;
  let otherAge = 0;
  let unread = 0;
  for (let second = 1; second <= MINUTES * 60; second += 1) {
    w.r.fakes.advance(1000);
    // A page asks for every running ferret and the stopped ones at the same moment, every second, and says nothing of "first".
    reader.spend([...others, ...stopped]);
    if (mode !== 'without' && second % 15 === 0) await w.money.tick();
    if (second % 3 === 0) slots.shift()?.();
    for (let hop = 0; hop < 4; hop += 1) await new Promise(resolve => setImmediate(resolve));
    if (second > 120) {
      if (mode !== 'without')
        for (const name of MEMBERS) {
          const got = reader.peek([name]).get(name);
          const at = got !== undefined && 'readAtMs' in got ? got.readAtMs : undefined;
          memberAge = Math.max(memberAge, at === undefined ? Number.POSITIVE_INFINITY : w.r.fakes.now - at);
        }
      for (const name of others) {
        const got = reader.peek([name]).get(name);
        const at = got !== undefined && 'readAtMs' in got ? got.readAtMs : undefined;
        if (at !== undefined) otherAge = Math.max(otherAge, w.r.fakes.now - at);
      }
    }
  }
  for (const name of others) if (reader.peek([name]).get(name)?.status === 'pending') unread += 1;
  for (const release of slots) release();
  return { memberAge, otherAge, unread, stops: (await w.store.stops()).length, stopped: [...w.stopped] };
}

const rows = [
  { name: '40 running ferrets', others: 40, stopped: 0 },
  { name: '100 running and 300 stopped', others: 100, stopped: 300 },
] as const;
let failed = false;
for (const row of rows) {
  const others = Array.from({ length: row.others }, (_, n) => `running-${String(n)}`);
  const stopped = Array.from({ length: row.stopped }, (_, n) => `stopped-${String(n)}`);
  const without = await scene('without', others, stopped);
  const loop = await scene('loop', others, stopped);
  console.log(
    `${row.name}: others read about every ${String(without.otherAge / 1000)} s without a loop, ${String(loop.otherAge / 1000)} s with one loop of 4 members; ` +
      `highest age of a member's figure ${String(loop.memberAge / 1000)} s (limit ${String(OLD_MS / 1000)} s); stops ${String(loop.stops)}; ` +
      `others never read: ${String(loop.unread)}`,
  );
  if (loop.memberAge >= OLD_MS || loop.stops > 0 || loop.stopped.length > 0) failed = true;
}
// The control: the same loop and the same computer, but the money job does not ask for its members first. It must be stopped, or a
// member's figure must get older than 75 s: else the rows above prove nothing.
const control = await scene(
  'plain',
  Array.from({ length: 40 }, (_, n) => `running-${String(n)}`),
  [],
);
console.log(
  `control (no 'first', 40 running): highest age of a member's figure ${String(control.memberAge / 1000)} s; stops ${String(control.stops)}`,
);
assert(control.memberAge >= OLD_MS || control.stops > 0, 'the control did not fail: the rows above prove nothing');
assert(!failed, 'a loop was stopped for an old figure, or a member figure got older than 75 s');
console.log('OK: the real reader and the real money service together: no stop, no old figure.');
