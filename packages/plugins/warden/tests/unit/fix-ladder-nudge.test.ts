import { expect, test } from 'bun:test';
import { runLadderNudge, settleNudges } from '../../daemon/lib/fix-ladder-nudge.ts';
import { parseWardenRuntimeState, type WardenRuntimeState } from '../../daemon/lib/state.ts';
import type { StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import { WardenStateFileSchema } from '../../contract/wire.ts';

const NOW = Date.parse('2026-12-20T01:00:00Z');
function world() {
  const w = {
    state: {} as WardenRuntimeState,
    now: NOW,
    launch: 'L1' as string | undefined,
    calls: [] as string[],
    gates: 0,
    refuseAt: 0,
    throwGate: false,
    send: 'delivered' as 'delivered' | 'queued' | 'throw' | 'string' | 'missing',
    lead: 'lead' as 'lead' | 'unsent' | 'throw',
    told: [] as string[],
    writeFail: 0,
    writes: 0,
  };
  const ports: StuckLadderPorts = {
    remedies: {
      interrupt: async () => ({ pressed: true }),
      stop: async () => {},
      nudgeReceipt: async (_id, _message, key) => {
        w.calls.push(key ?? 'no key');
        if (w.send === 'throw') throw new Error('lost');
        if (w.send === 'string') throw 'lost';
        return { delivered: w.send === 'delivered', sendId: key };
      },
    },
    gate: async () => {
      w.gates++;
      if (w.throwGate) throw new Error('unreadable');
      return w.gates === w.refuseAt ? 'held' : undefined;
    },
    launch: async () => w.launch,
    ended: async () => 'live',
    lead: async request => {
      w.told.push(request.causeKey);
      if (w.lead === 'throw') throw new Error('no lead');
      return w.lead;
    },
    journal: { record: () => {} },
    nowMs: () => w.now,
  };
  const write = async (s: WardenRuntimeState) => {
    w.writes++;
    if (w.writes === w.writeFail) throw new Error('disk');
    w.state = s;
  };
  return {
    w,
    ports,
    write,
    run: async (id = 'f') => {
      if (w.send === 'missing') delete (ports.remedies as { nudgeReceipt?: unknown }).nudgeReceipt;
      const pass = await runLadderNudge(ports, id, w.state, write);
      w.state = pass.state;
      return pass;
    },
  };
}

test('a durable nudge reuses its id after a daemon restart and never sends a delivered line twice', async () => {
  const { w, run } = world();
  await run();
  const saved = parseWardenRuntimeState(JSON.parse(JSON.stringify(w.state)));
  w.state = saved;
  const again = await run();
  expect(again.receipt?.delivered).toBe(true);
  expect(w.calls).toHaveLength(1);
  expect(w.state.ladderNudges?.f?.tries).toBe(1);
});
test('a queued nudge is returned as queued without resending it', async () => {
  const { w, run } = world();
  w.send = 'queued';
  await run();
  expect((await run()).receipt?.delivered).toBe(false);
  expect(w.calls).toHaveLength(1);
});
test.each(['throw', 'string', 'missing'] as const)(
  'two %s attempts spend the per-episode budget and end in one durable word',
  async kind => {
    const { w, ports, write, run } = world();
    w.send = kind;
    await run();
    w.now += 10000;
    await run();
    w.state = await settleNudges(ports, w.state, write);
    w.state = await settleNudges(ports, w.state, write);
    await run();
    expect(w.state.ladderNudges?.f?.tries).toBe(2);
    expect(w.state.ladderNudges?.f?.told).toBe(true);
    expect(w.told).toHaveLength(1);
    if (kind !== 'missing') {
      expect(w.calls).toHaveLength(2);
      expect(w.calls[0]).toBe(w.calls[1]);
    }
  },
);
test('a failed call is left alone for its retry wait, and an ambiguous intent keeps the same id', async () => {
  const { w, run } = world();
  w.send = 'throw';
  await run();
  const key = w.state.ladderNudges?.f?.sendId;
  expect((await run()).receipt?.delivered).toBe(false);
  expect(w.calls).toHaveLength(1);
  w.now += 10000;
  w.send = 'delivered';
  await run();
  expect(w.calls).toEqual([key!, key!]);
});
test('a crash after the send leaves a replayable intent instead of a second line', async () => {
  const { w, run } = world();
  w.writeFail = 2;
  await run();
  const key = w.calls[0];
  w.now += 10000;
  await run();
  expect(w.calls).toEqual([key!, key!]);
  expect(w.state.ladderNudges?.f?.phase).toBe('sent');
});
test('a failed intent write types nothing', async () => {
  const { w, run } = world();
  w.writeFail = 1;
  await expect(run()).rejects.toThrow('disk');
  expect(w.calls).toEqual([]);
});
test.each(['unknown', 'episode', 'early', 'early-throw', 'late', 'late-throw'] as const)(
  '%s refuses before any nudge is typed',
  async kind => {
    const { w, run } = world();
    if (kind === 'unknown') w.launch = undefined;
    if (kind === 'episode')
      w.state = { interrupted: { f: { at: new Date(NOW).toISOString(), launch: 'L1', phase: 'pressed' } } };
    if (kind === 'early') w.refuseAt = 1;
    if (kind === 'early-throw') w.throwGate = true;
    if (kind === 'late') w.refuseAt = 2;
    if (kind === 'late-throw') {
      w.refuseAt = 0;
      Object.defineProperty(w, 'throwGate', { get: () => w.gates > 1 });
    }
    await run();
    expect(w.calls).toEqual([]);
  },
);
test('a lead refusal or throw leaves its word owing for the next daemon', async () => {
  for (const kind of ['unsent', 'throw'] as const) {
    const { w, ports, write, run } = world();
    w.send = 'throw';
    await run();
    w.now += 10000;
    await run();
    w.lead = kind;
    w.state = await settleNudges(ports, w.state, write);
    expect(w.state.ladderNudges?.f?.told).toBeUndefined();
    w.lead = 'lead';
    w.state = await settleNudges(ports, w.state, write);
    expect(w.state.ladderNudges?.f?.told).toBe(true);
    expect(w.told[0]).toBe(w.told[1]);
  }
});
test('budgets are per ferret and a new external launch begins a new nudge episode', async () => {
  const { w, run } = world();
  await run();
  await run('other');
  w.launch = 'L2';
  w.now += 10000;
  await run();
  expect(w.calls).toHaveLength(3);
  expect(w.state.ladderNudges?.f?.launch).toBe('L2');
  expect(w.state.ladderNudges?.other?.launch).toBe('L1');
});
test('a spent untold budget is reconciled even when its next nudge event arrives after a restart', async () => {
  const { w, ports, write, run } = world();
  w.send = 'throw';
  await run();
  w.now += 10000;
  await run();
  await run();
  expect(w.told).toHaveLength(1);
  w.state = await settleNudges(ports, w.state, write);
  expect(w.told).toHaveLength(1);
});
test('the durable state refuses malformed budgets instead of forgetting past attempts', () => {
  expect(WardenStateFileSchema.safeParse({ format: 1, ladderRestarts: { f: 17 } }).success).toBe(false);
  expect(WardenStateFileSchema.safeParse({ format: 1, ladderNudges: { f: { tries: -1 } } }).success).toBe(false);
  expect(WardenStateFileSchema.safeParse({ format: 1, ladderRetries: { f: { count: 0, lastAtMs: 0 } } }).success).toBe(
    false,
  );
});

test('a launch lookup that throws cannot spend or send a nudge', async () => {
  const { w, run } = world();
  Object.defineProperty(w, 'launch', {
    get: () => {
      throw new Error('launch unreadable');
    },
  });
  expect((await run()).receipt?.delivered).toBe(false);
  expect(w.calls).toEqual([]);
});
