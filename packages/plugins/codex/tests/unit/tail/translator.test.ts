import { fileFingerprint } from '../../../tail/lib/cursor.ts';
import { describe, expect, it } from 'bun:test';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { codexTailImplementation } from '../../../tail/index.ts';
import { AT, bytesOf, event, fixtureBytes, item, line, read, translator, turnOf } from './support.ts';

const positional = (offset: number): string => `codex:${fileFingerprint('/demo/rollout-a.jsonl')}:${offset}`;

const VERSIONS = ['0.145.0', '0.170.0'] as const;
const turnA = (version: string): string => `0000demo-${version.replaceAll('.', '')}-turn-a`;
const turnB = (version: string): string => `0000demo-${version.replaceAll('.', '')}-turn-b`;
const kinds = (out: TranslatorOutput): string[] => out.records.map(record => record.kind);

/** The byte offset at which the first line holding `needle` begins. */
function offsetOf(bytes: Uint8Array, needle: string): number {
  const lines = new TextDecoder().decode(bytes).split('\n');
  const before = lines.slice(
    0,
    lines.findIndex(one => one.includes(needle)),
  );
  return new TextEncoder().encode(before.map(one => `${one}\n`).join('')).length;
}

describe('Codex rollout: what a turn becomes', () => {
  for (const version of VERSIONS) {
    it(`a plain turn (Codex ${version}) is the boundaries, the person's words, one proof by turn id and the reply`, () => {
      const bytes = fixtureBytes(version, 'plain-turn');
      const out = read(bytes);
      const turn = turnA(version);
      const userId = positional(offsetOf(bytes, '"user_message"'));
      expect<unknown>(out.records.map(record => [record.kind, record.text, record.recordId])).toEqual([
        ['turn', 'start', `${turn}:start`],
        ['user', 'Say hello to the demo.', userId],
        ['assistant-text', 'Hello from the demo.', 'msg_demo_1'],
        ['turn', 'end', `${turn}:end`],
      ]);
      expect<unknown>(out.records.map(record => record.turnId)).toEqual([turn, turn, turn, turn]);
      expect<unknown>(out.proofs).toEqual([{ key: turn, recordId: userId, via: 'transcript' }]);
      expect<unknown>(out.registers).toEqual([
        { register: 'turn', value: { state: 'idle', turnId: turn, since: '2026-12-01T10:00:02.200Z' } },
        { register: 'usage', value: { inputTokens: 120, outputTokens: 14, at: '2026-12-01T10:00:02.100Z' } },
      ]);
      expect<unknown>(out.gaps).toEqual([]);
      expect<unknown>(out.consumed).toBe(bytes.length);
    });

    it(`a tool turn (Codex ${version}) pairs each call with its result by id, in both tool shapes`, () => {
      const out = read(fixtureBytes(version, 'tool-turn'));
      expect<unknown>(kinds(out)).toEqual([
        'turn',
        'user',
        'assistant-text',
        'tool-call',
        'tool-result',
        'tool-call',
        'tool-result',
        'assistant-text',
        'turn',
      ]);
      expect<unknown>(out.records[3]).toMatchObject({
        recordId: 'fc_demo_a',
        text: '{"command":["ls","demo"]}',
        tool: { name: 'shell', id: 'call_demo_a' },
      });
      expect<unknown>(out.records[4]).toMatchObject({
        recordId: 'call_demo_a:result',
        text: 'alpha.txt\nbeta.txt',
        tool: { name: '', id: 'call_demo_a' },
      });
      expect<unknown>(out.records[5]).toMatchObject({
        recordId: 'ctc_demo_b',
        tool: { name: 'apply_patch', id: 'call_demo_b' },
      });
      expect<unknown>(out.records[5]?.text).toStartWith('*** Begin Patch');
      expect<unknown>(out.records[6]?.text).toBe('Added demo.txt');
      expect<unknown>(new Set(out.records.map(record => record.recordId)).size).toBe(9);
      expect<unknown>(out.proofs).toHaveLength(1);
      expect<unknown>(out.registers.at(-1)).toEqual({
        register: 'usage',
        value: { inputTokens: 260, outputTokens: 40, at: '2026-12-01T10:00:05.100Z' },
      });
      const midway = new TextDecoder().decode(fixtureBytes(version, 'tool-turn')).split('\n').slice(0, 11).join('\n');
      expect<unknown>(turnOf(read(bytesOf(...midway.split('\n'))))).toBe('working');
    });

    it(`an approval turn (Codex ${version}) shows no approval in the rollout: the pane tells that, the rollout the rest`, () => {
      const out = read(fixtureBytes(version, 'approval-turn'));
      expect<unknown>(kinds(out)).toEqual(['turn', 'user', 'tool-call', 'tool-result', 'assistant-text', 'turn']);
      expect<unknown>(out.registers.map(op => op.register)).toEqual(['turn']);
      expect<unknown>(turnOf(out)).toBe('idle');
    });

    it(`an aborted turn (Codex ${version}) is idle, closed by an aborted record, and was still proven`, () => {
      const out = read(fixtureBytes(version, 'aborted-turn'));
      expect<unknown>(turnOf(out)).toBe('idle');
      expect<unknown>(out.records.at(-1)).toMatchObject({
        recordId: `${turnA(version)}:aborted`,
        kind: 'turn',
        text: 'aborted',
      });
      expect<unknown>(out.proofs).toHaveLength(1);
      expect<unknown>(kinds(out)).toEqual(['turn', 'user', 'tool-call', 'turn']);
    });

    it(`a compaction (Codex ${version}) is a record that leaves the turn at work, and the event copy adds nothing`, () => {
      const bytes = fixtureBytes(version, 'compaction');
      const out = read(bytes);
      expect<unknown>(kinds(out)).toEqual([
        'turn',
        'user',
        'tool-call',
        'tool-result',
        'turn',
        'assistant-text',
        'turn',
      ]);
      expect<unknown>(out.records[4]).toMatchObject({
        recordId: 'compacted:win-demo-2',
        text: 'compaction',
        turnId: turnA(version),
      });
      const through = new TextDecoder().decode(bytes).split('\n').slice(0, 11).join('\n');
      const midway = read(bytesOf(...through.split('\n')));
      expect<unknown>(midway.records.at(-1)?.text).toBe('compaction');
      expect<unknown>(turnOf(midway)).toBe('working');
      expect<unknown>(turnOf(out)).toBe('idle');
    });

    it(`two turns (Codex ${version}) give two proofs, each keyed by its own turn id`, () => {
      const out = read(fixtureBytes(version, 'two-turns'));
      expect<unknown>(out.proofs.map(proof => proof.key)).toEqual([turnA(version), turnB(version)]);
      expect<unknown>(out.proofs.map(proof => proof.recordId)).toEqual(
        out.records.filter(record => record.kind === 'user').map(record => record.recordId),
      );
      expect<unknown>(out.registers[0]).toMatchObject({ value: { state: 'idle', turnId: turnB(version) } });
    });

    it(`a failed turn (Codex ${version}) ends the turn and says why, as an error record`, () => {
      const out = read(fixtureBytes(version, 'failed-turn'));
      expect<unknown>(kinds(out)).toEqual(['turn', 'user', 'turn', 'error']);
      expect<unknown>(out.records.at(-1)?.text).toBe('Demo provider refused the turn.');
      expect<unknown>(turnOf(out)).toBe('idle');
    });
  }
});

describe('Codex rollout: position and torn input', () => {
  it('leaves a partial last line unconsumed, and reading on from the cursor completes it', () => {
    const whole = fixtureBytes('0.170.0', 'torn-last-line');
    const first = read(whole);
    const endOfWhole = new TextDecoder().decode(whole).lastIndexOf('\n') + 1;
    expect<unknown>(first.consumed).toBe(endOfWhole);
    expect<unknown>(kinds(first)).toEqual(['turn', 'user']);
    expect<unknown>(first.proofs).toHaveLength(1);
    // The writer has not finished the line: the same bytes again consume nothing.
    const rest = whole.subarray(endOfWhole);
    expect<unknown>(read(rest, { from: endOfWhole, cursor: first.cursor }).consumed).toBe(0);
    const finished = bytesOf(
      item('message', { id: 'msg_late', role: 'assistant', content: [{ type: 'output_text', text: 'Done writing.' }] }),
    );
    const next = read(finished, { from: endOfWhole, cursor: first.cursor });
    expect<unknown>(next.consumed).toBe(finished.length);
    expect<unknown>(next.records.map(record => [record.recordId, record.text, record.turnId])).toEqual([
      ['msg_late', 'Done writing.', turnA('0.170.0')],
    ]);
    expect<unknown>(next.gaps).toEqual([]);
  });

  it('is deterministic: the same bytes and cursor give the same output', () => {
    const bytes = fixtureBytes('0.170.0', 'tool-turn');
    expect<unknown>(read(bytes)).toEqual(read(bytes));
  });

  it('reading in two halves gives the same records and proofs as reading once, whatever the cut', () => {
    for (const name of ['plain-turn', 'tool-turn', 'two-turns']) {
      const bytes = fixtureBytes('0.170.0', name);
      const text = new TextDecoder().decode(bytes);
      const once = read(bytes);
      let cut = text.indexOf('\n') + 1;
      while (cut < bytes.length) {
        const a = read(bytes.subarray(0, cut));
        const b = read(bytes.subarray(cut), { from: cut, cursor: a.cursor });
        expect<unknown>([...a.records, ...b.records]).toEqual(once.records);
        expect<unknown>([...a.proofs, ...b.proofs]).toEqual(once.proofs);
        expect<unknown>(b.gaps).toEqual([]);
        cut = text.indexOf('\n', cut) + 1;
      }
    }
  });

  it('keeps the turn it is inside across calls: the proof of a prompt read later is still keyed by turn id', () => {
    const bytes = fixtureBytes('0.170.0', 'plain-turn');
    const userAt = offsetOf(bytes, '"user_message"');
    const a = read(bytes.subarray(0, userAt));
    expect<unknown>(a.proofs).toEqual([]);
    expect<unknown>(a.cursor).toContain(`"t":"${turnA('0.170.0')}","p":false`);
    const b = read(bytes.subarray(userAt), { from: userAt, cursor: a.cursor });
    expect<unknown>(b.proofs.map(proof => proof.key)).toEqual([turnA('0.170.0')]);
  });

  it('gives one proof per turn: a second message in the same turn is a record only', () => {
    const out = read(
      bytesOf(
        event('task_started', { turn_id: 'turn-x' }),
        event('user_message', { message: 'first' }),
        event('user_message', { message: 'steer' }),
      ),
    );
    expect<unknown>(out.records.map(record => record.text)).toEqual(['start', 'first', 'steer']);
    expect<unknown>(out.proofs).toHaveLength(1);
    expect<unknown>(out.cursor).toContain('"p":true');
    const later = read(bytesOf(event('user_message', { message: 'again' })), {
      from: out.consumed,
      cursor: out.cursor,
    });
    expect<unknown>(later.proofs).toEqual([]);
  });

  it('gives no proof for a message when it is in no turn it knows, and says nothing else of it', () => {
    const out = read(bytesOf(event('user_message', { message: 'orphan' })));
    expect<unknown>(out.records.map(record => [record.kind, record.text, record.turnId])).toEqual([
      ['user', 'orphan', undefined],
    ]);
    expect<unknown>(out.proofs).toEqual([]);
  });

  it('learns the turn from its turn_context when it joined mid-turn, and ignores one it already holds', () => {
    const out = read(
      bytesOf(
        line('turn_context', { turn_id: 'turn-mid' }),
        line('turn_context', { turn_id: 'turn-mid' }),
        line('turn_context', { turn_id: 'not a token!' }),
        line('turn_context', {}),
        event('user_message', { message: 'hello' }),
      ),
    );
    expect<unknown>(out.proofs.map(proof => proof.key)).toEqual(['turn-mid']);
  });

  it('skips a line it cannot read, counts it in the cursor, and carries on', () => {
    const out = read(bytesOf('not json at all', '"a string"', '[1]', event('user_message', { message: 'still here' })));
    expect<unknown>(out.records.map(record => record.text)).toEqual(['still here']);
    expect<unknown>(out.cursor).toContain('"k":3');
    const again = read(bytesOf('{broken'), { from: out.consumed, cursor: out.cursor });
    expect<unknown>(again.cursor).toContain('"k":4');
  });

  it('says so when the rollout changed under it, starts its count and its turn again', () => {
    const open = bytesOf(event('task_started', { turn_id: 'turn-x' }), '{bad');
    const first = read(open, { file: '/demo/rollout-a.jsonl' });
    expect<unknown>(first.cursor).toContain('"k":1');
    const prompt = bytesOf(event('user_message', { message: 'hi' }));
    const other = read(prompt, { file: '/demo/rollout-b.jsonl', from: first.consumed, cursor: first.cursor });
    expect<unknown>(other.gaps).toEqual([{ reason: 'source-rotated' }]);
    expect<unknown>(other.cursor).toContain('"k":0');
    // The new rollout's turn is not the old one's: no proof is made under an id it never named.
    expect<unknown>(other.proofs).toEqual([]);
    const written = read(prompt, { file: '/demo/rollout-a.jsonl', from: 0, cursor: first.cursor });
    expect<unknown>(written.gaps).toEqual([{ reason: 'source-rotated' }]);
    const jumped = read(prompt, { file: '/demo/rollout-a.jsonl', from: 999, cursor: first.cursor });
    expect<unknown>(jumped.gaps).toEqual([{ reason: 'source-rotated' }]);
  });

  it('starts afresh, without a gap, from no cursor or one it did not write', () => {
    for (const cursor of [
      undefined,
      'junk',
      '{"v":2}',
      '{"v":1,"f":"zz","o":1,"k":0,"t":null,"p":false}',
      '{"v":1,"f":"00000000","o":1,"k":0,"t":"has spaces","p":false}',
      '{"v":1,"f":"00000000","o":1,"k":0}',
    ]) {
      const out = read(fixtureBytes('0.170.0', 'plain-turn'), { from: 40, cursor });
      expect<unknown>(out.gaps).toEqual([]);
    }
  });

  it('keeps the cursor a position: a fingerprint, counts and a bounded turn id, no word of the conversation', () => {
    const out = read(fixtureBytes('0.170.0', 'tool-turn'), {
      file: '/home/someone/.codex/sessions/2026/12/01/secret-name.jsonl',
    });
    expect<unknown>(out.cursor).toMatch(/^\{"v":1,"f":"[0-9a-f]{16}","o":\d+,"k":0,"t":null,"p":false\}$/u);
    const open = read(bytesOf(event('task_started', { turn_id: 'turn-x' })));
    expect<unknown>(open.cursor).toMatch(/^\{"v":1,"f":"[0-9a-f]{16}","o":\d+,"k":0,"t":"turn-x","p":false\}$/u);
  });

  it('numbers a line with no id of its own by where it begins in the file', () => {
    const user = event('user_message', { message: 'a' });
    const reply = item('message', { role: 'assistant', content: [{ type: 'output_text', text: 'b' }] });
    const first = JSON.stringify(user);
    const out = read(bytesOf(user, reply), { from: 100 });
    expect<unknown>(out.records.map(record => record.recordId)).toEqual([
      positional(100),
      positional(100 + first.length + 1),
    ]);
  });
});

describe('Codex rollout: registers', () => {
  it('sets no turn when nothing in the bytes says where the turn stands', () => {
    expect<unknown>(read(bytesOf(line('session_meta', { id: 's' }))).registers).toEqual([]);
    expect<unknown>(read(new Uint8Array()).registers).toEqual([]);
  });

  it('dates a turn by the nearest earlier time when its own line has none, and by none when there is none', () => {
    const untimed = item('reasoning', {}, null);
    expect<unknown>(
      read(bytesOf(event('user_message', { message: 'hi' }), item('reasoning'), untimed)).registers,
    ).toEqual([{ register: 'turn', value: { state: 'working', since: AT } }]);
    expect<unknown>(read(bytesOf(untimed)).registers).toEqual([]);
    expect<unknown>(read(bytesOf(item('reasoning', {}, 'yesterday'))).registers).toEqual([]);
  });

  it('works from a boundary with no turn id, and ends a turn by the id it was inside', () => {
    const out = read(bytesOf(event('task_started'), event('task_complete')));
    expect<unknown>(out.records.map(record => [record.recordId, record.turnId])).toEqual([
      [positional(0), undefined],
      [positional(JSON.stringify(event('task_started')).length + 1), undefined],
    ]);
    const named = read(bytesOf(event('task_started', { turn_id: 'turn-y' }), event('task_complete')));
    expect<unknown>(named.records.at(-1)).toMatchObject({ recordId: 'turn-y:end', turnId: 'turn-y' });
    expect<unknown>(named.cursor).toContain('"t":null');
  });

  it('reports usage from the newest count, and nothing when the counts or the time are missing', () => {
    const counts = (input?: unknown, output?: unknown): Record<string, unknown> =>
      event('token_count', { info: { last_token_usage: { input_tokens: input, output_tokens: output } } });
    expect<unknown>(read(bytesOf(counts(3, 4), counts(7, undefined))).registers).toEqual([
      { register: 'usage', value: { inputTokens: 7, at: AT } },
    ]);
    expect<unknown>(read(bytesOf(counts(undefined, 9))).registers).toEqual([
      { register: 'usage', value: { outputTokens: 9, at: AT } },
    ]);
    for (const none of [
      counts(0, 0),
      counts(-1, 'x'),
      counts(),
      event('token_count', { info: null }),
      event('token_count', {}),
      event('token_count', { info: { last_token_usage: { input_tokens: 5 } } }, null),
    ])
      expect<unknown>(read(bytesOf(none)).registers).toEqual([]);
  });

  it('reads older Codex thinking events as work', () => {
    expect<unknown>(turnOf(read(bytesOf(event('agent_reasoning', { text: 'hm' }))))).toBe('working');
  });
});

describe('Codex rollout: what a line is', () => {
  const one = (record: Record<string, unknown>): TranslatorOutput => read(bytesOf(record));
  const nothing = (out: TranslatorOutput): unknown => [out.records, out.registers, out.proofs];

  it('ignores lines that are not conversation', () => {
    for (const ignored of [
      line('session_meta', { id: 's' }),
      line('world_state', { full: true }),
      line('turn_context', { cwd: '/demo' }),
      line('unknown_top_level', { type: 'message' }),
      { timestamp: AT, type: 'event_msg' },
      { timestamp: AT },
      event('thread_settings_applied'),
      event('patch_apply_end'),
      event('context_compacted'),
      event('agent_message', { message: 'copy of a reply' }),
      event('user_message', {}),
      event('user_message', { message: '' }),
      event('something_new'),
      line('event_msg', {}),
      item('additional_tools'),
      item('something_new'),
      line('response_item', {}),
    ])
      expect<unknown>(nothing(one(ignored))).toEqual([[], [], []]);
  });

  it("gives the model's words from its output blocks, and leaves out what has none", () => {
    const reply = (content: unknown): Record<string, unknown> => item('message', { role: 'assistant', content });
    expect<unknown>(
      one(
        reply([
          { type: 'output_text', text: 'a' },
          { type: 'text', text: 'b' },
          { type: 'output_text', text: '' },
          'junk',
          { type: 'refusal', text: 'c' },
        ]),
      ).records[0],
    ).toMatchObject({ kind: 'assistant-text', text: 'a\nb', recordId: positional(0) });
    for (const empty of [[], 'plain string', [{ type: 'output_text', text: '' }], [{ type: 'input_image' }]])
      expect<unknown>(nothing(one(reply(empty)))).toEqual([[], [], []]);
  });

  it('treats the person’s copy and Codex’s own notes as no record, and developer notes as no change', () => {
    const user = one(item('message', { role: 'user', content: [{ type: 'input_text', text: 'copy' }] }));
    expect<unknown>([user.records, user.proofs, turnOf(user)]).toEqual([[], [], 'working']);
    for (const role of ['developer', 'system', undefined]) {
      expect<unknown>(nothing(one(item('message', { role, content: [{ type: 'input_text', text: 'note' }] })))).toEqual(
        [[], [], []],
      );
    }
    expect<unknown>(nothing(one(item('message', { role: 'user', content: [{ type: 'input_image' }] })))).toEqual([
      [],
      [],
      [],
    ]);
  });

  it('names a tool call by its own name, else by the kind of call, and writes its arguments as text', () => {
    expect<unknown>(
      one(item('local_shell_call', { call_id: 'c1', action: { command: ['ls'] } })).records[0],
    ).toMatchObject({
      kind: 'tool-call',
      tool: { name: 'local_shell', id: 'c1' },
      text: '{"command":["ls"]}',
      recordId: 'c1',
    });
    expect<unknown>(
      one(item('mcp_call', { id: 'i1', call_id: 'c2', name: 'demo.search', arguments: { q: 'x' } })).records[0],
    ).toMatchObject({
      tool: { name: 'demo.search', id: 'c2' },
      text: '{"q":"x"}',
      recordId: 'i1',
    });
    expect<unknown>(one(item('web_search_call', { id: 'only-id' })).records[0]).toMatchObject({
      tool: { name: 'web_search', id: 'only-id' },
      text: '{}',
    });
    expect<unknown>(
      one(item('function_call', { call_id: 'c3', name: 'shell', input: 'raw words' })).records[0]?.text,
    ).toBe('raw words');
  });

  it('leaves out a call with no id or no name, and a result with no call id or no words', () => {
    for (const unnamed of [
      item('function_call', { call_id: 'c1' }),
      item('function_call', { name: 'shell' }),
      item('toString', { call_id: 'c1', name: 'x' }),
      item('function_call_output', {}),
    ])
      expect<unknown>(nothing(one(unnamed))).toEqual([[], [], []]);
    const noWords = one(item('function_call_output', { call_id: 'c1', output: [{ type: 'input_image' }] }));
    expect<unknown>(noWords.records).toEqual([
      { recordId: 'c1:result', kind: 'tool-result', tool: { name: '', id: 'c1' }, images: ['image/unknown'], at: AT },
    ]);
    expect<unknown>(
      one(item('mcp_call_output', { id: 'r1', call_id: 'c1', result: 'found it' })).records[0],
    ).toMatchObject({
      recordId: 'r1',
      text: 'found it',
    });
    expect<unknown>(
      one(item('tool_search_output', { id: 'c9', content: [{ type: 'text', text: 'hit' }] })).records[0],
    ).toMatchObject({
      tool: { id: 'c9' },
      text: 'hit',
    });
  });

  it('takes no record of its own from a reasoning item: it is work', () => {
    const out = one(item('reasoning', { id: 'rs_1', summary: [] }));
    expect<unknown>([out.records, turnOf(out)]).toEqual([[], 'working']);
  });
});

describe('Codex rollout: other inputs', () => {
  it('has no protocol events to read: nothing is consumed, so nothing is lost', () => {
    const out = translator.translate({ input: { source: 'protocol', events: [] }, cursor: 'held' });
    expect<unknown>(out).toEqual({ records: [], registers: [], proofs: [], gaps: [], cursor: 'held', consumed: 0 });
    expect<unknown>(translator.translate({ input: { source: 'protocol', events: [] } }).cursor).toBe('');
  });

  it('is the codex harness, exported as the plugin’s tail half', () => {
    expect<unknown>(translator.harness).toBe('codex');
    expect<unknown>([codexTailImplementation.half, codexTailImplementation.plugin]).toEqual(['tail', 'codex']);
    expect<unknown>(codexTailImplementation.translator?.harness).toBe('codex');
  });
});
