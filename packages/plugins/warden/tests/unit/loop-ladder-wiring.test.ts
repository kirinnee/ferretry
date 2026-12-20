import type { Instant } from '@ferretry/std';
import { expect, test } from 'bun:test';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import feature from '../../daemon/features/065-fix-ladder.feature.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import type { WardenStuckLadder } from '../../daemon/lib/stuck-ladder.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
import { buildLeadReport } from '../../daemon/lib/lead-report.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  AT = new Date(NOW - 10000).toISOString(),
  TURN = new Date(NOW - 100000).toISOString();
const kinds = [
  'clear',
  'grace',
  'screen',
  'transcript',
  'command',
  'checkpoint',
  'turn',
  'other',
  'success',
  'unknown',
  'held',
  'wait',
  'long-work',
  'off',
  'machine',
  'late',
] as const;
async function attempt(act: 'nudge' | 'interrupt' | 'restart' | 'stop', kind: string) {
  let now = NOW;
  const conversation = fakeConversation();
  conversation.setEvents(
    'f' as never,
    Array.from({ length: 5 }, (_, i) => [
      {
        kind: 'tool-call' as const,
        role: 'assistant' as const,
        timestamp: new Date(NOW - 100).toISOString() as Instant,
        call: { id: `c${i}`, name: 'Bash', input: { command: kind === 'other' ? 'other' : 'bun test' } },
      },
      {
        kind: 'tool-result' as const,
        role: 'tool' as const,
        timestamp: new Date(NOW - 50).toISOString() as Instant,
        result: { callId: `c${i}`, isError: kind !== 'success', text: 'exit 1', content: 'exit 1' },
      },
    ]).flat(),
  );
  if (kind === 'unknown')
    conversation.transcriptEvents = async () => {
      throw Error('unreadable');
    };
  let state: WardenRuntimeState = {
    launches: { f: 1 },
    looping: {
      f: {
        at: AT,
        cursor: 'old',
        turn: 1,
        turnStartedAt: TURN,
        afterAt: AT,
        call: '["Bash",{"command":"bun test"}]',
        error: 'exit 1',
        tool: 'Bash',
        message: 'masked note',
      },
    },
  };
  if (kind === 'checkpoint') state = { ...state, looping: {} };
  const acts: string[] = [];
  const late = {
    stuckLadder: undefined as WardenStuckLadder | undefined,
    stuckPorts: { state: { read: async () => state } },
    liveness: {
      inGrace: () => kind === 'grace',
      isCompacting: () => false,
      launchedSince: () => false,
      freshLife: () => 'the model has written',
    },
    takeSample: async () => {
      if (kind === 'late') now += 30000;
      return {
        ...(kind === 'screen' ? {} : { paneHash: 'pane' }),
        ...(kind === 'transcript' ? {} : { model: {} }),
        subprocessAlive: kind === 'command',
      };
    },
    leadTeller: { tell: async () => 'lead' },
  };
  const config = {
    ...DEFAULT_WARDEN_CONFIG,
    enabled: kind !== 'off',
    mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, restart: act !== 'stop' },
  };
  feature.register({
    kernel: { loop: { machineHold: () => ({ shedOptional: kind === 'machine' }) }, log: { info: () => {} } },
    conversation,
    nowMs: () => now,
    ferrets: {
      get: async () => ({
        state: 'working',
        mode: 'auto',
        ...(kind === 'wait' ? { waiting: {} } : {}),
        ...(kind === 'long-work' ? { working: { until: new Date(NOW + 10000).toISOString() } } : {}),
      }),
      prompt: async () => ({ turnState: 'working' }),
      handle: async () => '%1',
    },
    fleetNow: async () => [
      {
        config: { id: 'f', mode: 'auto' },
        turn: kind === 'turn' ? 2 : 1,
        state: { status: 'running', turnState: 'working', turnStateAt: TURN },
      },
    ],
    ladderHeld: async () => (kind === 'held' ? 'owner took it' : undefined),
    boundedHold: async (p: Promise<unknown>) => await p,
    currentConfig: async () => config,
    stopIf: async (_id: string, _launch: string, _reason: string, confirm: () => Promise<boolean>) => {
      if (!(await confirm())) return 'declined';
      acts.push('stop');
      return 'stopped';
    },
    remedies: {
      nudgeReceipt: async () => {
        acts.push('nudge');
        return { delivered: true, sendId: 'note' };
      },
      interrupt: async () => {
        acts.push('interrupt');
        return { pressed: true };
      },
      restart: async () => {
        acts.push('restart');
      },
      stop: async () => {
        throw Error('unconditional stop');
      },
    },
    late,
  } as never);
  const write = async (s: WardenRuntimeState) => {
    state = s;
  };
  if (act === 'nudge') await late.stuckLadder!.nudge('f', state, write, 'masked note', 'loop');
  else {
    state = {
      ...state,
      ladderNudges: {
        f: { at: AT, launch: 'L1', tries: 1, phase: 'sent', sendId: 'note', delivered: true, cause: 'loop' },
      },
    };
    if (act !== 'interrupt')
      state = {
        ...state,
        interrupted: {
          f: { at: AT, launch: 'L1', phase: 'pressed', pressedAt: AT, messaged: 'delivered', cause: 'loop' },
        },
      };
    await late.stuckLadder!.run(
      [{ sessionId: 'f', kind: act === 'interrupt' ? 'interrupt' : 'unanswered', cause: 'loop' }],
      config,
      state,
      write,
    );
  }

  return acts;
}
for (const act of ['nudge', 'interrupt', 'restart', 'stop'] as const) {
  test.each(kinds)(`${act} refuses a fresh %s loop look`, async kind => {
    expect((await attempt(act, 'clear')).includes(act)).toBe(true);
    expect((await attempt(act, kind)).includes(act)).toBe(kind === 'clear');
  });
}
test.each([true, false])('a loop report truthfully names its final outcome (stopped=%s)', stopped => {
  const report = buildLeadReport({ id: 'f', name: 'helper' }, { kind: 'unanswered', loop: true, stopped });
  expect(report.happened).toContain(stopped ? 'stopped it' : 'left it running');
  expect(report.why).toContain('Five consecutive');
  expect(report.options.flatMap(o => o.commands).join(' ')).toContain(stopped ? 'fy resume f' : 'fy stop f');
});
