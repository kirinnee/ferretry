import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { CONVERSATION_STATE, ConversationPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { memoryStatePort } from '../support/state.ts';
import { wardenStandIn } from '../support/warden-plugin.ts';

/**
 * A Codex PANE ferret's pending call must be the LIVE process's, and `undefined` is always safe. The Warden judges the
 * command this returns, so a call that merely sits unanswered in the rollout (a stopped ferret's, an earlier launch's, a
 * moved conversation's) must never come back. Each case drives the whole read: the ferret, the recorded launch and the rollout.
 */

const CALL_AT = '2026-12-20T12:00:01.000Z';
const record = (value: object): string => JSON.stringify(value);
/** The file's header (it names the conversation), an old finished turn, then a live one whose shell call waits unanswered. */
const rolloutLines = (callAt: string): readonly string[] =>
  [
    { type: 'session_meta', payload: { id: 'conv-1', cwd: '/work' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'old' } },
    {
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
    },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'old' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'now' } },
    {
      timestamp: callAt,
      type: 'response_item',
      payload: {
        type: 'function_call',
        call_id: 'pending',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'ls' }),
      },
    },
  ].map(record);

interface Case {
  /** The ferret's state, as Ferrets reports it. */
  readonly state: 'working' | 'idle' | 'starting' | 'stopped';
  /** What the Codex record says, asked once before the tail read and once after it (a function: it can change between). */
  readonly launch: () => Promise<object | undefined>;
  /** The call's own stamp (the same length as the default, so the file's byte positions do not move). */
  readonly callAt?: string;
  /** The ferret stops while its tail is being read (after the first state check, before the answer). */
  readonly stopsDuringTail?: boolean;
}

/** The whole rollout the cases read, and where its LAST record (the waiting call) starts. */
const lines = rolloutLines(CALL_AT);
const length = new TextEncoder().encode(lines.join('\n') + '\n').length;
const callStart = new TextEncoder().encode(lines.slice(0, -1).join('\n') + '\n').length;

async function pendingOf(run: Case): Promise<unknown> {
  const id = ferretId('f1');
  const bytes = new TextEncoder().encode(rolloutLines(run.callAt ?? CALL_AT).join('\n') + '\n');
  const fake = new FakeFerrets();
  fake.add({ id, harness: 'codex', state: run.state });
  const ferrets = Object.assign(fake, {
    harness: async () =>
      ({
        transcriptBytes: async () => ({
          format: 'codex',
          file: 'rollout',
          size: bytes.length,
          mtimeMs: 1,
          read: async (offset: number, length: number) => {
            if (run.stopsDuringTail === true) fake.setState(id, 'stopped');
            return bytes.slice(offset, offset + length);
          },
          stat: async () => ({ size: bytes.length, mtimeMs: 1 }),
          close: async () => undefined,
        }),
      }) as never,
  });
  const conversation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) =>
      daemon.build?.({ ...ctx, kernel: { ...ctx.kernel, state: memoryStatePort(CONVERSATION_STATE) } }),
  } as typeof daemon;
  const host = await testHost({
    plugins: [conversation, wardenStandIn],
    clock: fixedClock('2026-11-07T09:00:00Z'),
    fakes: { mailbox: new FakeMailbox(), ferrets, asks: new StubAsksV2() },
    uses: {
      codex: {
        view: async () => undefined,
        discovery: async () => undefined,
        recordedLaunch: async () => await run.launch(),
      },
    },
  });
  try {
    return await host.provided(ConversationPort, 'warden').pendingToolUse?.(id);
  } finally {
    await host.stop();
  }
}

/** The record of a launch whose rollout was empty (a fresh start): every call in the file is after its position 0. */
const launchOf = (launchId: string, rollout: object = { position: 0 }): object => ({
  channel: 'typed',
  launchId,
  rollout,
});
const CALL = { toolUseId: 'pending', tool: 'exec_command', input: { command: 'ls' } };

describe('a Codex pane call is offered only while its launch is the live one', () => {
  test('a working ferret on a stable launch record answers the call (the control for every case below)', async () => {
    expect(await pendingOf({ state: 'working', launch: async () => launchOf('A') })).toEqual(CALL);
    expect(await pendingOf({ state: 'idle', launch: async () => launchOf('A') })).toEqual(CALL);
  });

  test('a ferret that stops while the tail is being read answers nothing (no process is left to wait)', async () => {
    expect(
      await pendingOf({ state: 'working', launch: async () => launchOf('A'), stopsDuringTail: true }),
    ).toBeUndefined();
  });

  for (const state of ['stopped', 'starting'] as const) {
    test(`a ${state} ferret with an old unanswered call answers nothing (the record outlives the process)`, async () => {
      expect(await pendingOf({ state, launch: async () => launchOf('A') })).toBeUndefined();
    });
  }

  test('a relaunch while the tail is read answers nothing: the record read after is not the one read before', async () => {
    const reads = ['A', 'B'];
    expect(await pendingOf({ state: 'working', launch: async () => launchOf(reads.shift() ?? 'B') })).toBeUndefined();
  });

  test('a record that vanished while the tail was read answers nothing', async () => {
    const reads: (object | undefined)[] = [launchOf('A'), undefined];
    expect(await pendingOf({ state: 'working', launch: async () => reads.shift() })).toBeUndefined();
  });

  test('a launch record with no launch id is no proof of which launch it is', async () => {
    const { launchId: _id, ...anonymous } = launchOf('A') as Record<string, unknown>;
    expect(await pendingOf({ state: 'working', launch: async () => anonymous })).toBeUndefined();
  });
});

describe('a Codex pane call is offered only from the conversation file, and the place, the launch began at', () => {
  const resumed = (conversation: string, position: number): object => launchOf('A', { conversation, position });

  test('a resume answers the call the new process wrote after the position the launch began at', async () => {
    expect(await pendingOf({ state: 'working', launch: async () => resumed('conv-1', callStart) })).toEqual(CALL);
  });

  test("an unanswered call from before the position (a dead process's, or an imported one) answers nothing", async () => {
    expect(await pendingOf({ state: 'working', launch: async () => resumed('conv-1', callStart + 1) })).toBeUndefined();
    expect(await pendingOf({ state: 'working', launch: async () => resumed('conv-1', length) })).toBeUndefined();
  });

  test('a moved conversation, stamped far in the future by a source clock that was ahead, answers nothing', async () => {
    const future = '2099-01-01T00:00:00.000Z';
    // The stamp decides nothing: began just before the call it is live, began after the whole imported file it is not.
    const live = { state: 'working' as const, launch: async () => resumed('conv-1', callStart), callAt: future };
    expect(await pendingOf(live)).toEqual(CALL);
    const moved = { ...live, launch: async () => resumed('conv-1', length) };
    expect(await pendingOf(moved)).toBeUndefined();
  });

  test("a position in another conversation's file proves nothing about this one", async () => {
    expect(await pendingOf({ state: 'working', launch: async () => resumed('conv-2', 0) })).toBeUndefined();
  });
});
