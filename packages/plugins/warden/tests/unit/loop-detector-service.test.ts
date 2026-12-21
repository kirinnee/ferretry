import { expect, test } from 'bun:test';
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import { WardenLoopDetector } from '../../daemon/lib/loop-detector-service.ts';
import { inspectToolLoop } from '../../daemon/lib/loop-detector.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import { failures, LOOP_NOW, loopIso } from '../support/loop-events.ts';
function world(n = 1) {
  const w = {
    state: { launches: Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, 1])) } as WardenRuntimeState,
    events: failures(),
    targets: Array.from({ length: n }, (_, i) => ({
      id: `f${i}`,
      status: 'running',
      mode: 'auto',
      waiting: false,
      turn: 1,
      turnState: 'working',
      turnStartedAt: loopIso(LOOP_NOW - 60000),
      turnId: 'stable-turn',
      harness: 'claude',
      launch: 'ram-identity',
    })),
    writes: 0,
    reads: 0,
    attempts: 0,
    physical: 0,
    notices: [] as any[],
    held: false,
    stable: true,
    unknown: false,
    unsent: false,
    writeFail: false,
    enabled: true,
  };
  const accepted = new Set<string>();
  const ports = {
    state: {
      read: async () => structuredClone(w.state),
      write: async (next: WardenRuntimeState) => {
        w.writes++;
        if (w.writeFail) throw Error('disk');
        w.state = structuredClone(next);
      },
    },
    config: async () => ({ ...DEFAULT_WARDEN_CONFIG, enabled: w.enabled }),
    targets: async () => w.targets,
    protected: async () => w.held,
    same: async () => w.stable,
    read: async (_target: unknown, previous: unknown) => {
      w.reads++;
      return w.unknown ? { kind: 'unknown' } : inspectToolLoop(w.events, LOOP_NOW - 60000, LOOP_NOW, previous as never);
    },
    lead: async (request: any) => {
      w.attempts++;
      if (w.unsent) return 'unsent';
      const key = request.sessionId + request.causeKey;
      if (!accepted.has(key)) {
        accepted.add(key);
        w.notices.push(request);
      }
      return 'pending';
    },
    nowMs: () => LOOP_NOW,
    monotonicMs: () => LOOP_NOW,
    mask: async (s: string) => s,
    ladder: {
      run: async () => {
        w.physical++;
        throw Error('physical ladder forbidden');
      },
      nudge: async () => {
        w.physical++;
        throw Error('typing forbidden');
      },
    },
  };
  let detector = new WardenLoopDetector(ports as never);
  return {
    w,
    ports,
    tick: () => detector.tick(),
    rearm: () => {
      detector = new WardenLoopDetector(ports as never);
    },
  };
}
test('N: one word describes the loop, preserves a saved restart, and performs no physical or ladder action', async () => {
  const t = world();
  const intent = {
    at: loopIso(LOOP_NOW),
    episode: loopIso(LOOP_NOW),
    phase: 'restarting',
    restartAt: loopIso(LOOP_NOW),
    launch: 'older-daemon',
  } as const;
  t.w.state = { ...t.w.state, recoveryEpisodes: { f0: intent } };
  await t.tick();
  expect(t.w.notices).toHaveLength(1);
  expect(t.w.notices[0].cause).toMatchObject({ kind: 'tool_loop', count: 5, since: loopIso(LOOP_NOW - 1000) });
  expect(t.w.physical).toBe(0);
  expect(t.w.state.recoveryEpisodes?.f0).toEqual(intent);
});
test('N: Codex outputs are never read or reported as Claude failures', async () => {
  const t = world();
  t.w.targets[0]!.harness = 'codex';
  await t.tick();
  expect(t.w.reads).toBe(0);
  expect(t.w.notices).toEqual([]);
});
test('N: a daemon rearm in the same stable turn never tells twice, even when its in-memory ordinal changes', async () => {
  const t = world();
  await t.tick();
  const key = t.w.notices[0].causeKey;
  t.rearm();
  t.w.targets[0]!.turn = 900;
  await t.tick();
  expect(t.w.notices).toHaveLength(1);
  expect(t.w.attempts).toBe(1);
  expect(t.w.notices[0].causeKey).toBe(key);
  expect(t.w.writes).toBe(1);
});
test('N: 50 active notes store bounded evidence, settle each row once and write nothing unchanged', async () => {
  const t = world(50);
  t.w.events = failures(5, 'large', 'false', 'e'.repeat(30000));
  await t.tick();
  expect(t.w.notices).toHaveLength(50);
  expect(t.w.attempts).toBe(50);
  expect(t.w.writes).toBe(1);
  const encoded = JSON.stringify(t.w.state.loopNotes);
  expect(encoded.includes('e'.repeat(100))).toBe(false);
  const bytes = Buffer.byteLength(encoded);
  await t.tick();
  expect(t.w.writes).toBe(1);
  expect(t.w.attempts).toBe(50);
  console.log(`LOOP50 notes=50 bytes=${bytes} new_tick_writes=1 unchanged_tick_writes=0 settlements=50`);
});
test('N: duplicate targets cannot settle a row twice in one tick', async () => {
  const t = world();
  t.w.targets.push(t.w.targets[0]!);
  await t.tick();
  expect(t.w.attempts).toBe(1);
  expect(t.w.reads).toBe(1);
  expect(t.w.writes).toBe(1);
});
test.each(['unknown', 'held', 'moved', 'off', 'waiting', 'working', 'no-turn', 'no-launch'] as const)(
  'N: %s provides no loop verdict and no writes',
  async kind => {
    const t = world();
    if (kind === 'unknown') t.w.unknown = true;
    if (kind === 'held') t.w.held = true;
    if (kind === 'moved') t.w.stable = false;
    if (kind === 'off') t.w.enabled = false;
    if (kind === 'waiting') t.w.targets[0]!.waiting = true;
    if (kind === 'working') Object.assign(t.w.targets[0]!, { workingUntil: loopIso(LOOP_NOW + 10000) });
    if (kind === 'no-turn') t.w.targets[0]!.turnId = undefined as never;
    if (kind === 'no-launch') t.w.state = {};
    await t.tick();
    expect(t.w.notices).toEqual([]);
    expect(t.w.writes).toBe(0);
    expect(t.w.physical).toBe(0);
  },
);
test('N: an unsent word is retried once per tick, and then stops after durable outbox acceptance', async () => {
  const t = world();
  t.w.unsent = true;
  await t.tick();
  expect(t.w.attempts).toBe(1);
  t.w.unsent = false;
  await t.tick();
  await t.tick();
  expect(t.w.attempts).toBe(2);
  expect(t.w.notices).toHaveLength(1);
});
test('N: an accepted outbox word is not duplicated when saving the note fails', async () => {
  const t = world();
  t.w.writeFail = true;
  await expect(t.tick()).rejects.toThrow('disk');
  expect(t.w.state.loopNotes).toBeUndefined();
  t.w.writeFail = false;
  t.rearm();
  await t.tick();
  expect(t.w.notices).toHaveLength(1);
});
test.each(['success', 'other', 'turn', 'generation'] as const)(
  'N: %s ends an episode and a fresh loop can tell again',
  async kind => {
    const t = world();
    await t.tick();
    if (kind === 'turn') t.w.targets[0]!.turnId = 'next-turn';
    else if (kind === 'generation') t.w.state = { ...t.w.state, launches: { f0: 2 } };
    else {
      const b = failures(1, 'break', kind === 'other' ? 'other' : 'false');
      if (kind === 'success')
        b[1] = { ...b[1]!, result: { callId: 'break0', isError: false, text: 'ok', content: 'ok' } } as TranscriptEvent;
      t.w.events.push(...b);
    }
    if (kind === 'turn' || kind === 'generation') t.w.events = [];
    await t.tick();
    t.w.events = failures(5, 'fresh');
    await t.tick();
    expect(t.w.notices).toHaveLength(2);
    expect(t.w.physical).toBe(0);
  },
);
test('N: a longer uninterrupted run keeps the original episode id and notices once', async () => {
  const t = world();
  await t.tick();
  const key = t.w.notices[0].causeKey;
  t.w.events.push(...failures(5, 'more'));
  await t.tick();
  expect(t.w.notices).toHaveLength(1);
  expect(t.w.state.loopNotes?.f0?.key).toBe(key.replace('tool-loop:', ''));
  expect(t.w.state.loopNotes?.f0?.count).toBe(10);
});
test('N: a missing cursor freezes a told episode rather than inventing a new beginning', async () => {
  const t = world();
  await t.tick();
  const before = structuredClone(t.w.state);
  t.w.events = failures(5, 'unseen');
  await t.tick();
  expect(t.w.notices).toHaveLength(1);
  expect(t.w.state).toEqual(before);
});
test('N: gone ferrets lose only loop notes and preserve unrelated state', async () => {
  const t = world();
  await t.tick();
  t.w.state = { ...t.w.state, recoveryRestarts: { kept: [loopIso(LOOP_NOW)] } };
  t.w.targets = [];
  await t.tick();
  expect(t.w.state.loopNotes).toEqual({});
  expect(t.w.state.recoveryRestarts?.kept).toHaveLength(1);
});
