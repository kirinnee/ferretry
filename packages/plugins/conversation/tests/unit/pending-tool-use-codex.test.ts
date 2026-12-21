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
 * Warden's read groups a call by it, as it groups a Claude call by its assistant message. Whether the call is LIVE is the launch's
 * position to say: only a call that starts at or after the byte position of the conversation file where the ferret's current
 * launch began is the live process's (`since`).
 */

/** The position the launch began at, and where a live call's record starts (after it). */
const LAUNCHED = 500;
const CALL_AT = '2026-12-20T12:00:01.000Z';
const CALL_BYTES = 1000;
const pending = (events: readonly TranscriptEvent[]) => pendingToolUseIn(events, { since: LAUNCHED });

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
    timestamp: CALL_AT,
    byteOffset: CALL_BYTES,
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
  for (const channel of [
    'typed',
    'typed, launched after the call',
    'typed, no position',
    'typed, no launch id',
    'protocol',
    'unrecorded',
    'no method',
    'no port',
    'throws',
  ] as const) {
    test(`${channel}: only a recorded typed launch that began before the call offers the transcript call`, async () => {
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
            timestamp: CALL_AT,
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
                        recordedLaunch: async () => {
                          if (channel === 'throws') throw new Error('unreadable launch');
                          if (channel === 'unrecorded') return undefined;
                          if (channel === 'protocol') return { channel, launchId: 'A', rollout: { position: 0 } };
                          if (channel === 'typed, no position') return { channel: 'typed' as const, launchId: 'A' };
                          if (channel === 'typed, no launch id')
                            return { channel: 'typed' as const, rollout: { position: 0 } };
                          // The launch began AFTER the call (at the end of the file): the call belongs to an earlier process.
                          if (channel === 'typed, launched after the call')
                            return { channel: 'typed' as const, launchId: 'A', rollout: { position: bytes.length } };
                          return { channel: 'typed' as const, launchId: 'A', rollout: { position: 0 } };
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
    expect(pending([...before, call('c1', { cmd: 'rm -rf build', workdir: '/w', justification: 'j' })])).toEqual({
      toolUseId: 'c1',
      tool: 'exec_command',
      input: { command: 'rm -rf build' },
    });
  });

  test('is none when the window starts inside the turn: nothing of another turn comes before it', () => {
    expect(pending([call('c1', { cmd: 'ls' })])).toBeUndefined();
    expect(pending([said('t2', 'user'), call('c1', { cmd: 'ls' })])).toBeUndefined();
  });

  test('a record that names no turn proves nothing about where a turn starts', () => {
    expect(pending([said(null), said('t2', 'user'), call('c1', { cmd: 'ls' })])).toBeUndefined();
  });

  test('is none for a call that names no turn (before any turn marker, or after a turn ended with no new start)', () => {
    expect(pending([...before, call('c1', { cmd: 'ls' }, null)])).toBeUndefined();
  });

  test('is none when the call already has its output', () => {
    expect(pending([...before, call('c1', { cmd: 'ls' }), result('c1')])).toBeUndefined();
  });

  test('is none when another shell call of the tail is still waiting, in either order', () => {
    expect(pending([...before, call('c0', { cmd: 'pwd' }), call('c1', { cmd: 'ls' })])).toBeUndefined();
    expect(pending([...before, call('c0', { cmd: 'pwd' }), result('c0'), call('c1', { cmd: 'ls' })])).toEqual({
      toolUseId: 'c1',
      tool: 'exec_command',
      input: { command: 'ls' },
    });
  });

  test("an earlier launch's unanswered shell call (before the position) does not compete with the live process's call", () => {
    const dead = (id: string, extra = {}) =>
      call(id, { cmd: 'pwd' }, 't1', 'exec_command', { byteOffset: LAUNCHED - 1, ...extra });
    const events = [said('t1'), dead('c0'), said('t2', 'user'), call('c1', { cmd: 'ls' })];
    expect(pending(events)).toEqual({ toolUseId: 'c1', tool: 'exec_command', input: { command: 'ls' } });
    // The same call is competing when it is at or after the position, or when it names no place in its file (fail closed).
    expect(
      pending([said('t1'), dead('c0', { byteOffset: LAUNCHED }), said('t2', 'user'), call('c1', { cmd: 'ls' })]),
    ).toBeUndefined();
    const unplaced = { ...dead('c0'), byteOffset: undefined } as TranscriptEvent;
    expect(pending([said('t1'), unplaced, said('t2', 'user'), call('c1', { cmd: 'ls' })])).toBeUndefined();
  });

  test('is none for a call of a turn that was completed or aborted with no output for it (a cancelled turn)', () => {
    expect(pending([...before, call('c1', { cmd: 'ls' }, 't2', 'exec_command', { turnEnded: true })])).toBeUndefined();
  });

  test('is none when a record of ANOTHER turn came after the call (a later turn began)', () => {
    expect(pending([...before, call('c1', { cmd: 'ls' }), said('t3', 'user')])).toBeUndefined();
    expect(pending([...before, call('c1', { cmd: 'ls' }), said(null)])).toBeUndefined();
  });

  test('a record of the same turn after the call does not hide it', () => {
    expect(pending([...before, call('c1', { cmd: 'ls' }), said('t2')])).toMatchObject({ toolUseId: 'c1' });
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
      expect(pending([...before, call('c1', input, 't2', name)])).toBeUndefined();
  });

  test('another tool waiting earlier in the turn does not hide the shell call', () => {
    expect(
      pending([...before, call('c0', { path: 'x' }, 't2', 'view_image'), call('c1', { cmd: 'ls' })]),
    ).toMatchObject({
      toolUseId: 'c1',
    });
  });
});

describe('the command is the one the real pinned Codex shows on its approval screen', () => {
  const dir = new URL('../fixtures/codex-approval/', import.meta.url);
  /** The fixtures are the whole file of a fresh launch: everything in them is after its position 0. */
  const pendingLive = (events: readonly TranscriptEvent[]) => pendingToolUseIn(events, { since: 0 });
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
      const found = pendingLive(events);
      expect(found).toMatchObject({ tool: 'exec_command', toolUseId: 'call_stt_1' });
      const shown = screenCommand(read(name, 'screen.txt'));
      if (exact) expect(found?.input.command).toBe(shown);
      else expect(squash(found?.input.command ?? '')).toBe(squash(shown));
    });
  }

  test('a ferret’s first turn has no earlier turn in the window: none, however the call looks', async () => {
    expect(pendingLive(await eventsOf(read('exec-simple', 'rollout.jsonl')))).toBeUndefined();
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
      expect(pendingLive(events)).toBeUndefined();
    });
  }

  test('the same call after its turn was aborted is none (a cancelled turn)', async () => {
    const aborted = JSON.stringify({
      type: 'event_msg',
      payload: { type: 'turn_aborted', turn_id: '01a2931d-4817-71a1-a0b3-b6e66bf36605' },
    });
    expect(
      pendingLive(await eventsOf(`${priorTurn}\n${read('exec-simple', 'rollout.jsonl')}${aborted}\n`)),
    ).toBeUndefined();
  });
});

/**
 * ONE invariant, one table. The rollout only GROUPS a Codex call by turn; whether the call is LIVE comes from the launch time:
 * it is pending only if the live process wrote it, that is, its own timestamp is strictly after the instant the daemon wrote the
 * ferret's launch record (before it started the process). Each row states its proof, or why it fails closed (`undefined`: no
 * auto-decision). A new case is a new row here, not a new branch. A `LAUNCH` marker is where the daemon wrote the launch
 * record (a cold resume: everything before it was written by a dead process); with none, the record came before every line.
 */
describe('a pending Codex call is live only if THIS launch wrote it (every other case fails closed)', () => {
  /** The launch began here: the file is this long, and its process then wrote the next line. */
  const LAUNCH = 'LAUNCH';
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
  const at = (index: number) => Date.UTC(2026, 11, 20, 10, 0, 0) + index * 1000;
  /** The read of these lines, each stamped one second after the last, and the launch position the marker says (`undefined`: no record). */
  const readOf = async (lines: readonly string[], prior: boolean, recorded: boolean) => {
    const all = [...(prior ? earlier : []), ...lines];
    // The launch began where the file ended when the marker stands: before any line, when there is none.
    let since: number | undefined = recorded ? 0 : undefined;
    const stamped: string[] = [];
    let length = 0;
    for (const text of all) {
      if (text === LAUNCH) {
        if (recorded) since = length;
        continue;
      }
      const written = JSON.stringify({ timestamp: new Date(at(stamped.length)).toISOString(), ...JSON.parse(text) });
      stamped.push(written);
      length += new TextEncoder().encode(written).length + 1;
    }
    const parsed = new CodexTranscriptParser().parse({
      text: stamped.join('\n') + '\n',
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
    return { events: tail.events, since };
  };

  const rows: readonly {
    name: string;
    because: string;
    lines: readonly string[];
    prior?: false;
    /** `none`: the launch record is missing, damaged or has no position. */
    record?: 'none';
    eligible: boolean;
  }[] = [
    {
      name: 'plain open turn',
      because: 'proof: the live process wrote the call after the launch record, inside the turn it opened',
      lines: [LAUNCH, start('T'), context('T'), call('c')],
      eligible: true,
    },
    {
      name: 'compaction mid-turn',
      because: 'proof: as above; the checkpoint compaction writes is no boundary, it carries the turn',
      lines: [LAUNCH, start('T'), context('T'), compacted, checkpoint, call('c')],
      eligible: true,
    },
    {
      name: 'compaction mid-turn after an ANSWERED call',
      because: 'proof: as above; the call before the compaction was answered, so nothing else is waiting',
      lines: [LAUNCH, start('T'), context('T'), call('old'), answer('old'), compacted, checkpoint, call('c')],
      eligible: true,
    },
    {
      name: 'checkpoint straight after the turn context',
      because: 'proof: the call is after the launch record and the checkpoint carries the turn',
      lines: [LAUNCH, start('T'), context('T'), checkpoint, call('c')],
      eligible: true,
    },
    {
      name: 'the first turn after a (re)launch',
      because: 'proof: earlier turns sit in the window, the new process then opened this turn and wrote its call',
      lines: [LAUNCH, start('T'), context('T'), call('c')],
      eligible: true,
    },
    {
      name: 'cold resume, then the new process answers and calls again in the same turn',
      because: 'proof: the old call was answered and the new call is after the launch record',
      lines: [start('T'), context('T'), call('old'), LAUNCH, checkpoint, answer('old'), call('c')],
      eligible: true,
    },
    {
      name: 'cold resume with a checkpoint after an unanswered old call',
      because: 'fails closed: the call is older than the launch record, so the dead process wrote it',
      lines: [start('T'), context('T'), call('old'), LAUNCH, checkpoint],
      eligible: false,
    },
    {
      name: 'cold resume with NO boundary after an unanswered old call',
      because: 'fails closed: the rollout shows nothing after the call, but the call is older than the launch record',
      lines: [start('T'), context('T'), call('old'), LAUNCH],
      eligible: false,
    },
    {
      name: 'cold resume after a compaction and an unanswered old call',
      because:
        'fails closed: the call is older than the launch record, however the compaction and checkpoint follow it',
      lines: [start('T'), context('T'), call('old'), compacted, LAUNCH, checkpoint],
      eligible: false,
    },
    {
      name: 'cold resume, a new call while the old one is still unanswered',
      because:
        "the dead process's unanswered call is before the launch position, so it is no prompt on screen: the live call is offered",
      lines: [start('T'), context('T'), call('old'), LAUNCH, checkpoint, call('c')],
      eligible: true,
    },
    {
      name: 'a new turn (task_started of another id)',
      because: 'fails closed: a start of another turn supersedes the earlier turn, whose call is therefore stale',
      lines: [LAUNCH, start('T'), context('T'), call('old'), start('U')],
      eligible: false,
    },
    {
      name: 'a new turn (turn_context of another id)',
      because: 'fails closed: a context of another turn supersedes the turn, so the earlier call is stale',
      lines: [LAUNCH, start('T'), context('T'), call('old'), context('U')],
      eligible: false,
    },
    {
      name: 'an unknown turn (a context that names no turn)',
      because: 'fails closed: a marker with no id cannot be the same turn, so it supersedes it',
      lines: [LAUNCH, start('T'), context('T'), call('old'), context()],
      eligible: false,
    },
    {
      name: 'an unknown turn (a start that names no turn)',
      because: 'fails closed: a start with no id cannot be the same turn, so it supersedes it',
      lines: [LAUNCH, start('T'), context('T'), call('old'), start()],
      eligible: false,
    },
    {
      name: 'a same-id restart',
      because: 'fails closed: the turn restarted under the same id (a revive), so a call before the restart is stale',
      lines: [LAUNCH, start('T'), context('T'), call('old'), start('T')],
      eligible: false,
    },
    {
      name: 'a real boundary after a checkpoint',
      because: 'fails closed: the checkpoint is no boundary, but the later context without a turn supersedes the call',
      lines: [LAUNCH, start('T'), context('T'), checkpoint, call('old'), context()],
      eligible: false,
    },
    {
      name: 'a checkpoint before any turn',
      because: 'fails closed: no turn marker was read, so the call names no turn at all',
      lines: [LAUNCH, checkpoint, call('c')],
      prior: false,
      eligible: false,
    },
    {
      name: 'no launch record',
      because: 'fails closed: with no record there is no launch time, whatever the rollout shows',
      lines: [start('T'), context('T'), call('c')],
      record: 'none',
      eligible: false,
    },
  ];

  for (const row of rows) {
    test(`${row.name}: ${row.eligible ? 'eligible' : 'fails closed'} — ${row.because}`, async () => {
      const { events, since } = await readOf(row.lines, row.prior !== false, row.record !== 'none');
      const found = pendingToolUseIn(events, { since });
      if (row.eligible) expect(found).toMatchObject({ toolUseId: 'c' });
      else expect(found).toBeUndefined();
    });
  }

  test('a launch record without a position (an older record) is no proof', async () => {
    const { events } = await readOf([start('T'), context('T'), call('c')], true, true);
    expect(pendingToolUseIn(events, {})).toBeUndefined();
    expect(pendingToolUseIn(events)).toBeUndefined();
  });

  test('a call that names no place in its file is no proof', async () => {
    const { events, since } = await readOf([LAUNCH, start('T'), context('T'), call('c')], true, true);
    const last = events.length - 1;
    const without = events.map((event, index) => {
      if (index !== last || event.kind !== 'tool-call') return event;
      const { byteOffset: _at, ...rest } = event;
      return rest;
    });
    expect(pendingToolUseIn(events, { since })).toMatchObject({ toolUseId: 'c' });
    expect(pendingToolUseIn(without as TranscriptEvent[], { since })).toBeUndefined();
  });

  test("the call is the live process's from the very byte the launch began at, and not from one byte before it", async () => {
    const { events, since } = await readOf([LAUNCH, start('T'), context('T'), call('c')], true, true);
    const at = (events.findLast(event => event.kind === 'tool-call') as { byteOffset: number }).byteOffset;
    expect(pendingToolUseIn(events, { since: at })).toMatchObject({ toolUseId: 'c' });
    expect(pendingToolUseIn(events, { since: at + 1 })).toBeUndefined();
    expect(since).toBeLessThanOrEqual(at);
  });

  test("a moved conversation keeps another machine's stamps: stamps are no evidence, only position is", async () => {
    // Everything of the imported file was written before the launch began here: its position is the end of that file, however
    // far AHEAD of this machine's clock the stamps are (a clock cutoff would have called the unanswered call live).
    const { events } = await readOf([start('T'), context('T'), call('c')], true, true);
    const future = events.map(event => ({ ...event, timestamp: '2099-01-01T00:00:00.000Z' })) as TranscriptEvent[];
    const last = future.findLast(event => event.kind === 'tool-call') as { byteOffset: number };
    expect(pendingToolUseIn(future, { since: 0 })).toMatchObject({ toolUseId: 'c' });
    expect(pendingToolUseIn(future, { since: last.byteOffset + 1 })).toBeUndefined();
  });
});
