import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { MachineHold } from '@ferretry/kernel/contract';
import { AGENT_ORIGIN, FerretLoopRunFiles, type FerretId, type StartRequest } from '../../../../contract/index.ts';
import type { QueuedStart } from '../../../../contract/state/start-queue.state.ts';
import { FAKE_HARNESS_FACTS, FakeHarness, ferretId, T0 } from '../../../../contract/testing/index.ts';
import { loopStampStore } from '../../../../daemon/lib/ferrets/loop-stamp.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import { StartQueueTick } from '../../../../daemon/lib/ferrets/start-queue-tick.ts';
import { additivesFixture } from './additives-fixture.ts';

const run = { task: 'F12', generation: 1, home: 'invented-home' };
const HELD: MachineHold = { reason: 'memory', holdStarts: true, shedOptional: true };
const OPEN: MachineHold = { reason: 'healthy', holdStarts: false, shedOptional: false };
const ASK: StartRequest = { folder: '/work', by: 'ferret', prompt: 'do it', parent: ferretId('fern') };
const UNKNOWN = {
  allow: false,
  sentence: 'Loops could not check this run’s money yet.',
  refusal: { kind: 'unknown', passes: true },
} as const;

type Answer =
  | { allow: true; outside?: true }
  | { allow: false; sentence: string; refusal?: { kind: string; passes?: true } };

/** Members of a run whose start waits in line; Loops answers each member's questions from its own script, the last answer repeating. */
function world(scripts: Readonly<Record<string, readonly Answer[]>>) {
  const f = additivesFixture({ state: 'working' });
  const disk = new MemoryStateFolder();
  const state = disk.port([FerretLoopRunFiles]);
  f.ports.loopStamp = loopStampStore(state, run.home);
  f.ports.after = () => () => {};
  f.ports.stateHomeHolding = async () => undefined;
  const machine = { now: HELD };
  f.ports.machineHold = () => machine.now;
  let next = 0;
  f.ports.newId = () => ferretId(`kid${String(++next)}`);
  f.ports.newName = () => `kid${String(next)}`;
  f.ports.decide = async () => ({ allow: true });
  const asked = new Map<string, number>();
  f.ports.loopStart = () => ({
    admit: async input => {
      const script = scripts[input.ferret] ?? [{ allow: true }];
      const count = asked.get(input.ferret) ?? 0;
      asked.set(input.ferret, count + 1);
      return script[Math.min(count, script.length - 1)] as never;
    },
  });
  const files = new Map<string, QueuedStart>();
  const shown = new Map<string, string>();
  const lineOf = () =>
    new StartLine({
      save: async (ferret, queued) => {
        files.set(ferret, queued);
      },
      read: async ferret => files.get(ferret),
      remove: async ferret => {
        files.delete(ferret);
      },
      show: (ferret, waiting) => {
        if (waiting === undefined) shown.delete(ferret);
        else shown.set(ferret, waiting.condition ?? '');
        f.registry.putQueued(ferret, waiting);
      },
      now: () => T0,
    });
  const line = lineOf();
  f.service.bindStartLine(line);
  const told: string[] = [];
  const tickOf = (on: StartLine) =>
    new StartQueueTick({
      line: on,
      candidates: () => [...files.keys()].map(id => ferretId(id)),
      hold: () => machine.now,
      leadState: () => 'alive',
      release: async ferret => await f.service.releaseOrStay(ferret),
      stop: async ferret => {
        await f.service.stop(ferret, 'now', 'stopped');
      },
      tell: async (_lead, _ferret, text) => {
        told.push(text);
      },
      nameOf: ferret => ferret,
      nowMs: () => Date.parse('2026-12-22T10:06:00.000Z'),
      log: { warn: () => {} },
    });
  const signal = new AbortController().signal;
  return {
    f,
    state,
    machine,
    files,
    shown,
    line,
    lineOf,
    told,
    tickOf,
    signal,
    asked: (id: string) => asked.get(id) ?? 0,
  };
}
const kid = (n: number): FerretId => ferretId(`kid${String(n)}`);

test('a waiting member whose money cannot be answered yet keeps its place; asked once more it starts, once, on that one answer', async () => {
  const w = world({ kid1: [{ allow: true }, UNKNOWN, UNKNOWN, { allow: true }] });
  expect((await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run })).ok).toBe(true);
  expect(w.asked('kid1')).toBe(1);
  expect(await w.f.service.releaseOrStay(kid(1))).toBe('stays');
  expect(await w.f.service.releaseOrStay(kid(1))).toBe('stays');
  expect(w.line.has(kid(1))).toBe(true);
  expect(w.f.registry.get(kid(1))?.state).toBe('starting');
  expect(w.f.runner.starts).toBe(0);
  const released = await w.f.service.releaseQueued(kid(1));
  expect(released).toMatchObject({ result: { ok: true, value: 'kid1' } });
  expect(w.asked('kid1')).toBe(4);
  expect(w.f.runner.starts).toBe(1);
  expect(w.line.has(kid(1))).toBe(false);
});

test('a member the door could not answer yet: its lead\u2019s other helpers are not put to the door in that look, and all start once it is answered', async () => {
  const w = world({ kid1: [{ allow: true }, UNKNOWN, { allow: true }] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  await w.f.service.start(ASK, AGENT_ORIGIN);
  expect(w.line.size()).toBe(2);
  w.machine.now = OPEN;
  const tick = w.tickOf(w.line);
  await tick.run(w.signal); // the first look only rebuilds the line
  await tick.run(w.signal);
  expect(w.line.has(kid(1))).toBe(true);
  expect(w.line.has(kid(2))).toBe(true);
  expect(w.f.runner.starts).toBe(0);
  expect(w.asked('kid1')).toBe(2);
  expect(w.asked('kid2')).toBe(0);
  await tick.run(w.signal); // kid1 answered: it starts (one a look), and so does the other later
  expect(w.line.has(kid(1))).toBe(false);
  expect(w.f.runner.starts).toBe(1);
});

test('a restart between the refusals loses nothing: the line is on disk and the member starts when it is answered', async () => {
  const w = world({ kid1: [{ allow: true }, UNKNOWN, { allow: true }] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  expect(await w.f.service.releaseOrStay(kid(1))).toBe('stays');
  const restarted = w.lineOf();
  await restarted.rebuild([kid(1)]);
  w.f.service.bindStartLine(restarted);
  expect(restarted.has(kid(1))).toBe(true);
  expect(await w.f.service.releaseQueued(kid(1))).toMatchObject({ result: { ok: true } });
  expect(w.f.runner.starts).toBe(1);
});

test('a refusal that is not passing settles the start once and tells its lead once', async () => {
  const refusal = { allow: false, sentence: 'Used $3.10 of the $3.00.', refusal: { kind: 'needs-yes' } } as const;
  const w = world({ kid1: [{ allow: true }, refusal] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  w.machine.now = OPEN;
  const tick = w.tickOf(w.line);
  await tick.run(w.signal);
  await tick.run(w.signal);
  await tick.run(w.signal);
  expect(w.f.registry.get(kid(1))?.state).toBe('stopped');
  expect(w.line.has(kid(1))).toBe(false);
  expect(w.f.runner.starts).toBe(0);
  expect(w.told).toHaveLength(1);
  expect(w.told[0]).toContain('Used $3.10 of the $3.00.');
});

test('a run stopped for money while its member waits takes the member out of the line: it never launches', async () => {
  const w = world({ kid1: [{ allow: true }, UNKNOWN] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  expect(await w.f.service.releaseOrStay(kid(1))).toBe('stays');
  await w.f.service.stop(kid(1), 'now', 'the money limit stopped the run');
  expect(w.line.has(kid(1))).toBe(false);
  expect(w.f.registry.get(kid(1))?.state).toBe('stopped');
  expect(await w.f.service.releaseQueued(kid(1))).toBeUndefined();
  expect(w.f.runner.starts).toBe(0);
});

test('an ordinary waiting start is never put to the money door', async () => {
  const w = world({});
  await w.f.service.start(ASK, AGENT_ORIGIN);
  const released = await w.f.service.releaseQueued(kid(1));
  expect(released).toMatchObject({ result: { ok: true } });
  expect(w.asked('kid1')).toBe(0);
});

test('a member answered as outside its run before it leaves the line keeps no membership', async () => {
  const w = world({ kid1: [{ allow: true }, { allow: true, outside: true }] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  const released = await w.f.service.releaseQueued(kid(1));
  expect(released).toMatchObject({ result: { ok: true } });
  expect(w.f.registry.get(kid(1))?.loopRun).toBeUndefined();
  expect(await w.state.read(FerretLoopRunFiles, kid(1))).toMatchObject({ ok: true, value: { state: 'ended' } });
});

test('a waiting member with a damaged mark is refused as before, not kept in the line for ever', async () => {
  const w = world({ kid1: [{ allow: true }] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  const disk = new MemoryStateFolder();
  disk.plant(FerretLoopRunFiles, '{', kid(1));
  w.f.ports.loopStamp = loopStampStore(disk.port([FerretLoopRunFiles]), run.home);
  const released = await w.f.service.releaseQueued(kid(1));
  expect(released).not.toBe('stays');
  expect(released).toMatchObject({ result: { ok: false } });
});

test('a refusal the door itself calls passing (only other ferrets’ reserves fill the limit) keeps the member in the line; a final one settles it', async () => {
  const room = {
    allow: false,
    sentence: 'Other ferrets’ reserves fill the limit.',
    refusal: { kind: 'needs-yes', passes: true },
  } as const;
  const final = { allow: false, sentence: 'No room for another ferret.', refusal: { kind: 'needs-yes' } } as const;
  const w = world({ kid1: [{ allow: true }, room, { allow: true }], kid2: [{ allow: true }, final] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  expect(await w.f.service.releaseOrStay(kid(1))).toBe('stays');
  expect(w.line.has(kid(1))).toBe(true);
  expect(await w.f.service.releaseOrStay(kid(1))).toMatchObject({ result: { ok: true, value: 'kid1' } });
  expect(w.f.runner.starts).toBe(1);
  const settled = await w.f.service.releaseOrStay(kid(2));
  expect(settled).not.toBe('stays');
  expect(settled).toMatchObject({ result: { ok: false } });
  expect(w.line.has(kid(2))).toBe(false);
  expect(w.f.runner.starts).toBe(1);
});

test('a refusal of kind unknown WITHOUT the door’s word that it passes is final: settled once, its lead told once (a damaged mark)', async () => {
  const damaged = {
    allow: false,
    sentence: 'The mark of this run is damaged.',
    refusal: { kind: 'unknown' },
  } as const;
  const w = world({ kid1: [{ allow: true }, damaged] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  w.machine.now = OPEN;
  const tick = w.tickOf(w.line);
  await tick.run(w.signal);
  await tick.run(w.signal);
  await tick.run(w.signal);
  expect(w.f.registry.get(kid(1))?.state).toBe('stopped');
  expect(w.line.has(kid(1))).toBe(false);
  expect(w.f.runner.starts).toBe(0);
  expect(w.told).toHaveLength(1);
});

test('a member the money door holds says so in its waiting words (memory only), and the words go when it leaves', async () => {
  const w = world({ kid1: [{ allow: true }, UNKNOWN, { allow: true }] });
  await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  expect(w.shown.get('kid1')).toContain('waiting for memory');
  expect(await w.f.service.releaseOrStay(kid(1))).toBe('stays');
  expect(w.shown.get('kid1')).toBe('waiting for the money check of its task: you are next');
  expect(JSON.stringify([...w.files.values()])).not.toContain('money check');
  await w.f.service.releaseOrStay(kid(1));
  expect(w.shown.has('kid1')).toBe(false);
});

test('a start of a loop member on a harness that does not say what its agents do is refused with its OWN code (certain, never a money wait), and Loops is not asked', async () => {
  const w = world({});
  const { agentsInside: _a, spendLive: _l, ...silent } = FAKE_HARNESS_FACTS;
  const quiet = new FakeHarness('claude-code', '/home/agent-homes', silent);
  w.f.ports.harness = () => quiet;
  const answer = await w.f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });
  expect(answer.ok).toBe(false);
  if (!answer.ok) {
    expect(answer.error.code).toBe('harness_no_member');
    expect(answer.error.reason).toContain('cannot be used in a loop yet');
    expect('money' in answer.error).toBe(false);
  }
  expect(w.asked('kid1')).toBe(0);
  // The same start outside a run is untouched.
  expect((await w.f.service.start(ASK, AGENT_ORIGIN)).ok).toBe(true);
});
