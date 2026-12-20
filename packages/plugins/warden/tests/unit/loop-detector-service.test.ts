import type { Instant } from '@ferretry/std';
import { expect, test } from 'bun:test';
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import { WardenLoopDetector, type LoopTarget, type LoopDetectorPorts } from '../../daemon/lib/loop-detector-service.ts';
import { inspectToolLoop } from '../../daemon/lib/loop-detector.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import { parseWardenRuntimeState, type WardenRuntimeState } from '../../daemon/lib/state.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z');
const iso = (n: number) => new Date(n).toISOString() as Instant;
function world() {
  const w = {
    now: NOW,
    mono: NOW,
    state: { launches: { f: 1 } } as WardenRuntimeState,
    target: {
      id: 'f',
      status: 'running',
      mode: 'auto',
      waiting: false,
      turn: 1,
      turnState: 'working',
      turnStartedAt: iso(NOW - 1000),
    } as LoopTarget,
    events: [] as TranscriptEvent[],
    serial: 0,
    acts: [] as string[],
    told: [] as unknown[],
    proofs: new Map<string, string>(),
    held: false,
    holdThrows: false,
    unknown: false,
    proof: true,
    queued: false,
    key: true,
    gate: undefined as string | undefined,
    launch: 1,
    live: true,
    statusThrows: false,
    config: structuredClone(DEFAULT_WARDEN_CONFIG),
    maskFail: false,
    masks: 0,
    writeFail: false,
    readFail: false,
    present: true,
  };
  const write = async (s: WardenRuntimeState) => {
    if (w.writeFail) throw Error('disk');
    w.state = structuredClone(s);
  };
  const remedies: StuckLadderPorts['remedies'] = {
    nudgeStatus: async (_id, key) => {
      if (w.statusThrows) throw Error('mailbox');
      const provenAt = w.proofs.get(key);
      return { state: w.queued ? 'pending' : 'delivered', ...(provenAt === undefined ? {} : { provenAt }) };
    },
    nudgeReceipt: async (_id, _message, key) => {
      const sendId = key ?? `resume-${w.serial}`;
      w.acts.push(key ? 'nudge' : 'words');
      if (w.proof) w.proofs.set(sendId, iso(w.now));
      return { delivered: !w.queued, sendId };
    },
    interrupt: async () => {
      w.acts.push('interrupt');
      return { pressed: w.key };
    },
    stop: async () => {
      w.acts.push('stop');
    },
  };
  const ladder = new WardenStuckLadder({
    remedies,
    gate: async () => w.gate,
    launch: async () => '%' + w.launch,
    present: async () => true,
    stop: async (_id, _reason, _row, act) => {
      w.acts.push(act === 'restart' ? 'restart-stop' : 'stop');
      w.live = false;
      return true;
    },
    startCheck: async () => undefined,
    stopped: async () => (w.live ? { state: 'live' } : { state: 'stopped', cause: 'own-stop' }),
    start: async () => {
      w.acts.push('restart');
      w.launch++;
      w.live = true;
      w.target = { ...w.target, turn: w.target.turn + 1, turnStartedAt: iso(w.now) };
      return { kind: 'started' };
    },
    lead: async r => {
      w.told.push(r);
      return 'pending';
    },
    journal: { record: () => {} },
    nowMs: () => w.now,
    monotonicMs: () => w.mono,
  });
  const ports: LoopDetectorPorts = {
    state: { read: async () => w.state, write },
    ladder,
    config: async () => w.config,
    targets: async () => (w.present ? [{ ...w.target, launch: '%' + w.launch }] : []),
    protected: async () => {
      if (w.holdThrows) throw Error('hold');
      return w.held;
    },
    read: async (t, after, expected) => {
      if (w.readFail) throw Error('read');
      return w.unknown
        ? { kind: 'unknown' }
        : inspectToolLoop(w.events, Date.parse(t.turnStartedAt!), w.now, after, expected);
    },
    mask: async text => {
      w.masks++;
      if (w.maskFail) throw Error('mask');
      return text.replace('secret', 'MASKED');
    },
    nowMs: () => w.now,
    monotonicMs: () => w.mono,
  };
  let detector = new WardenLoopDetector(ports);
  const tick = () => detector.tick();
  const advance = (ms = 30000) => {
    w.now += ms;
    w.mono += ms;
  };
  const add = (n = 5, kind: 'same' | 'success' | 'other' | 'error' = 'same') => {
    for (let i = 0; i < n; i++) {
      const id = `c${w.serial++}`;
      w.events.push(
        {
          kind: 'tool-call',
          role: 'assistant',
          timestamp: iso(w.now - 2),
          call: { id, name: 'Bash', input: { command: kind === 'other' ? 'other' : 'secret' } },
        },
        {
          kind: 'tool-result',
          role: 'tool',
          timestamp: iso(w.now - 1),
          result: {
            callId: id,
            isError: kind !== 'success',
            text: kind === 'error' ? 'other' : 'exit 1',
            content: 'exit 1',
          },
        },
      );
    }
  };
  const nudge = async () => {
    const before = [...w.acts];
    add();
    await tick();
    expect(w.acts).toEqual([...before, 'nudge']);
    expect(w.state.toolLoops?.f?.cursor).toBeDefined();
  };
  const resumeRung = async () => {
    const before = [...w.acts];
    await nudge();
    advance(1000);
    add();
    await tick();
    advance(10000);
    add(1);
    await tick();
    expect(w.acts).toEqual([...before, 'nudge', 'interrupt', 'words']);
  };
  const window = async () => {
    for (let i = 0; i < 11; i++) {
      advance();
      add(1);
      await tick();
    }
  };
  return {
    w,
    ports,
    tick,
    advance,
    add,
    nudge,
    resumeRung,
    window,
    rearmDetector: () => {
      detector = new WardenLoopDetector(ports);
    },
  };
}

test('a loop nudges first with masked command and error, proves the note, then waits for five NEW failures and ten seconds', async () => {
  const { w, tick, advance, add, nudge } = world();
  await nudge();
  expect(w.state.toolLoops?.f?.message).toContain('MASKED');
  expect(w.state.toolLoops?.f?.message).not.toContain('secret');
  await tick();
  expect(w.acts).toEqual(['nudge']);
  advance(1000);
  add(4);
  await tick();
  advance(10000);
  await tick();
  expect(w.acts).toEqual(['nudge']);
  add(1);
  await tick();
  expect(w.acts).toEqual(['nudge', 'interrupt', 'words']);
  expect(w.state.recoveryEpisodes?.f?.cause).toBe('loop');
  expect(w.state.recoveryEpisodes?.f?.lastActAt).toBeDefined();
});
test('five failures before transcript proof do not count toward Escape', async () => {
  const { w, nudge, add, advance, tick } = world();
  w.proof = false;
  await nudge();
  advance(1000);
  add();
  await tick();
  advance(1000);
  w.proofs.set(w.state.recoveryNotes!.f!.sendId, iso(w.now));
  await tick();
  advance(10000);
  add(4);
  await tick();
  expect(w.acts).toEqual(['nudge']);
  advance(2);
  add(1);
  await tick();
  expect(w.acts).toEqual(['nudge', 'interrupt', 'words']);
});
test('an unproven loop note rests after its wait and one lead word, even if proof arrives late', async () => {
  const t = world();
  t.w.proof = false;
  await t.nudge();
  t.advance(11000);
  t.add();
  await t.tick();
  expect(t.w.told).toHaveLength(1);
  t.w.proofs.set(t.w.state.recoveryNotes!.f!.sendId, iso(t.w.now));
  t.advance(10000);
  t.add();
  await t.tick();
  expect(t.w.acts).toEqual(['nudge']);
  expect(t.w.told).toHaveLength(1);
  t.advance(10);
  t.add(1, 'success');
  await t.tick();
  expect(t.w.state.toolLoops?.f).toBeUndefined();
  t.w.proof = true;
  t.advance(10);
  t.add();
  await t.tick();
  expect(t.w.acts).toEqual(['nudge', 'nudge']);
});
test('queued words need transcript proof, not an accepted send, and proof-read failure is no opinion', async () => {
  const { w, nudge, advance, add, tick } = world();
  w.queued = true;
  w.proof = false;
  await nudge();
  advance(1000);
  add();
  await tick();
  advance(10000);
  await tick();
  expect(w.acts).toEqual(['nudge']);
  w.statusThrows = true;
  await tick();
  expect(w.acts).toEqual(['nudge']);
});
test.each(['success', 'other', 'error', 'turn'] as const)(
  '%s ends every rung immediately and the next loop begins at nudge, retaining global budgets',
  async kind => {
    for (const rung of ['nudge', 'interrupt', 'restart', 'stopped'] as const) {
      const t = world();
      if (rung === 'nudge') await t.nudge();
      else await t.resumeRung();
      if (rung === 'restart')
        t.w.state = {
          ...t.w.state,
          recoveryEpisodes: { f: { ...t.w.state.recoveryEpisodes!.f!, phase: 'restarting', restartAt: iso(t.w.now) } },
        };
      if (rung === 'stopped')
        t.w.state = {
          ...t.w.state,
          recoveryEpisodes: { f: { ...t.w.state.recoveryEpisodes!.f!, phase: 'stopped', told: true } },
        };
      t.w.state = { ...t.w.state, recoveryRestarts: { f: [iso(t.w.now), iso(t.w.now)] } };
      t.advance(10);
      if (kind === 'turn') t.w.target = { ...t.w.target, turn: 2, turnStartedAt: iso(t.w.now) };
      else {
        t.add(1, kind);
        t.add();
      }
      const before = t.w.acts.length;
      await t.tick();
      expect(t.w.state.toolLoops?.f).toBeUndefined();
      expect(t.w.state.recoveryEpisodes?.f).toBeUndefined();
      expect(t.w.state.recoveryNotes?.f).toBeUndefined();
      expect(t.w.state.recoveryRestarts?.f).toHaveLength(2);
      expect(t.w.acts).toHaveLength(before);
      t.advance(10);
      t.add();
      await t.tick();
      expect(t.w.acts.at(-1)).toBe('nudge');
    }
  },
);
test.each(['held', 'hold-unknown', 'wait', 'working', 'unreadable'] as const)(
  '%s freezes the failure count, ignores hidden failures, and restarts the observation window',
  async kind => {
    const { w, nudge, advance, add, tick } = world();
    await nudge();
    advance(1000);
    add(3);
    await tick();
    if (kind === 'held') w.held = true;
    if (kind === 'hold-unknown') w.holdThrows = true;
    if (kind === 'wait') w.target = { ...w.target, waiting: true };
    if (kind === 'working') w.target = { ...w.target, workingUntil: iso(w.now + 600000) };
    if (kind === 'unreadable') w.unknown = true;
    advance(10000);
    add();
    await tick();
    w.held = w.holdThrows = w.unknown = false;
    w.target = { ...w.target, waiting: false, workingUntil: undefined };
    advance(10000);
    await tick();
    expect(w.acts).toEqual(['nudge']);
    advance(1000);
    add(1);
    await tick();
    advance(10000);
    await tick();
    expect(w.acts).toEqual(['nudge']);
    add(1);
    await tick();
    expect(w.acts).toEqual(['nudge', 'interrupt', 'words']);
  },
);
test('fresh loop episodes each begin at nudge, share three restarts, then use the existing final stop and one lead word', async () => {
  const t = world();
  for (let rung = 0; rung < 4; rung++) {
    t.advance(10);
    await t.resumeRung();
    const before = t.w.acts.length;
    for (let i = 0; i < 10; i++) {
      t.advance();
      t.add(1);
      await t.tick();
    }
    expect(t.w.acts).toHaveLength(before);
    t.advance();
    t.add(1);
    await t.tick();
    expect(t.w.acts.at(-1)).toBe(rung === 3 ? 'stop' : 'restart');
    if (rung < 3) {
      expect(t.w.state.toolLoops?.f).toBeUndefined();
      expect(t.w.state.recoveryEpisodes?.f).toBeUndefined();
    }
  }
  expect(t.w.state.recoveryRestarts?.f).toHaveLength(3);
  expect(t.w.told).toHaveLength(1);
  await t.tick();
  expect(t.w.told).toHaveLength(1);
});
test.each(['held', 'unknown', 'late', 'clock', 'mono'] as const)(
  '%s cannot supply the final stop observation time',
  async kind => {
    const t = world();
    await t.resumeRung();
    t.w.config = { ...t.w.config, mayActAlone: { ...t.w.config.mayActAlone, restart: false } };
    t.advance();
    t.add();
    await t.tick();
    for (let i = 0; i < 8; i++) {
      t.advance();
      t.add(1);
      await t.tick();
    }
    if (kind === 'held') t.w.held = true;
    if (kind === 'unknown') t.w.unknown = true;
    t.advance(kind === 'late' ? 60000 : 30000);
    if (kind === 'clock') t.w.now += 30000;
    if (kind === 'mono') t.w.mono = NaN;
    t.add(1);
    await t.tick();
    t.w.held = t.w.unknown = false;
    t.w.mono = t.w.now;
    t.advance();
    t.add(1);
    await t.tick();
    expect(t.w.acts).not.toContain('stop');
  },
);
test.each([
  'interactive',
  'waiting',
  'idle',
  'status',
  'timestamp',
  'declared-invalid',
  'declared-long',
  'off',
  'nudge-off',
] as const)('%s refuses a new loop', async kind => {
  const t = world();
  if (kind === 'interactive') t.w.target = { ...t.w.target, mode: 'interactive' };
  if (kind === 'waiting') t.w.target = { ...t.w.target, waiting: true };
  if (kind === 'idle') t.w.target = { ...t.w.target, turnState: 'idle' as never };
  if (kind === 'status') t.w.target = { ...t.w.target, status: 'stopped' };
  if (kind === 'timestamp') t.w.target = { ...t.w.target, turnStartedAt: 'bad' };
  if (kind === 'declared-invalid') t.w.target = { ...t.w.target, workingUntil: 'bad' };
  if (kind === 'declared-long') t.w.target = { ...t.w.target, workingUntil: iso(t.w.now + 600000) };
  if (kind === 'off') t.w.config = { ...t.w.config, enabled: false };
  if (kind === 'nudge-off') t.w.config = { ...t.w.config, mayActAlone: { ...t.w.config.mayActAlone, nudge: false } };
  t.add();
  await t.tick();
  expect(t.w.acts).toEqual([]);
  expect(t.w.state.toolLoops).toBeUndefined();
});
test('rearming the detector cannot recount old evidence or repeat a sent nudge', async () => {
  const t = world();
  await t.nudge();
  t.rearmDetector();
  await t.tick();
  expect(t.w.acts).toEqual(['nudge']);
  t.advance(1000);
  t.add();
  await t.tick();
  t.advance(10000);
  t.add(1);
  await t.tick();
  expect(t.w.acts).toEqual(['nudge', 'interrupt', 'words']);
});
test('an unfinished repeat cannot lend its command time to Escape when it finally fails', async () => {
  const t = world();
  await t.nudge();
  t.advance(1000);
  t.add(4);
  await t.tick();
  t.advance(1000);
  const id = `c${t.w.serial++}`;
  t.w.events.push({
    kind: 'tool-call',
    role: 'assistant',
    timestamp: iso(t.w.now - 2),
    call: { id, name: 'Bash', input: { command: 'secret' } },
  });
  await t.tick();
  t.advance();
  await t.tick();
  expect(t.w.acts).toEqual(['nudge']);
  t.w.events.push({
    kind: 'tool-result',
    role: 'tool',
    timestamp: iso(t.w.now - 1),
    result: { callId: id, isError: true, text: 'exit 1', content: 'exit 1' },
  });
  await t.tick();
  expect(t.w.acts).toEqual(['nudge']);
  t.advance(10000);
  t.add(1);
  await t.tick();
  expect(t.w.acts).toEqual(['nudge', 'interrupt', 'words']);
});
test('the same daemon resumes its interrupted stopped step once, records its act, and never nudges its stale snapshot', async () => {
  const t = world();
  await t.resumeRung();
  t.w.live = false;
  t.w.state = {
    ...t.w.state,
    recoveryEpisodes: { f: { ...t.w.state.recoveryEpisodes!.f!, phase: 'restarting', restartAt: iso(t.w.now) } },
    recoveryRestarts: { f: [iso(t.w.now)] },
  };
  t.rearmDetector();
  await t.tick();
  expect(t.w.acts).toEqual(['nudge', 'interrupt', 'words', 'restart']);
  expect(t.w.state.toolLoops?.f).toBeUndefined();
  expect(t.w.state.recoveryEpisodes?.f).toBeUndefined();
  expect(t.w.state.recoveryRestarts?.f).toHaveLength(1);
  expect(t.w.state.actions?.filter(act => act.action === 'restart' && act.outcome === 'done')).toHaveLength(1);
});
test('a truncated transcript cannot bridge an unobserved recovery', async () => {
  const t = world();
  await t.nudge();
  t.w.events = [];
  t.advance(1000);
  t.add();
  await t.tick();
  t.advance(10000);
  t.add();
  await t.tick();
  expect(t.w.acts).toEqual(['nudge']);
});
test('ordinary success and fewer than five failures write no episode', async () => {
  const t = world();
  t.add(1, 'success');
  await t.tick();
  expect(t.w.state.toolLoops).toBeUndefined();
  expect(t.w.acts).toEqual([]);
  t.advance();
  t.add(4);
  await t.tick();
  expect(t.w.state.toolLoops).toBeUndefined();
});
test('current loop metadata is strict while an unknown broken earlier field cannot damage other current state', async () => {
  const t = world();
  await t.nudge();
  const state = parseWardenRuntimeState({
    ...t.w.state,
    looping: { f: 'broken' },
    recoveryRestarts: { f: [iso(t.w.now)] },
  });
  expect(state.toolLoops?.f?.cursor).toBeDefined();
  expect(state.recoveryRestarts?.f).toHaveLength(1);
  expect('looping' in state).toBe(false);
  expect(() => parseWardenRuntimeState({ ...state, toolLoops: { f: { at: 'broken' } } })).toThrow('toolLoops');
});
test('a gone ferret loses detection metadata without deleting the shared note, lead debt or restart budget', async () => {
  const t = world();
  await t.nudge();
  t.advance(1000);
  t.add();
  await t.tick();
  t.w.state = {
    ...t.w.state,
    recoveryNotes: { f: { ...t.w.state.recoveryNotes!.f!, leadOwed: true } },
    recoveryRestarts: { f: [iso(t.w.now)] },
  };
  t.w.present = false;
  await t.tick();
  expect(t.w.state.toolLoops?.f).toBeUndefined();
  expect(t.w.state.recoveryNotes?.f?.leadOwed).toBe(true);
  expect(t.w.state.recoveryRestarts?.f).toHaveLength(1);
  expect(t.w.acts).toEqual(['nudge']);
});
test.each(['mask', 'write', 'read'] as const)(
  '%s failure blocks an action and propagates for the feature log',
  async kind => {
    const t = world();
    t.add();
    if (kind === 'mask') t.w.maskFail = true;
    if (kind === 'write') t.w.writeFail = true;
    if (kind === 'read') t.w.readFail = true;
    await expect(t.tick()).rejects.toThrow(kind === 'write' ? 'disk' : kind);
    expect(t.w.acts).toEqual([]);
    if (kind === 'write') expect(t.w.masks).toBe(1);
  },
);
test('the loop detector leaves an existing silence episode alone', async () => {
  const t = world();
  t.w.state = {
    ...t.w.state,
    recoveryNotes: {
      f: {
        at: iso(t.w.now),
        lastAt: iso(t.w.now),
        launch: '%1',
        tries: 1,
        phase: 'sent',
        sendId: 'quiet',
        delivered: true,
        delivery: 'delivered',
      },
    },
  };
  t.add();
  await t.tick();
  expect(t.w.acts).toEqual([]);
});
test('an external launch clears the old loop nudge but preserves rolling restarts', async () => {
  const t = world();
  await t.nudge();
  t.w.state = { ...t.w.state, launches: { f: 2 }, recoveryRestarts: { f: [iso(t.w.now)] } };
  t.w.launch = 2;
  await t.tick();
  expect(t.w.state.toolLoops?.f).toBeUndefined();
  expect(t.w.state.recoveryRestarts?.f).toHaveLength(1);
});

test('a new turn while held clears the episode immediately without erasing shared budgets', async () => {
  const t = world();
  await t.resumeRung();
  t.w.held = true;
  t.w.target = { ...t.w.target, turn: 2 };
  await t.tick();
  expect(t.w.state.toolLoops?.f).toBeUndefined();
  expect(t.w.state.recoveryEpisodes?.f).toBeUndefined();
  expect(t.w.acts).toEqual(['nudge', 'interrupt', 'words']);
});
test.each(['success', 'other', 'error'] as const)(
  'a readable %s ends a held episode immediately while keeping shared budgets',
  async kind => {
    const t = world();
    await t.resumeRung();
    t.w.state = { ...t.w.state, recoveryRestarts: { f: [iso(t.w.now)] } };
    t.w.held = true;
    t.advance(10);
    t.add(1, kind);
    await t.tick();
    expect(t.w.state.toolLoops?.f).toBeUndefined();
    expect(t.w.state.recoveryEpisodes?.f).toBeUndefined();
    expect(t.w.state.recoveryRestarts?.f).toHaveLength(1);
    expect(t.w.acts).toEqual(['nudge', 'interrupt', 'words']);
  },
);
test('a crash with an ambiguous Escape intent tells the lead once, even if the next transcript shows recovery', async () => {
  const t = world();
  await t.nudge();
  const episode = t.w.state.toolLoops!.f!;
  t.w.state = {
    ...t.w.state,
    recoveryEpisodes: { f: { at: iso(t.w.now), launch: '%1', phase: 'intended', cause: 'loop', episode: episode.at } },
  };
  t.advance(10);
  t.add(1, 'success');
  await t.tick();
  expect(t.w.told).toHaveLength(1);
  expect(t.w.state.toolLoops?.f).toBeUndefined();
  expect(t.w.acts).toEqual(['nudge']);
  await t.tick();
  expect(t.w.told).toHaveLength(1);
});
test.each(['success', 'turn'] as const)(
  'a %s closes a saved stopped restart before any ordinary resume and keeps its lead debt',
  async kind => {
    const t = world();
    await t.resumeRung();
    t.w.live = false;
    t.w.state = {
      ...t.w.state,
      recoveryEpisodes: { f: { ...t.w.state.recoveryEpisodes!.f!, phase: 'restarting', restartAt: iso(t.w.now) } },
      recoveryRestarts: { f: [iso(t.w.now)] },
    };
    t.advance(10);
    if (kind === 'turn') t.w.target = { ...t.w.target, turn: 2, turnStartedAt: iso(t.w.now) };
    else t.add(1, 'success');
    await t.tick();
    expect(t.w.acts).toEqual(['nudge', 'interrupt', 'words']);
    expect(t.w.state.toolLoops?.f).toBeUndefined();
    expect(t.w.state.recoveryRestarts?.f).toHaveLength(1);
    expect(t.w.told).toHaveLength(1);
  },
);
test('a refused nudge remains owed and resumes through the same ladder budget after its wait', async () => {
  const t = world();
  t.w.gate = 'owner took it';
  t.add();
  await t.tick();
  expect(t.w.acts).toEqual([]);
  expect(t.w.state.recoveryNotes?.f?.tries).toBe(0);
  t.w.gate = undefined;
  t.advance(10000);
  t.add();
  await t.tick();
  expect(t.w.acts).toEqual(['nudge']);
  expect(t.w.state.recoveryNotes?.f?.tries).toBe(1);
});
test('turning supervision off freezes an existing loop window', async () => {
  const t = world();
  await t.nudge();
  t.advance(1000);
  t.add(3);
  await t.tick();
  t.w.config = { ...t.w.config, enabled: false };
  t.advance(10000);
  t.add();
  await t.tick();
  t.w.config = { ...t.w.config, enabled: true };
  await t.tick();
  expect(t.w.acts).toEqual(['nudge']);
  t.advance(1000);
  t.add(1);
  await t.tick();
  t.advance(10000);
  t.add(1);
  await t.tick();
  expect(t.w.acts).toEqual(['nudge', 'interrupt', 'words']);
});
test('a recovered monotonic clock earns a complete new window instead of retaining an invalid sample', async () => {
  const t = world();
  await t.resumeRung();
  t.w.config = { ...t.w.config, mayActAlone: { ...t.w.config.mayActAlone, restart: false } };
  t.advance();
  t.add();
  await t.tick();
  t.advance();
  t.w.mono = NaN;
  t.add();
  await t.tick();
  t.w.mono = t.w.now;
  t.advance();
  t.add();
  await t.tick();
  for (let i = 0; i < 9; i++) {
    t.advance();
    t.add(1);
    await t.tick();
  }
  expect(t.w.acts).not.toContain('stop');
  t.advance();
  t.add(1);
  await t.tick();
  expect(t.w.acts.at(-1)).toBe('stop');
  expect(t.w.told).toHaveLength(1);
});

test.each(['hold', 'unknown'] as const)(
  'a refused final rung cannot bypass the five-minute window after a later %s',
  async kind => {
    const t = world();
    await t.resumeRung();
    t.w.config = { ...t.w.config, mayActAlone: { ...t.w.config.mayActAlone, restart: false } };
    t.advance();
    t.add();
    await t.tick();
    for (let i = 0; i < 9; i++) {
      t.advance();
      t.add(1);
      await t.tick();
    }
    t.w.gate = 'owner took it at the final gate';
    t.advance();
    t.add(1);
    await t.tick();
    expect(t.w.state.recoveryEpisodes?.f?.phase).toBe('pressed');
    expect(t.w.acts).not.toContain('stop');
    if (kind === 'hold') t.w.held = true;
    else t.w.unknown = true;
    t.advance();
    t.add(1);
    await t.tick();
    t.w.held = t.w.unknown = false;
    t.w.gate = undefined;
    t.advance();
    t.add(1);
    await t.tick();
    expect(t.w.acts).not.toContain('stop');
    for (let i = 0; i < 9; i++) {
      t.advance();
      t.add(1);
      await t.tick();
    }
    expect(t.w.acts).not.toContain('stop');
    t.advance();
    t.add(1);
    await t.tick();
    expect(t.w.acts.at(-1)).toBe('stop');
    expect(t.w.told).toHaveLength(1);
  },
);
test('a refused Escape also earns its window again after a hold, without counting held failures', async () => {
  const t = world();
  await t.nudge();
  t.advance(1000);
  t.add();
  await t.tick();
  t.w.gate = 'owner took it';
  t.advance(10000);
  t.add(1);
  await t.tick();
  expect(t.w.state.recoveryEpisodes?.f).toBeUndefined();
  t.w.held = true;
  t.advance(10000);
  t.add();
  await t.tick();
  t.w.held = false;
  t.w.gate = undefined;
  t.advance(10000);
  t.add(1);
  await t.tick();
  expect(t.w.acts).toEqual(['nudge']);
  t.advance(10000);
  t.add(1);
  await t.tick();
  expect(t.w.acts).toEqual(['nudge', 'interrupt', 'words']);
});

test('an unreadable launch judgment freezes a loop without typing its first note', async () => {
  const t = world();
  t.add();
  t.ports.targets = async () => [{ ...t.w.target, launch: undefined }];
  await t.tick();
  expect(t.w.acts).toEqual([]);
});
test('a relaunch during the transcript read cannot borrow the new launch for its judged note', async () => {
  const t = world();
  t.add();
  const read = t.ports.read;
  t.ports.read = async (...args) => {
    const reading = await read(...args);
    t.w.launch++;
    return reading;
  };
  await t.tick();
  expect(t.w.acts).toEqual([]);
});

test.each(['turn', 'success'] as const)(
  'an obsolete loop context cannot close a newer quiet episode on %s',
  async kind => {
    const t = world();
    await t.resumeRung();
    const { cause: _episodeCause, ...quietEpisode } = t.w.state.recoveryEpisodes!.f!;
    const { cause: _noteCause, ...quietNote } = t.w.state.recoveryNotes!.f!;
    t.w.state = { ...t.w.state, recoveryEpisodes: { f: quietEpisode }, recoveryNotes: { f: quietNote } };
    if (kind === 'turn') t.w.target = { ...t.w.target, turn: 2 };
    else {
      t.advance(1);
      t.add(1, 'success');
    }
    await t.tick();
    expect(t.w.state.toolLoops?.f).toBeUndefined();
    expect(t.w.state.recoveryEpisodes?.f).toEqual(quietEpisode);
    expect(t.w.state.recoveryNotes?.f).toEqual(quietNote);
  },
);
