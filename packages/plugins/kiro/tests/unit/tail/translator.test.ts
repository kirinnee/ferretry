import { describe, expect, it } from 'bun:test';
import { kiroTailImplementation } from '../../../tail/index.ts';
import { decodeCursor } from '../../../tail/lib/cursor.ts';
import { bytesOf, firstLines, fixtureBytes, line, read, translator, turnOf } from './support.ts';

const V = '3.11.1';
const U1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const T1 = '22222222-aaaa-4aaa-8aaa-000000000001';
const U2 = '11111111-aaaa-4aaa-8aaa-000000000002';
const T2 = '22222222-aaaa-4aaa-8aaa-000000000002';

describe('Kiro tail: a turn', () => {
  it('turns a plain turn into the turn start, the person, the reply and the turn end, with one proof and no usage', () => {
    const bytes = fixtureBytes(V, 'plain-turn');
    const out = read(bytes);
    expect<unknown>(out.records).toEqual([
      { recordId: U1, kind: 'user', text: 'Say hello to the demo.', at: '2026-12-20T09:00:01.000Z' },
      { recordId: `${T1}-turn-start`, kind: 'turn', text: 'start', turnId: T1, at: '2026-12-20T09:00:02.000Z' },
      {
        recordId: `${T1}-say`,
        kind: 'assistant-text',
        text: 'Hello from the demo.',
        turnId: T1,
        at: '2026-12-20T09:00:04.000Z',
      },
      { recordId: `${T1}-turn-end`, kind: 'turn', text: 'end', turnId: T1, at: '2026-12-20T09:00:05.000Z' },
    ]);
    expect<unknown>(out.proofs).toEqual([{ key: U1, recordId: U1, via: 'transcript' }]);
    expect<unknown>(out.registers).toEqual([
      { register: 'turn', value: { state: 'idle', turnId: T1, since: '2026-12-20T09:00:05.000Z' } },
    ]);
    expect<unknown>([out.gaps, out.consumed]).toEqual([[], bytes.length]);
    expect(decodeCursor(out.cursor)).toMatchObject({ offset: bytes.length, skipped: 0, asking: [] });
  });

  it('pairs a tool call with its result and shows the question from the moment it is asked until it is answered', () => {
    const out = read(fixtureBytes(V, 'tool-turn'));
    expect<unknown>(out.records.map(record => [record.kind, record.recordId])).toEqual([
      ['user', U2],
      ['turn', `${T2}-turn-start`],
      ['assistant-text', `${T2}-say`],
      ['tool-call', 'call_demo_a-call'],
      ['tool-result', 'call_demo_a-result'],
      ['assistant-text', `${T2}-say-2`],
      ['turn', `${T2}-turn-end`],
    ]);
    expect<unknown>(out.records[3]).toMatchObject({
      text: 'Running ls: ls demo',
      tool: { name: 'shell', id: 'call_demo_a' },
      turnId: T2,
    });
    expect<unknown>(out.records[4]).toMatchObject({
      text: 'one.txt two.txt',
      tool: { name: 'run_command', id: 'call_demo_a' },
    });
    expect<unknown>(out.registers).toEqual([
      {
        register: 'approvals',
        upsert: {
          id: 'run_command_demo_a:1',
          kind: 'permission',
          summary: 'Run ls demo?',
          options: ['accept', 'accept-session', 'decline'],
        },
      },
      { register: 'approvals', remove: 'run_command_demo_a:1' },
      { register: 'turn', value: { state: 'idle', turnId: T2, since: '2026-12-20T09:00:14.000Z' } },
    ]);
  });

  it('says waiting_approval while a question is open and working again once it is answered, across two reads', () => {
    const bytes = fixtureBytes(V, 'tool-turn');
    const asked = read(firstLines(bytes, 6));
    expect(turnOf(asked)).toBe('waiting_approval');
    expect(decodeCursor(asked.cursor)).toMatchObject({ turn: T2, asking: ['run_command_demo_a:1'] });
    const rest = bytes.subarray(asked.consumed);
    const answered = read(rest, { from: asked.consumed, cursor: asked.cursor });
    expect<unknown>(answered.registers[0]).toEqual({ register: 'approvals', remove: 'run_command_demo_a:1' });
    expect(turnOf(answered)).toBe('idle');
    const middle = read(firstLines(bytes, 7).subarray(asked.consumed), { from: asked.consumed, cursor: asked.cursor });
    expect(turnOf(middle)).toBe('working');
    expect(decodeCursor(middle.cursor)?.asking).toEqual([]);
  });

  it('reads the same bytes twice to the same records, so nothing is doubled', () => {
    const bytes = fixtureBytes(V, 'tool-turn');
    expect<unknown>(read(bytes).records).toEqual(read(bytes).records);
  });

  it('ends a turn that did not end normally as stopped and closes whatever it still asked', () => {
    const start = line(`${T1}-turn-start`, { type: 'turn_start', turnId: T1 });
    const asked = line('run_command_x', {
      type: 'pending_interaction',
      toolCallId: 'run_command_x',
      consentRound: 2,
      options: [],
    });
    const end = line(`${T1}-turn-end`, { type: 'turn_end', turnId: T1, stopReason: 'cancelled' });
    const out = read(bytesOf(start, asked, end));
    expect<unknown>(out.records[1]).toMatchObject({ kind: 'turn', text: 'aborted', turnId: T1 });
    expect<unknown>(out.registers).toEqual([
      {
        register: 'approvals',
        upsert: { id: 'run_command_x:2', kind: 'user-input', summary: 'Kiro asks for permission', options: [] },
      },
      { register: 'approvals', remove: 'run_command_x:2' },
      { register: 'turn', value: { state: 'stopped', turnId: T1, since: '2026-12-20T09:00:00.000Z' } },
    ]);
    expect(decodeCursor(out.cursor)?.asking).toEqual([]);
  });

  it('stays waiting while another question is still open after one is answered', () => {
    const ask = (id: string) => line(id, { type: 'pending_interaction', toolCallId: id, consentRound: 1, options: [] });
    const done = line('a', { type: 'interaction_resolved', toolCallId: 'a', consentRound: 1 });
    const out = read(bytesOf(ask('a'), ask('b'), done));
    expect(turnOf(out)).toBe('waiting_approval');
    expect(decodeCursor(out.cursor)?.asking).toEqual(['b:1']);
  });

  it('asks again under the same id without listing it twice, and treats a missing round as round 0', () => {
    const ask = line('r', { type: 'pending_interaction', toolCallId: 'r', options: [] });
    const out = read(bytesOf(ask, ask));
    expect(decodeCursor(out.cursor)?.asking).toEqual(['r:0']);
  });
});

describe('Kiro tail: what it never lets in', () => {
  it('lets no private reasoning, system prompt, note to the model or counter into a record, a register, a gap or the cursor', () => {
    const out = read(new Uint8Array([...fixtureBytes(V, 'plain-turn'), ...fixtureBytes(V, 'tool-turn')]));
    const shown = JSON.stringify(out);
    for (const secret of [
      'INVENTED private thinking',
      'INVENTED system prompt',
      'INVENTED note to the model',
      'credit',
    ])
      expect(shown).not.toContain(secret);
    expect(out.registers.some(register => register.register === 'usage' || register.register === 'partial')).toBe(
      false,
    );
  });

  it('sets aside a reply that is not a `Say`, even one with words', () => {
    const out = read(
      bytesOf(line('r-say', { type: 'assistant', operationType: 'Reasoning', content: 'INVENTED thought' })),
    );
    expect<unknown>([out.records, out.registers]).toEqual([[], []]);
    expect(out.cursor).not.toContain('INVENTED');
  });
});

describe('Kiro tail: what it cannot read', () => {
  it('counts a line that is not JSON, not an object, of an unknown type or without what a record needs, and goes on', () => {
    const out = read(
      bytesOf(
        'not json',
        '[1,2]',
        line('x-1', { type: 'brand_new_thing' }),
        { id: 'no-payload' },
        line('', { type: 'user', content: 'x' }),
        line('u-1', { type: 'user' }),
        line('c-1', { type: 'tool_call' }),
        line('c-2', { type: 'tool_result' }),
        line('t-1', { type: 'turn_start' }),
        line('p-1', { type: 'pending_interaction' }),
        line('p-2', { type: 'interaction_resolved' }),
        line('s-1', { type: 'session_metadata' }),
        line('ok-1', { type: 'user', content: 'Invented words.' }),
      ),
    );
    expect(decodeCursor(out.cursor)?.skipped).toBe(11);
    expect<unknown>(out.records.map(record => record.recordId)).toEqual(['ok-1']);
  });

  it('keeps counting across reads', () => {
    const first = read(bytesOf('not json'));
    const second = read(bytesOf('still not json'), { from: first.consumed, cursor: first.cursor });
    expect(decodeCursor(second.cursor)?.skipped).toBe(2);
  });

  it('leaves a partial last line for the next read and reads it whole then', () => {
    const bytes = fixtureBytes(V, 'plain-turn');
    const cut = bytes.subarray(0, bytes.length - 20);
    const first = read(cut);
    expect(first.consumed).toBeLessThan(cut.length);
    expect(first.records.some(record => record.text === 'end')).toBe(false);
    const rest = read(bytes.subarray(first.consumed), { from: first.consumed, cursor: first.cursor });
    expect(rest.records.map(record => record.text)).toEqual(['end']);
    expect(rest.gaps).toEqual([]);
  });

  it('says source-rotated when it is handed another file, or bytes that do not start where it stopped', () => {
    const bytes = fixtureBytes(V, 'plain-turn');
    const first = read(firstLines(bytes, 3));
    const other = read(bytes, { file: '/demo/other/messages.jsonl', from: first.consumed, cursor: first.cursor });
    expect<unknown>(other.gaps).toEqual([{ reason: 'source-rotated' }]);
    const jumped = read(bytes, { from: first.consumed + 5, cursor: first.cursor });
    expect<unknown>(jumped.gaps).toEqual([{ reason: 'source-rotated' }]);
  });

  it('starts afresh from a cursor it did not write', () => {
    const out = read(bytesOf(line('u-1', { type: 'user', content: 'Invented words.' })), { cursor: 'garbage' });
    expect(out.gaps).toEqual([]);
    expect(out.records).toHaveLength(1);
  });

  it('gives a turn no time when the line has none it could have written', () => {
    const out = read(
      bytesOf(
        line('t-s', { type: 'turn_start', turnId: T1 }, 'yesterday'),
        line('t-n', { type: 'user', content: 'x' }, null),
      ),
    );
    expect<unknown>(out.registers).toEqual([]);
    expect<unknown>(out.records[0]).not.toHaveProperty('at');
  });

  it('names a tool with no name `tool`, a call with a title only by its title, and an empty result by its title', () => {
    const out = read(
      bytesOf(
        line('c-call', { type: 'tool_call', toolCallId: 'c', args: {} }),
        line('d-call', {
          type: 'tool_call',
          toolCallId: 'd',
          toolName: 'shell',
          title: 'Reading',
          args: { command: '' },
        }),
        line('c-result', { type: 'tool_result', toolCallId: 'c', content: '' }),
        line('d-result', { type: 'tool_result', toolCallId: 'd', content: '', title: 'Read it' }),
      ),
    );
    expect<unknown>(out.records.map(record => [record.text, record.tool?.name])).toEqual([
      ['Tool call', 'tool'],
      ['Reading', 'shell'],
      ['Tool result', 'tool'],
      ['Read it', 'tool'],
    ]);
  });
});

describe('Kiro tail: the other sources and the half', () => {
  it('reads nothing from a pane look or a protocol event: the file already says it all', () => {
    const empty = { records: [], registers: [], proofs: [], gaps: [], cursor: 'keep', consumed: 0 };
    const at = '2026-12-20T09:00:00.000Z' as never;
    expect<unknown>(translator.translate({ input: { source: 'pane', look: 'anything', at }, cursor: 'keep' })).toEqual(
      empty,
    );
    expect<unknown>(translator.translate({ input: { source: 'protocol', events: [] }, cursor: 'keep' })).toEqual(empty);
    expect(translator.translate({ input: { source: 'pane', look: '', at } }).cursor).toBe('');
  });

  it('is a tail half for Kiro that sends over ACP or the pane', () => {
    expect<unknown>([
      kiroTailImplementation.half,
      kiroTailImplementation.plugin,
      kiroTailImplementation.channels,
    ]).toEqual(['tail', 'kiro', ['acp', 'typed']]);
    expect(kiroTailImplementation.translator.harness).toBe('kiro');
  });
});

describe('Kiro tail: a question never stays open for good', () => {
  const ask = (id: string, round = 1) =>
    line(id, { type: 'pending_interaction', toolCallId: id, consentRound: round, options: [] });
  const removes = (out: ReturnType<typeof read>) =>
    out.registers.flatMap(register =>
      register.register === 'approvals' && register.remove !== undefined ? [register.remove] : [],
    );

  it('closes what a turn still asked when the next turn starts', () => {
    const first = read(bytesOf(line('t-1', { type: 'turn_start', turnId: T1 }), ask('a'), ask('b')));
    expect(decodeCursor(first.cursor)?.asking).toEqual(['a:1', 'b:1']);
    const next = bytesOf(line('t-2', { type: 'turn_start', turnId: T2 }));
    const out = read(next, { from: first.consumed, cursor: first.cursor });
    expect(removes(out)).toEqual(['a:1', 'b:1']);
    expect(turnOf(out)).toBe('working');
    expect(decodeCursor(out.cursor)).toMatchObject({ turn: T2, asking: [] });
  });

  it('closes what the old file still asked when it is handed another file', () => {
    const first = read(bytesOf(ask('a')));
    const out = read(bytesOf(line('u-1', { type: 'user', content: 'Invented words.' })), {
      file: '/demo/other/messages.jsonl',
      from: first.consumed,
      cursor: first.cursor,
    });
    expect<unknown>(out.gaps).toEqual([{ reason: 'source-rotated' }]);
    expect(removes(out)).toEqual(['a:1']);
    expect(decodeCursor(out.cursor)?.asking).toEqual([]);
  });

  it('closes what bytes that do not start where it stopped had left open', () => {
    const first = read(bytesOf(ask('a')));
    const out = read(bytesOf(line('u-1', { type: 'user', content: 'Invented words.' })), {
      from: first.consumed + 9,
      cursor: first.cursor,
    });
    expect(removes(out)).toEqual(['a:1']);
  });

  it('closes the oldest question when a seventeenth pushes it out of the cursor', () => {
    const lines = Array.from({ length: 17 }, (_, index) => ask(`q${index}`));
    const out = read(bytesOf(...lines));
    expect(removes(out)).toEqual(['q0:1']);
    expect(decodeCursor(out.cursor)?.asking).toHaveLength(16);
    expect(decodeCursor(out.cursor)?.asking[0]).toBe('q1:1');
  });
});
