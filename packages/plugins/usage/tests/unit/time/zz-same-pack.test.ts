import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { ok } from '@ferretry/std';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { TimeAnalyzer } from '../../../daemon/lib/time/analyzer.ts';
import { TimeFoldCache } from '../../../daemon/lib/time/cache.ts';
import { TimePackAnalyzer } from '../../../daemon/lib/time/pack.ts';
import { CATALOG, T0 } from '../../support/context-fixtures.ts';
import { Scenario } from '../../support/time-fixtures.ts';
import { TimePackAnalyzer as OldPack } from './old/pack.ts';
import { seeded } from './old/random.ts';

const iso = (seconds: number): string => new Date(T0 + seconds * 1_000).toISOString();

interface Member {
  id: string;
  parent?: string;
  born: number;
  events: ContextEvent[];
  /** How many of its events are written so far (the file's size is this x 100). */
  visible: number;
  state: FerretSummary['state'];
  stateAt: number;
  finishedAt?: number;
}

const GAPS = [1, 2, 5, 30, 600, 5_000];
const COMMANDS = ['test', 'build', 'ci', 'sleep', undefined, undefined];

/** A random transcript of about `events` records: people, replies, calls with results, long waits, calls left open. */
function script(random: () => number, start: number, events: number): ContextEvent[] {
  const s = new Scenario();
  let t = start;
  let n = 0;
  const gap = (): number => {
    t += GAPS[Math.floor(random() * GAPS.length)] as number;
    return t;
  };
  s.person(t);
  while (s.events.length < events) {
    n += 1;
    const roll = random();
    const command = COMMANDS[Math.floor(random() * COMMANDS.length)];
    if (roll < 0.6) {
      s.reply(gap());
      s.call(gap(), `c${String(n)}`, 'Bash', command === undefined ? {} : { command });
      s.result(gap(), `c${String(n)}`, { isError: random() < 0.1 });
    } else if (roll < 0.75) s.reply(gap());
    else if (roll < 0.85) s.person(gap());
    else if (roll < 0.93) {
      s.reply(gap());
      s.call(gap(), `c${String(n)}`, 'Read');
    } else t += 3_600;
  }
  return s.events;
}

function stack(Pack: typeof TimePackAnalyzer | typeof OldPack, members: Member[], clock: { now: number }) {
  const listed = (): FerretSummary[] =>
    members.map(
      member =>
        ({
          id: member.id,
          name: member.id,
          harness: 'claude-code',
          createdAt: iso(member.born),
          stateAt: iso(member.stateAt),
          state: member.state,
          ...(member.parent === undefined ? {} : { parent: member.parent }),
          ...(member.finishedAt === undefined ? {} : { finishedAt: iso(member.finishedAt) }),
        }) as FerretSummary,
    );
  const read = async (ferret: string, options: { from?: number; validateOnly?: boolean } = {}) => {
    const member = members.find(each => each.id === ferret) as Member;
    const end = member.visible * 100;
    const from = options.from ?? 0;
    const base = { v: 1, spendFromOffset: 0, file: 'f', checkpoint: 'c', from, size: end } as const;
    if (options.validateOnly === true) return ok({ ...base, end: from, events: [] } as ContextEventPage);
    return ok({
      ...base,
      end: Math.max(from, end),
      events: member.events.slice(from / 100, member.visible),
    } as ContextEventPage);
  };
  const tick = { nowMs: () => clock.now, yieldToLoop: async () => undefined };
  const costs = new FoldReads({ events: read, store: new MemoryFoldCache(), ...tick, pageBytes: 1 << 24 });
  const analyzer = new TimeAnalyzer({
    events: read,
    costs,
    cache: new TimeFoldCache(),
    get: async id => listed().find(each => each.id === id),
    rates: async () => CATALOG,
    ...tick,
    list: async () => listed(),
  });
  const pack = new Pack({
    analyzer,
    onInvalidated: listener => costs.onInvalidated(listener),
    get: async id => listed().find(each => each.id === id),
    list: async () => listed(),
    rates: async () => CATALOG,
    nowMs: tick.nowMs,
  });
  return pack;
}

const STORIES = Number(process.env.FY_STORIES ?? 300);

test(`pack: the new lane fold and the old one give the same bytes over ${String(STORIES)} random stories`, async () => {
  const random = seeded(1223);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  let steps = 0;
  let long = 0;
  for (let story = 0; story < STORIES; story += 1) {
    const many = story % 10 === 9;
    const count = many ? 10 + Math.floor(random() * 40) : 1 + Math.floor(random() * 5);
    const members: Member[] = [];
    for (let n = 0; n < count; n += 1) {
      const isLong = !many && random() < 0.35;
      const length = isLong
        ? 2_500 + Math.floor(random() * (story % 4 === 0 ? 9_000 : 3_000))
        : 10 + Math.floor(random() * 400);
      const born = n === 0 ? 0 : Math.floor(random() * 200);
      const events = script(random, born, many ? Math.min(length, 400) : length);
      if (events.length > 7_000) long += 1;
      members.push({
        id: n === 0 ? 'lead' : `h${String(n)}`,
        ...(n === 0
          ? {}
          : { parent: n < 3 || random() < 0.5 ? 'lead' : `h${String(1 + Math.floor(random() * (n - 1)))}` }),
        born,
        events,
        visible: Math.min(events.length, 4 + Math.floor(random() * events.length)),
        state: pick(['working', 'working', 'starting', 'idle', 'stopped']),
        stateAt: born + 10,
      });
    }
    const last = Math.max(...members.map(member => iso2(member)));
    const clock = { now: T0 + (last + 5) * 1_000 };
    const fresh = stack(TimePackAnalyzer, members, clock);
    const old = stack(OldPack, members, clock);
    const root = 'lead' as FerretId;
    for (let step = 0; step < 9; step += 1) {
      // what changes between two looks: bytes written, a state, the clock (not at all, 1 ms, 1 s, 10 min, or back)
      for (const member of members) {
        if (random() < 0.3 && member.visible < member.events.length)
          member.visible = Math.min(member.events.length, member.visible + 1 + Math.floor(random() * 6));
        if (random() < 0.08) {
          member.state = pick(['working', 'idle', 'stopped', 'starting'] as const);
          member.stateAt += 1 + Math.floor(random() * 50);
          if (member.state === 'stopped') member.finishedAt = member.stateAt;
        }
      }
      clock.now += pick([0, 0, 1, 1_000, 600_000, -3_000]);
      const reach = random() < 0.15 ? new Set(['lead', 'h1', 'h2']) : undefined;
      const mayRead = (ferret: string): boolean => reach === undefined || reach.has(ferret);
      const breakdown = random() < 0.4;
      const [a, b] = [
        await fresh.analyze(root, mayRead, { breakdown }),
        await old.analyze(root, mayRead, { breakdown }),
      ];
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(fresh.whole(a)).toBe(old.whole(b));
      steps += 1;
    }
  }
  console.log(`SAME stories ${String(STORIES)} looks ${String(steps)} long members ${String(long)}`);
}, 3_000_000);

const iso2 = (member: Member): number => {
  const lastEvent = member.events.at(-1);
  return lastEvent === undefined ? 0 : (Date.parse(lastEvent.at as string) - T0) / 1_000;
};
