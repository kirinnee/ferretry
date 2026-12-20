import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { CONVERSATION_STATE, ConversationPort, pendingToolUseIn, type TranscriptEvent } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { memoryStatePort } from '../support/state.ts';
import { wardenStandIn } from '../support/warden-plugin.ts';
import { TranscriptReadService } from '../../daemon/reader/lib/reads.ts';
import { CodexTranscriptParser } from '../../daemon/reader/lib/transcript/codex.ts';

/**
 * The shell call a CODEX ferret waits on. Codex writes no turn on a call, so the reader carries the turn forward from the
 * rollout's turn markers (`turnId`, and `turnEnded` for a turn that was completed or aborted later in the read) and the
 * Warden's read groups a call by it, as it groups a Claude call by its assistant message.
 */

const call = (
  id: string,
  input: unknown,
  turnId: string | null = 't2',
  name = 'exec_command',
  extra = {},
): TranscriptEvent =>
  ({
    kind: 'tool-call',
    role: 'assistant',
    ...(turnId === null ? {} : { turnId }),
    call: { id, name, input },
    ...extra,
  }) as TranscriptEvent;
const result = (callId: string): TranscriptEvent => ({
  kind: 'tool-result',
  role: 'tool',
  result: { callId, content: 'ok', isError: false },
});
const said = (turnId: string | null, role: 'user' | 'assistant' = 'assistant'): TranscriptEvent =>
  ({ kind: 'message', role, text: 'x', ...(turnId === null ? {} : { turnId }) }) as TranscriptEvent;
/** What proves turn t2 began inside the window: a record of the turn before it. */
const before = [said('t1'), said('t2', 'user')];

describe('transcript candidates require a proved Codex pane launch', () => {
  for (const channel of ['typed', 'protocol', 'unrecorded', 'no method', 'no port', 'throws'] as const) {
    test(`${channel}: only a recorded typed launch offers the transcript call`, async () => {
      const id = ferretId('f1');
      const bytes = new TextEncoder().encode(
        [
          { type: 'event_msg', payload: { type: 'task_started', turn_id: 'old' } },
          {
            type: 'response_item',
            payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
          },
          { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'old' } },
          { type: 'event_msg', payload: { type: 'task_started', turn_id: 'now' } },
          {
            type: 'response_item',
            payload: {
              type: 'function_call',
              call_id: 'pending',
              name: 'exec_command',
              arguments: JSON.stringify({ cmd: 'ls' }),
            },
          },
        ]
          .map(record => JSON.stringify(record))
          .join('\n') + '\n',
      );
      const fake = new FakeFerrets();
      fake.add({ id, harness: 'codex', state: 'working' });
      const ferrets = Object.assign(fake, {
        harness: async () =>
          ({
            transcriptBytes: async () => ({
              format: 'codex',
              file: 'rollout',
              size: bytes.length,
              mtimeMs: 1,
              read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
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
        fakes: {
          mailbox: new FakeMailbox(),
          ferrets,
          asks: new StubAsksV2(),
        },
        uses: {
          ...(channel === 'no port'
            ? {}
            : {
                codex: {
                  view: async () => undefined,
                  discovery: async () => undefined,
                  ...(channel === 'no method'
                    ? {}
                    : {
                        recordedLaunchChannel: async () => {
                          if (channel === 'throws') throw new Error('unreadable launch');
                          return channel === 'unrecorded' ? undefined : channel;
                        },
                      }),
                },
              }),
        },
      });
      try {
        const pending = await host.provided(ConversationPort, 'warden').pendingToolUse?.(id);
        if (channel === 'typed')
          expect(pending).toEqual({ toolUseId: 'pending', tool: 'exec_command', input: { command: 'ls' } });
        else expect(pending).toBeUndefined();
      } finally {
        await host.stop();
      }
    });
  }
});

describe('a Codex shell call is the one a ferret waits on (pendingToolUseIn)', () => {
  test('answers with the id, the tool and the cmd as the command, when the window holds the start of the call’s turn', () => {
    expect(
      pendingToolUseIn([...before, call('c1', { cmd: 'rm -rf build', workdir: '/w', justification: 'j' })]),
    ).toEqual({
      toolUseId: 'c1',
      tool: 'exec_command',
      input: { command: 'rm -rf build' },
    });
  });

  test('is none when the window starts inside the turn: nothing of another turn comes before it', () => {
    expect(pendingToolUseIn([call('c1', { cmd: 'ls' })])).toBeUndefined();
    expect(pendingToolUseIn([said('t2', 'user'), call('c1', { cmd: 'ls' })])).toBeUndefined();
  });

  test('a record that names no turn proves nothing about where a turn starts', () => {
    expect(pendingToolUseIn([said(null), said('t2', 'user'), call('c1', { cmd: 'ls' })])).toBeUndefined();
  });

  test('is none for a call that names no turn (before any turn marker, or after a turn ended with no new start)', () => {
    expect(pendingToolUseIn([...before, call('c1', { cmd: 'ls' }, null)])).toBeUndefined();
  });

  test('is none when the call already has its output', () => {
    expect(pendingToolUseIn([...before, call('c1', { cmd: 'ls' }), result('c1')])).toBeUndefined();
  });

  test('is none when another shell call of the tail is still waiting, in either order', () => {
    expect(pendingToolUseIn([...before, call('c0', { cmd: 'pwd' }), call('c1', { cmd: 'ls' })])).toBeUndefined();
    expect(pendingToolUseIn([...before, call('c0', { cmd: 'pwd' }), result('c0'), call('c1', { cmd: 'ls' })])).toEqual({
      toolUseId: 'c1',
      tool: 'exec_command',
      input: { command: 'ls' },
    });
  });

  test('is none for a call of a turn that was completed or aborted with no output for it (a cancelled turn)', () => {
    expect(
      pendingToolUseIn([...before, call('c1', { cmd: 'ls' }, 't2', 'exec_command', { turnEnded: true })]),
    ).toBeUndefined();
  });

  test('is none when a record of ANOTHER turn came after the call (a later turn began)', () => {
    expect(pendingToolUseIn([...before, call('c1', { cmd: 'ls' }), said('t3', 'user')])).toBeUndefined();
    expect(pendingToolUseIn([...before, call('c1', { cmd: 'ls' }), said(null)])).toBeUndefined();
  });

  test('a record of the same turn after the call does not hide it', () => {
    expect(pendingToolUseIn([...before, call('c1', { cmd: 'ls' }), said('t2')])).toMatchObject({ toolUseId: 'c1' });
  });

  test('is none for any form that is not the measured one: another tool, a missing or non-string cmd, the Claude field', () => {
    for (const [name, input] of [
      ['shell', { command: ['bash', '-lc', 'ls'] }],
      ['shell_command', { command: 'ls' }],
      ['local_shell', { action: { command: ['ls'] } }],
      ['exec_command', { command: 'ls' }],
      ['exec_command', {}],
      ['exec_command', { cmd: 3 }],
      ['exec_command', { cmd: ['ls'] }],
      ['exec_command', 'ls'],
      ['exec_command', null],
      ['exec_command', ['ls']],
    ] as const)
      expect(pendingToolUseIn([...before, call('c1', input, 't2', name)])).toBeUndefined();
  });

  test('another tool waiting earlier in the turn does not hide the shell call', () => {
    expect(
      pendingToolUseIn([...before, call('c0', { path: 'x' }, 't2', 'view_image'), call('c1', { cmd: 'ls' })]),
    ).toMatchObject({
      toolUseId: 'c1',
    });
  });
});

describe('the command is the one the real pinned Codex shows on its approval screen', () => {
  const dir = new URL('../fixtures/codex-approval/', import.meta.url);
  const codec = {
    tag: async (input: Uint8Array) => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
    matches: async () => true,
  };
  const noMask = {
    redact: async (text: string) => text,
    batch: async <T>(work: (scope: never) => Promise<T>) =>
      await work({ text: async (value: string) => value, data: async (value: unknown) => value } as never),
  };
  /** An earlier, finished turn: the proof that the call's own turn starts inside the window (a ferret's first turn has none). */
  const priorTurn = [
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-before' } },
    {
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
    },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-before' } },
  ]
    .map(line => JSON.stringify(line))
    .join('\n');
  const eventsOf = async (rollout: string) => {
    const parsed = new CodexTranscriptParser().parse({ text: rollout, source: 'rollout.jsonl', sessionId: 's1' });
    expect(parsed.issues).toEqual([]);
    const tail = await new TranscriptReadService(
      { tail: async () => ({ kind: 'read', events: parsed.events }) },
      { read: async () => ({ kind: 'unreadable' }) },
      codec,
      noMask as never,
    ).transcriptEvents('s1', undefined);
    return tail.events;
  };
  /** The command as the screen shows it: the text after `$ ` up to the choices, the two-space gutter taken off every line. */
  const screenCommand = (screen: string): string => {
    const lines = screen.split('\n');
    const start = lines.findIndex(line => line.startsWith('  $ '));
    const end = lines.findIndex((line, at) => at > start && line.startsWith('›'));
    return lines
      .slice(start, end)
      .map(line => line.slice(2).replace(/^\$ /u, ''))
      .join('\n')
      .trim();
  };
  const read = (name: string, kind: 'rollout.jsonl' | 'screen.txt') =>
    readFileSync(new URL(`${name}.${kind}`, dir), 'utf8');
  const squash = (text: string): string => text.replace(/\s+/gu, ' ').trim();

  for (const [name, exact] of [
    ['exec-simple', true],
    ['exec-multiline', true],
    ['exec-quotes', true],
    ['exec-unicode', true],
    // The terminal shows a tab as a space and wraps a long line at the pane width: only the words must agree.
    ['exec-tab-spaces', false],
    ['exec-long-wrapped', false],
  ] as const) {
    test(`${name}: pendingToolUse is the command on the screen`, async () => {
      const events = await eventsOf(`${priorTurn}\n${read(name, 'rollout.jsonl')}`);
      const pending = pendingToolUseIn(events);
      expect(pending).toMatchObject({ tool: 'exec_command', toolUseId: 'call_stt_1' });
      const shown = screenCommand(read(name, 'screen.txt'));
      if (exact) expect(pending?.input.command).toBe(shown);
      else expect(squash(pending?.input.command ?? '')).toBe(squash(shown));
    });
  }

  test('a ferret’s first turn has no earlier turn in the window: none, however the call looks', async () => {
    expect(pendingToolUseIn(await eventsOf(read('exec-simple', 'rollout.jsonl')))).toBeUndefined();
  });

  for (const [name, boundary] of [
    ['newer task_started', { type: 'event_msg', payload: { type: 'task_started', turn_id: 'new-turn' } }],
    ['unproved task_started', { type: 'event_msg', payload: { type: 'task_started' } }],
    ['newer turn_context', { type: 'turn_context', payload: { turn_id: 'new-turn', model: 'm' } }],
    ['unproved turn_context', { type: 'turn_context', payload: { model: 'm' } }],
    [
      'restarted task_started with the same id',
      { type: 'event_msg', payload: { type: 'task_started', turn_id: '01a2931d-4817-71a1-a0b3-b6e66bf36605' } },
    ],
  ] as const) {
    test(`a trailing ${name} refuses the previous unanswered call without a recorded end`, async () => {
      const events = await eventsOf(
        `${priorTurn}\n${read('exec-simple', 'rollout.jsonl')}${JSON.stringify(boundary)}\n`,
      );
      expect(pendingToolUseIn(events)).toBeUndefined();
    });
  }

  test('the same call after its turn was aborted is none (a cancelled turn)', async () => {
    const aborted = JSON.stringify({
      type: 'event_msg',
      payload: { type: 'turn_aborted', turn_id: '01a2931d-4817-71a1-a0b3-b6e66bf36605' },
    });
    expect(
      pendingToolUseIn(await eventsOf(`${priorTurn}\n${read('exec-simple', 'rollout.jsonl')}${aborted}\n`)),
    ).toBeUndefined();
  });
});

describe('a compaction inside a turn keeps that turn (Codex 0.170/0.174 thread-settings checkpoint)', () => {
  // Source-derived order: after a same-turn TurnContext, compaction checkpoints the thread settings (a record that names no
  // turn) and keeps sampling in the same turn, so the next shell approval still belongs to it.
  const line = (type: string, payload: object) => JSON.stringify({ type, payload });
  const rollout = (...between: string[]) =>
    [
      line('event_msg', { type: 'task_started', turn_id: 'turn-before' }),
      line('response_item', {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'ok' }],
      }),
      line('event_msg', { type: 'task_complete', turn_id: 'turn-before' }),
      line('event_msg', { type: 'task_started', turn_id: 'T' }),
      line('turn_context', { turn_id: 'T', model: 'fake-model' }),
      ...between,
      line('response_item', {
        type: 'function_call',
        call_id: 'pending',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'rm -rf build' }),
      }),
    ].join('\n') + '\n';
  const checkpoint = line('event_msg', {
    type: 'thread_settings_applied',
    thread_settings: { model: 'fake-model', reasoning_effort: 'high' },
  });
  const eventsOf = async (text: string) => {
    const parsed = new CodexTranscriptParser().parse({ text, source: 'rollout.jsonl', sessionId: 's1' });
    expect(parsed.issues).toEqual([]);
    const tail = await new TranscriptReadService(
      { tail: async () => ({ kind: 'read', events: parsed.events }) },
      { read: async () => ({ kind: 'unreadable' }) },
      { tag: async (input: Uint8Array) => input, matches: async () => true },
      {
        redact: async (value: string) => value,
        batch: async <T>(work: (scope: never) => Promise<T>) =>
          await work({ text: async (value: string) => value, data: async (value: unknown) => value } as never),
      } as never,
    ).transcriptEvents('s1', undefined);
    return tail.events;
  };

  test('a thread-settings checkpoint after the turn_context keeps the call in its turn: it is the pending command', async () => {
    const compaction = line('compacted', { message: 'summary' });
    expect(pendingToolUseIn(await eventsOf(rollout(compaction, checkpoint)))).toEqual({
      toolUseId: 'pending',
      tool: 'exec_command',
      input: { command: 'rm -rf build' },
    });
  });

  test('a checkpoint right after the turn_context, with no compaction record, keeps the turn too', async () => {
    expect(pendingToolUseIn(await eventsOf(rollout(checkpoint)))).toMatchObject({ toolUseId: 'pending' });
  });

  test('a checkpoint still does not hide a real boundary: a later unproved turn_context refuses the call', async () => {
    const unproved = line('turn_context', { model: 'm' });
    expect(pendingToolUseIn(await eventsOf(rollout(checkpoint) + unproved + '\n'))).toBeUndefined();
  });
});

/**
 * ONE invariant, one table: a Codex shell call is the pending command only with POSITIVE proof that it belongs to the live
 * turn; everything else fails closed (`undefined`: no auto-decision). Each row names the proof that makes it eligible, or the
 * reason it fails closed. This rule circled twice (r1 compaction, r2 cold resume): a new case is a new row here, not a new branch.
 */
describe('a pending Codex call needs positive proof it is in the live turn (every other case fails closed)', () => {
  const line = (type: string, payload: object) => JSON.stringify({ type, payload });
  const start = (turn?: string) =>
    line('event_msg', { type: 'task_started', ...(turn === undefined ? {} : { turn_id: turn }) });
  const context = (turn?: string) =>
    line('turn_context', { ...(turn === undefined ? {} : { turn_id: turn }), model: 'fake-model' });
  const checkpoint = line('event_msg', {
    type: 'thread_settings_applied',
    thread_settings: { model: 'fake-model', reasoning_effort: 'high' },
  });
  const compacted = line('compacted', { message: 'summary' });
  const call = (id: string) =>
    line('response_item', {
      type: 'function_call',
      call_id: id,
      name: 'exec_command',
      arguments: JSON.stringify({ cmd: 'rm -rf build' }),
    });
  const answer = (id: string) => line('response_item', { type: 'function_call_output', call_id: id, output: 'ok' });
  /** A finished earlier turn: what proves the live turn began inside the window the Warden reads. */
  const earlier = [
    line('event_msg', { type: 'task_started', turn_id: 'turn-before' }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }),
    line('event_msg', { type: 'task_complete', turn_id: 'turn-before' }),
  ];
  const eventsOf = async (lines: readonly string[], prior = true) => {
    const text = [...(prior ? earlier : []), ...lines].join('\n') + '\n';
    const parsed = new CodexTranscriptParser().parse({ text, source: 'rollout.jsonl', sessionId: 's1' });
    expect(parsed.issues).toEqual([]);
    const tail = await new TranscriptReadService(
      { tail: async () => ({ kind: 'read', events: parsed.events }) },
      { read: async () => ({ kind: 'unreadable' }) },
      { tag: async (input: Uint8Array) => input, matches: async () => true },
      {
        redact: async (value: string) => value,
        batch: async <T>(work: (scope: never) => Promise<T>) =>
          await work({ text: async (value: string) => value, data: async (value: unknown) => value } as never),
      } as never,
    ).transcriptEvents('s1', undefined);
    return tail.events;
  };

  const rows: readonly { name: string; because: string; lines: readonly string[]; prior?: false; eligible: boolean }[] =
    [
      {
        name: 'plain open turn',
        because:
          "proof: the call follows the live turn's own start and context, and no later record ends or replaces that turn",
        lines: [start('T'), context('T'), call('c')],
        eligible: true,
      },
      {
        name: 'compaction mid-turn',
        because:
          "proof: the checkpoint directly follows the live turn's own compaction record, with no unanswered call before it",
        lines: [start('T'), context('T'), compacted, checkpoint, call('c')],
        eligible: true,
      },
      {
        name: 'compaction mid-turn after an ANSWERED call',
        because:
          'proof: as above; the call before the compaction was answered, so nothing of the old process is left open',
        lines: [start('T'), context('T'), call('old'), answer('old'), compacted, checkpoint, call('c')],
        eligible: true,
      },
      {
        name: 'checkpoint straight after the turn context',
        because: "proof: the checkpoint directly follows the live turn's own context (compaction writes it there)",
        lines: [start('T'), context('T'), checkpoint, call('c')],
        eligible: true,
      },
      {
        name: 'cold resume checkpoint after an unanswered old call',
        because:
          "fails closed: the checkpoint follows a call, not the turn's context or compaction, so nothing proves it is inside the turn; the dead process's call is stale",
        lines: [start('T'), context('T'), call('old'), checkpoint],
        eligible: false,
      },
      {
        name: 'cold resume checkpoint after an answered call, then a new call',
        because:
          'fails closed: a checkpoint after any other record ends the turn, so the later call has no proved turn',
        lines: [start('T'), context('T'), call('old'), answer('old'), checkpoint, call('c')],
        eligible: false,
      },
      {
        name: 'compaction after an UNANSWERED call, then a checkpoint',
        because:
          'fails closed: an unanswered call sits before the compaction, so the compaction proves nothing about it',
        lines: [start('T'), context('T'), call('old'), compacted, checkpoint],
        eligible: false,
      },
      {
        name: 'a new turn (task_started of another id)',
        because: 'fails closed: a start of another turn ends the earlier turn, whose call is therefore stale',
        lines: [start('T'), context('T'), call('old'), start('U')],
        eligible: false,
      },
      {
        name: 'a new turn (turn_context of another id)',
        because: 'fails closed: a context of another turn replaces the turn, so the earlier call is stale',
        lines: [start('T'), context('T'), call('old'), context('U')],
        eligible: false,
      },
      {
        name: 'an unknown turn (a context that names no turn)',
        because: 'fails closed: a marker with no id cannot be proved to be the same turn, so it ends it',
        lines: [start('T'), context('T'), call('old'), context()],
        eligible: false,
      },
      {
        name: 'an unknown turn (a start that names no turn)',
        because: 'fails closed: a start with no id cannot be proved to be the same turn, so it ends it',
        lines: [start('T'), context('T'), call('old'), start()],
        eligible: false,
      },
      {
        name: 'a same-id restart',
        because:
          'fails closed: the turn restarted under the same id (a revive), so a call before the restart belongs to the dead process',
        lines: [start('T'), context('T'), call('old'), start('T')],
        eligible: false,
      },
      {
        name: 'a checkpoint before any turn',
        because: 'fails closed: no turn marker was read, so the call names no turn at all',
        lines: [checkpoint, call('c')],
        prior: false,
        eligible: false,
      },
    ];

  for (const row of rows) {
    test(`${row.name}: ${row.eligible ? 'eligible' : 'fails closed'} — ${row.because}`, async () => {
      const pending = pendingToolUseIn(await eventsOf(row.lines, row.prior));
      if (row.eligible) expect(pending).toMatchObject({ toolUseId: 'c' });
      else expect(pending).toBeUndefined();
    });
  }
});

/** RED first (design A): a call written before this launch's record belongs to a dead process, whatever the rollout shows after it. */
describe('a call written before the launch is never pending (cold resume with no boundary)', () => {
  const stamped = (time: string, type: string, payload: object) => JSON.stringify({ timestamp: time, type, payload });
  const eventsOf = async (lines: readonly string[]) => {
    const parsed = new CodexTranscriptParser().parse({
      text: lines.join('\n') + '\n',
      source: 'rollout.jsonl',
      sessionId: 's1',
    });
    expect(parsed.issues).toEqual([]);
    const tail = await new TranscriptReadService(
      { tail: async () => ({ kind: 'read', events: parsed.events }) },
      { read: async () => ({ kind: 'unreadable' }) },
      { tag: async (input: Uint8Array) => input, matches: async () => true },
      {
        redact: async (value: string) => value,
        batch: async <T>(work: (scope: never) => Promise<T>) =>
          await work({ text: async (value: string) => value, data: async (value: unknown) => value } as never),
      } as never,
    ).transcriptEvents('s1', undefined);
    return tail.events;
  };
  const rollout = async (callAt: string) =>
    await eventsOf([
      stamped('2026-12-20T10:00:00.000Z', 'event_msg', { type: 'task_started', turn_id: 'turn-before' }),
      stamped('2026-12-20T10:00:00.100Z', 'response_item', {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'ok' }],
      }),
      stamped('2026-12-20T10:00:00.200Z', 'event_msg', { type: 'task_complete', turn_id: 'turn-before' }),
      stamped('2026-12-20T10:01:00.000Z', 'event_msg', { type: 'task_started', turn_id: 'T' }),
      stamped('2026-12-20T10:01:00.100Z', 'turn_context', { turn_id: 'T', model: 'fake-model' }),
      stamped(callAt, 'response_item', {
        type: 'function_call',
        call_id: 'old',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'rm -rf build' }),
      }),
    ]);

  test('the old process wrote the call, the rollout ends there and Codex was cold-resumed: undefined', async () => {
    const events = await rollout('2026-12-20T10:01:05.000Z');
    expect(pendingToolUseIn(events, { notBefore: '2026-12-20T10:30:00.000Z' as never })).toBeUndefined();
  });

  test('the same call written after the launch is pending', async () => {
    const events = await rollout('2026-12-20T10:31:05.000Z');
    expect(pendingToolUseIn(events, { notBefore: '2026-12-20T10:30:00.000Z' as never })).toMatchObject({
      toolUseId: 'old',
    });
  });
});
