import { expect, test } from 'bun:test';
import { WardenLivenessMonitor, type LivenessTarget } from '../../daemon/lib/liveness-monitor.ts';
import type { PaceTrack } from '../../daemon/lib/checks.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z');
const target: LivenessTarget = { id: 'f', status: 'running', turn: 1, mode: 'auto', waiting: false };
function subject() {
  const w = {
    now: NOW,
    mono: 1000,
    hash: 'baseline',
    model: undefined as string | undefined,
    held: false,
    present: true,
    target: { ...target },
    monitor: undefined as unknown as WardenLivenessMonitor,
  };
  w.monitor = new WardenLivenessMonitor(
    {
      targets: async () => (w.present ? [w.target] : []),
      sample: async () => ({
        paneHash: 'same',
        transcriptHash: w.hash,
        ...(w.model === undefined ? {} : { model: { at: w.model } }),
      }),
      ownerHold: async () => (w.held ? 'owner holds it' : undefined),
      nowMs: () => w.now,
      monotonicMs: () => w.mono,
    },
    30,
  );
  const step = async (grew = false) => {
    if (grew) w.hash = `t${w.now}`;
    const kinds = (await w.monitor.tick({ nudgeAllowed: true })).map(e => e.kind);
    w.now += 30000;
    w.mono += 30000;
    return kinds;
  };
  const pace = () => (w.monitor as unknown as { paces: ReadonlyMap<string, PaceTrack> }).paces.get('f')?.pace;
  return { w, step, pace };
}

test('a learned slow thinker is frozen at three of its own gaps, later than the existing default', async () => {
  const { w, step, pace } = subject();
  for (let tick = 0; tick <= 96; tick++) await step(tick % 16 === 0);
  expect(pace()?.gapSeconds).toBe(480);
  const events: string[] = [];
  for (let tick = 97; tick <= 160; tick++) for (const kind of await step()) events.push(`${tick}:${kind}`);
  expect(events).toEqual(['106:nudge', '145:frozen']);
  expect(w.monitor.frozenAt('f')).toBeDefined();
});
test.each(['launch', 'compaction'] as const)('%s grants its grace even with a one-minute nudge setting', async kind => {
  const { w, step } = subject();
  w.target.nudgeAfterSeconds = 60;
  if (kind === 'launch') w.monitor.launched('f');
  else w.monitor.compacted('f', 'done');
  const events: string[] = [];
  for (let tick = 0; tick <= 8; tick++) for (const e of await step()) events.push(`${tick}:${e}`);
  expect(events).toEqual([kind === 'launch' ? '6:nudge' : '4:nudge']);
  expect(w.monitor.inGrace('f')).toBe(false);
});
test('repeated start/done compaction signals cannot hold grace open beyond ten consecutive minutes', async () => {
  const { w, step } = subject();
  w.target.nudgeAfterSeconds = 60;
  const events: string[] = [];
  for (let tick = 0; tick <= 80; tick++) {
    w.monitor.compacted('f', 'done');
    for (const e of await step()) events.push(`${tick}:${e}`);
  }
  expect(events).toEqual(['20:nudge', '31:frozen']);
  expect(w.monitor.isCompacting('f')).toBe(false);
  expect(w.monitor.inGrace('f')).toBe(false);
});
test('a genuinely separate compaction needs strong work after the exhausted grace', async () => {
  const { w, step } = subject();
  for (let tick = 0; tick <= 21; tick++) {
    w.monitor.compacted('f', 'done');
    await step();
  }
  expect(w.monitor.isCompacting('f')).toBe(false);
  for (let tick = 0; tick < 5; tick++) await step();
  w.monitor.compacted('f', 'done');
  expect(w.monitor.isCompacting('f')).toBe(false);
  w.model = new Date(w.now).toISOString();
  await step(true);
  w.monitor.compacted('f', 'done');
  expect(w.monitor.isCompacting('f')).toBe(true);
  expect(w.monitor.inGrace('f')).toBe(true);
});
test.each(['held', 'waiting', 'working', 'grace', 'late', 'clock'] as const)(
  'a %s look never teaches the ferret a pace',
  async kind => {
    const { w, step, pace } = subject();
    for (let tick = 0; tick <= 20; tick++) await step(true);
    const before = pace();
    expect(before?.samples).toBe(19);
    if (kind === 'held') w.held = true;
    if (kind === 'waiting') w.target.waiting = true;
    if (kind === 'working') w.target.workingUntil = new Date(w.now + 3600000).toISOString();
    if (kind === 'grace') w.monitor.compacted('f', 'done');
    if (kind === 'late') {
      w.now += 3 * 3600000;
      w.mono += 3 * 3600000;
    }
    if (kind === 'clock') {
      w.now += 15000;
      w.mono -= 15000;
    }
    await step(true);
    expect(pace()).toEqual(before);
  },
);
test('learning a faster pace cannot shorten an explicit frozen setting', async () => {
  const { w, step, pace } = subject();
  w.target.killAfterSeconds = 7200;
  for (let tick = 0; tick <= 6; tick++) await step(true);
  expect(pace()?.samples).toBe(5);
  const events: string[] = [];
  for (let tick = 7; tick <= 248; tick++) for (const e of await step()) events.push(`${tick}:${e}`);
  expect(events).toEqual(['16:nudge', '247:frozen']);
});
test('leaving the watched fleet forgets its grace and learned pace', async () => {
  const { w, step, pace } = subject();
  for (let i = 0; i < 7; i++) await step(true);
  expect(pace()).toBeDefined();
  w.monitor.compacted('f', 'done');
  w.present = false;
  await step();
  expect(pace()).toBeUndefined();
  expect(w.monitor.inGrace('f')).toBe(false);
});
