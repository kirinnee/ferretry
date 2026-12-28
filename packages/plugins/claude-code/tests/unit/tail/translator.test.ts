import { describe, expect, it } from 'bun:test';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { claudeTailImplementation } from '../../../tail/index.ts';
import { bytesOf, fixtureBytes, line, pane, read, translator, turnOf } from './support.ts';
import { resolveChannel } from '../../../../runtimes/contract/channel.ts';
import { CLAUDE_CODE_FACTS } from '../../../daemon/lib/harness/facts.ts';

const kinds = (out: TranslatorOutput): string[] => out.records.map(record => record.kind);

describe('Claude transcript: what a turn becomes', () => {
  it('a plain turn is the person’s words, one proof for them, and a reply that ends the turn', () => {
    for (const version of ['2.1.317', '2.1.327']) {
      const out = read(fixtureBytes(version, 'plain-turn'));
      expect<unknown>(out.records.map(record => [record.kind, record.text])).toEqual([
        ['user', 'Say hello to the demo.'],
        ['assistant-text', 'Hello from the demo.'],
      ]);
      expect<unknown>(out.proofs).toEqual([
        { key: out.records[0]?.recordId, recordId: out.records[0]?.recordId, via: 'transcript' },
      ]);
      expect<unknown>(out.records[0]?.recordId).toMatch(/^u-/u);
      expect<unknown>(out.registers).toEqual([
        { register: 'turn', value: { state: 'idle', since: '2026-12-01T10:00:02.000Z' } },
        {
          register: 'usage',
          value: { inputTokens: 5, outputTokens: 22, at: '2026-12-01T10:00:02.000Z' },
        },
      ]);
      expect<unknown>(out.gaps).toEqual([]);
    }
  });

  it('a tool turn pairs the call with its result by id, leaves thinking out, and works until the reply', () => {
    const out = read(fixtureBytes('2.1.327', 'tool-turn'));
    expect<unknown>(kinds(out)).toEqual(['user', 'tool-call', 'tool-result', 'assistant-text']);
    expect<unknown>(out.records[1]).toMatchObject({
      tool: { name: 'Bash', id: 'toolu-demo-a' },
      text: '{"command":"ls demo"}',
    });
    expect<unknown>(out.records[2]).toMatchObject({ tool: { id: 'toolu-demo-a' }, text: 'alpha.txt\nbeta.txt' });
    expect<unknown>(out.proofs).toHaveLength(1);
    const midway = read(
      bytesOf(
        ...new TextDecoder().decode(fixtureBytes('2.1.327', 'tool-turn')).split('\n').slice(0, 4).filter(Boolean),
      ),
    );
    expect<unknown>(turnOf(midway)).toBe('working');
  });

  it('a multi-tool turn keeps every call and result, with ids that never repeat', () => {
    const out = read(fixtureBytes('2.1.327', 'multi-tool-turn'));
    expect<unknown>(kinds(out)).toEqual([
      'user',
      'assistant-text',
      'tool-call',
      'tool-call',
      'tool-result',
      'tool-result',
      'assistant-text',
    ]);
    expect<unknown>(out.records.map(record => record.tool?.id)).toEqual([
      undefined,
      undefined,
      'toolu-demo-b',
      'toolu-demo-c',
      'toolu-demo-b',
      'toolu-demo-c',
      undefined,
    ]);
    expect<unknown>(out.records[4]?.text).toBe('first file body');
    expect<unknown>(new Set(out.records.map(record => record.recordId)).size).toBe(7);
    expect<unknown>(turnOf(out)).toBe('idle');
  });

  it('an interrupted turn is idle and its message is the person’s, so it is proven too', () => {
    const out = read(fixtureBytes('2.1.327', 'interrupted-turn'));
    expect<unknown>(turnOf(out)).toBe('idle');
    expect<unknown>(out.proofs).toHaveLength(2);
  });

  it('an automatic compaction leaves the turn at work; a manual one ends it; the summary is a note by the harness, not a message', () => {
    const auto = read(fixtureBytes('2.1.327', 'compaction-auto'));
    expect<unknown>(kinds(auto)).toEqual(['user', 'tool-call', 'turn', 'note', 'tool-result']);
    expect<unknown>(auto.records[2]).toMatchObject({ recordId: 'sys-cmp-1', text: 'compaction' });
    expect<unknown>(auto.proofs).toHaveLength(1);
    expect<unknown>(turnOf(auto)).toBe('working');
    const manual = read(fixtureBytes('2.1.327', 'compaction-manual'));
    expect<unknown>(kinds(manual)).toEqual(['user', 'assistant-text', 'turn', 'note']);
    expect<unknown>(turnOf(manual)).toBe('idle');
  });

  it('subagent lines in the main file are left out, and its last reply does not end the turn', () => {
    const out = read(fixtureBytes('2.1.327', 'sidechain-turn'));
    expect<unknown>(out.records.map(record => record.text)).toEqual([
      'Ask a helper about the demo.',
      '{"description":"helper","prompt":"look around"}',
      'helper says all is well',
      'The helper found nothing odd.',
    ]);
  });

  it('a prompt typed while Claude works is a message and a proof when its queue drains it', () => {
    const out = read(fixtureBytes('2.1.327', 'queued-prompt-turn'));
    expect<unknown>(out.records.filter(record => record.kind === 'user').map(record => record.text)).toEqual([
      'Start a longer demo job.',
      'Also mention the demo version.',
    ]);
    expect<unknown>(out.proofs.map(proof => proof.key)).toEqual([out.records[0]?.recordId, 'att-q-1']);
    expect<unknown>(turnOf(out)).toBe('idle');
  });
});

describe('Claude transcript: position and torn input', () => {
  it('leaves a partial last line unconsumed, and reading on from the cursor completes it', () => {
    const whole = fixtureBytes('2.1.327', 'torn-last-line');
    const first = read(whole);
    const endOfWhole = new TextDecoder().decode(whole).lastIndexOf('\n') + 1;
    expect<unknown>(first.consumed).toBe(endOfWhole);
    expect<unknown>(first.records).toHaveLength(2);
    expect<unknown>(first.cursor).toBe(JSON.stringify({ v: 1, f: first.cursor.slice(12, 20), o: endOfWhole, k: 0 }));
    // The writer finishes the line; the next read starts where the last one stopped.
    const rest = new TextEncoder().encode(`${new TextDecoder().decode(whole.subarray(endOfWhole))}`);
    expect<unknown>(read(rest, { from: endOfWhole, cursor: first.cursor }).consumed).toBe(0);
    const finished = bytesOf(line('user', { uuid: 'u-late', message: { content: 'Done writing.' } }));
    const next = read(finished, { from: endOfWhole, cursor: first.cursor });
    expect<unknown>(next.consumed).toBe(finished.length);
    expect<unknown>(next.records.map(record => record.text)).toEqual(['Done writing.']);
    expect<unknown>(next.gaps).toEqual([]);
  });

  it('is deterministic: the same bytes and cursor give the same output', () => {
    const bytes = fixtureBytes('2.1.327', 'multi-tool-turn');
    expect<unknown>(read(bytes)).toEqual(read(bytes));
  });

  it('reading in two halves gives the same records as reading once', () => {
    const bytes = fixtureBytes('2.1.327', 'tool-turn');
    const split = new TextDecoder().decode(bytes).split('\n').slice(0, 2).join('\n').length + 1;
    const a = read(bytes.subarray(0, split));
    const b = read(bytes.subarray(split), { from: split, cursor: a.cursor });
    expect<unknown>([...a.records, ...b.records]).toEqual(read(bytes).records);
    expect<unknown>(b.gaps).toEqual([]);
  });

  it('skips a line it cannot read, counts it in the cursor, and carries on', () => {
    const out = read(
      bytesOf('not json at all', '"a string"', '[1]', line('user', { message: { content: 'still here' } })),
    );
    expect<unknown>(out.records.map(record => record.text)).toEqual(['still here']);
    expect<unknown>(out.cursor).toContain('"k":3');
    const again = read(bytesOf('{broken'), { from: out.consumed, cursor: out.cursor });
    expect<unknown>(again.cursor).toContain('"k":4');
  });

  it('says so when the file changed under it, and starts its count again', () => {
    const first = read(bytesOf('{bad'), { file: '/demo/a.jsonl' });
    const other = read(fixtureBytes('2.1.327', 'plain-turn'), {
      file: '/demo/b.jsonl',
      from: first.consumed,
      cursor: first.cursor,
    });
    expect<unknown>(other.gaps).toEqual([{ reason: 'source-rotated' }]);
    expect<unknown>(other.cursor).toContain('"k":0');
    const written = read(fixtureBytes('2.1.327', 'plain-turn'), {
      file: '/demo/a.jsonl',
      from: 0,
      cursor: first.cursor,
    });
    expect<unknown>(written.gaps).toEqual([{ reason: 'source-rotated' }]);
    const jumped = read(fixtureBytes('2.1.327', 'plain-turn'), {
      file: '/demo/a.jsonl',
      from: 999,
      cursor: first.cursor,
    });
    expect<unknown>(jumped.gaps).toEqual([{ reason: 'source-rotated' }]);
  });

  it('starts afresh, without a gap, from no cursor or one it did not write', () => {
    for (const cursor of [undefined, 'junk', '{"v":2}', '{"v":1,"f":"zz","o":1,"k":0}']) {
      const out = read(fixtureBytes('2.1.327', 'plain-turn'), { from: 40, cursor });
      expect<unknown>(out.gaps).toEqual([]);
    }
  });

  it('keeps the cursor a position: no word of the conversation is in it', () => {
    const out = read(fixtureBytes('2.1.327', 'tool-turn'), {
      file: '/home/someone/.claude/projects/demo/secret-name.jsonl',
    });
    expect<unknown>(out.cursor).toMatch(/^\{"v":1,"f":"[0-9a-f]{8}","o":\d+,"k":0\}$/u);
  });

  it('numbers a line with no uuid by where it begins in the file', () => {
    const first = '{"type":"user","timestamp":"2026-12-02T09:00:00.000Z","message":{"content":"a"}}';
    const out = read(bytesOf(first, first), { from: 100 });
    expect<unknown>(out.records.map(record => record.recordId)).toEqual([
      'claude:100',
      `claude:${100 + first.length + 1}`,
    ]);
  });
});

describe('Claude transcript: registers', () => {
  const at = '2026-12-02T09:00:00.000Z';
  const reply = (extra: Record<string, unknown>, message: Record<string, unknown> = {}): Record<string, unknown> =>
    line('assistant', { message: { content: [{ type: 'text', text: 'ok' }], ...message }, ...extra });

  it('sets no turn when nothing in the bytes says where the turn stands', () => {
    expect<unknown>(read(bytesOf(line('attachment', {}))).registers).toEqual([]);
    expect<unknown>(read(new Uint8Array()).registers).toEqual([]);
  });

  it('dates a turn by the nearest earlier time when its own line has none, and by none when there is none', () => {
    const untimed = reply({ timestamp: undefined });
    expect<unknown>(read(bytesOf(line('user', { message: { content: 'hi' } }), untimed)).registers).toEqual([
      { register: 'turn', value: { state: 'working', since: at } },
    ]);
    expect<unknown>(read(bytesOf(untimed)).registers).toEqual([]);
    expect<unknown>(read(bytesOf(reply({ timestamp: 'yesterday' }))).registers).toEqual([]);
  });

  it('reports usage from the newest assistant line, and nothing when the counts or the time are missing', () => {
    const usage = (input_tokens: unknown, output_tokens: unknown): Record<string, unknown> => ({
      usage: { input_tokens, output_tokens },
    });
    expect<unknown>(read(bytesOf(reply({}, usage(3, 4)), reply({}, usage(7, undefined)))).registers.at(-1)).toEqual({
      register: 'usage',
      value: { inputTokens: 7, at },
    });
    expect<unknown>(read(bytesOf(reply({}, usage(undefined, 9)))).registers.at(-1)).toEqual({
      register: 'usage',
      value: { outputTokens: 9, at },
    });
    expect<unknown>(read(bytesOf(reply({}, usage(-1, 'x')))).registers.map(op => op.register)).toEqual(['turn']);
    expect<unknown>(read(bytesOf(reply({}, {}))).registers.map(op => op.register)).toEqual(['turn']);
    expect<unknown>(read(bytesOf(reply({ timestamp: undefined }, usage(1, 1)))).registers).toEqual([]);
  });

  it('treats an end_turn as idle and any other stop as work', () => {
    expect<unknown>(turnOf(read(bytesOf(reply({}, { stop_reason: 'end_turn' }))))).toBe('idle');
    expect<unknown>(turnOf(read(bytesOf(reply({}, { stop_reason: 'max_tokens' }))))).toBe('working');
  });
});

describe('Claude transcript: what a line is', () => {
  const one = (record: Record<string, unknown>): TranslatorOutput => read(bytesOf(record));

  it('ignores lines that are not conversation', () => {
    for (const type of ['summary', 'file-history-snapshot', 'ai-title', 'queue-operation'])
      expect<unknown>(one(line(type)).records).toEqual([]);
    expect<unknown>(one(line('system', { subtype: 'turn_duration' })).records).toEqual([]);
    expect<unknown>(one(line('attachment', { attachment: 'x' })).records).toEqual([]);
  });

  it('leaves out an assistant block it does not know, an empty text and a tool call with no id', () => {
    const out = one(
      line('assistant', {
        message: {
          content: [
            { type: 'thinking', thinking: 'x' },
            { type: 'text', text: '' },
            { type: 'tool_use', name: 'Bash' },
            { type: 'tool_use', id: 'i', name: 'Bash' },
            'junk',
          ],
        },
      }),
    );
    expect<unknown>(out.records).toEqual([
      {
        recordId: 'assistant-1',
        kind: 'tool-call',
        text: '{}',
        tool: { name: 'Bash', id: 'i' },
        at: '2026-12-02T09:00:00.000Z',
      },
    ]);
    expect<unknown>(one(line('assistant', { message: { content: 'plain string' } })).records).toEqual([]);
  });

  it('gives the person’s words from a string or from text blocks, and drops the harness’s own writing', () => {
    expect<unknown>(
      one(
        line('user', {
          message: {
            content: [
              { type: 'text', text: 'a' },
              { type: 'text', text: 'b' },
            ],
          },
        }),
      ).records[0]?.text,
    ).toBe('a\nb');
    for (const extra of [
      { isMeta: true },
      { isVisibleInTranscriptOnly: true },
      { origin: { kind: 'channel', server: 'other' } },
    ]) {
      const out = one(line('user', { message: { content: 'harness words' }, ...extra }));
      // The harness writing into the user channel is a note by the harness: never the person's, never a proof.
      expect<unknown>([out.records.map(record => [record.kind, record.by, record.text]), out.proofs]).toEqual([
        [['note', 'harness', 'harness words']],
        [],
      ]);
      expect<unknown>(turnOf(out)).toBe('working');
    }
    // A background task's completion notice is shown, as a note by the harness, and is never a proof.
    const notice = one(line('user', { message: { content: 'harness words' }, origin: { kind: 'task-notification' } }));
    expect<unknown>([notice.records.map(record => [record.kind, record.by]), notice.proofs]).toEqual([
      [['note', 'harness']],
      [],
    ]);
    expect<unknown>(one(line('user', { message: { content: 'x' }, origin: { kind: '' } })).records).toHaveLength(1);
    expect<unknown>(one(line('user', { message: { content: 7 } })).records).toEqual([]);
    expect<unknown>(one(line('user', { message: { content: '' } })).records).toEqual([]);
  });

  it('shows the words inside Ferretry’s own channel wrapper', () => {
    const wrapped = (source: string): Record<string, unknown> =>
      line('user', {
        origin: { kind: 'channel', server: 'ferretry' },
        message: { content: `<channel source="${source}" send_id="s1">\nGo on.\n</channel>` },
      });
    expect<unknown>(one(wrapped('ferretry')).records[0]?.text).toBe('Go on.');
    expect<unknown>(one(wrapped('another')).records[0]?.text).toContain('<channel');
    expect<unknown>(
      one(line('user', { origin: { kind: 'channel', server: 'ferretry' }, message: { content: 'no wrapper' } }))
        .records[0]?.text,
    ).toBe('no wrapper');
  });

  it('shows and proves a channel send Claude wrote as a meta record, keyed by the wrapper’s send id', () => {
    const channel = (content: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
      line('user', {
        isMeta: true,
        origin: { kind: 'channel', server: 'ferretry' },
        message: { content },
        ...extra,
      });
    const out = one(channel('<channel source="ferretry" send_id="send-7">\nGo on.\n</channel>'));
    expect<unknown>(out.records.map(record => [record.kind, record.text])).toEqual([['user', 'Go on.']]);
    expect<unknown>(out.proofs).toEqual([{ key: 'send-7', recordId: 'user-3', via: 'transcript' }]);
    expect<unknown>(turnOf(out)).toBe('working');
    // No send id (or an empty one): the Claude user-message uuid is the key, like a typed send.
    for (const wrapper of [
      '<channel source="ferretry">\nGo on.\n</channel>',
      '<channel source="ferretry" send_id="">\nGo on.\n</channel>',
      'bare words',
    ])
      expect<unknown>(one(channel(wrapper)).proofs.map(proof => proof.key)).toEqual(['user-3']);
    // Another server's channel stays the harness's own writing, meta or not: a note by the harness, never a proof.
    const other = one(
      channel('<channel source="other" send_id="x">\nhi\n</channel>', { origin: { kind: 'channel', server: 'other' } }),
    );
    expect<unknown>([other.records.map(record => [record.kind, record.by]), other.proofs]).toEqual([
      [['note', 'harness']],
      [],
    ]);
  });

  it('keys a typed send by the Claude user-message uuid, and a drained channel prompt by its send id', () => {
    const typed = one(line('user', { uuid: 'u-typed', message: { content: 'typed words' } }));
    expect<unknown>(typed.proofs).toEqual([{ key: 'u-typed', recordId: 'u-typed', via: 'transcript' }]);
    const queued = (prompt: string, origin: Record<string, unknown>): TranslatorOutput =>
      one(
        line('attachment', {
          uuid: 'att-1',
          attachment: { type: 'queued_command', commandMode: 'prompt', origin, prompt },
        }),
      );
    expect<unknown>(
      queued('<channel source="ferretry" send_id="send-9">\nlater\n</channel>', {
        kind: 'channel',
        server: 'ferretry',
      }).proofs,
    ).toEqual([{ key: 'send-9', recordId: 'att-1', via: 'transcript' }]);
    expect<unknown>(queued('typed later', { kind: 'human' }).proofs).toEqual([
      { key: 'att-1', recordId: 'att-1', via: 'transcript' },
    ]);
  });

  // KNOWN GAP (&F14302, for later): Claude writes a channel message it HOLDS behind a long turn as an `enqueue` line. The
  // tail reports nothing for it, so the ledger's proof window (12 s) can end while the message only waits. This row records
  // today's answer; whoever makes the hold visible changes it on purpose. An enqueue is a hold, never a proof of delivery.
  it('says nothing yet of a channel message Claude holds in its queue: no record, no proof', () => {
    const held = one(
      line('queue-operation', {
        operation: 'enqueue',
        content: '<channel source="ferretry" send_id="send-9">\nlater\n</channel>',
      }),
    );
    expect<unknown>(held.records).toEqual([]);
    expect<unknown>(held.proofs).toEqual([]);
  });

  it('never lets a person’s typed channel wrapper forge a proof or pass as a channel message', () => {
    const forged = '<channel source="ferretry" send_id="send-VICTIM">\nhi\n</channel>';
    const queued = (): TranslatorOutput =>
      one(
        line('attachment', {
          uuid: 'att-2',
          attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: forged },
        }),
      );
    for (const extra of [{}, { origin: { kind: 'human' } }, { origin: { kind: '' } }]) {
      const out = one(line('user', { uuid: 'u-forged', message: { content: forged }, ...extra }));
      expect<unknown>(out.records.map(record => record.text)).toEqual([forged]);
      expect<unknown>(out.proofs).toEqual([{ key: 'u-forged', recordId: 'u-forged', via: 'transcript' }]);
    }
    const drained = queued();
    expect<unknown>(drained.records.map(record => record.text)).toEqual([forged]);
    expect<unknown>(drained.proofs).toEqual([{ key: 'att-2', recordId: 'att-2', via: 'transcript' }]);
    // The same text from the harness's own Ferretry channel is still unwrapped and proved by its send id.
    const real = one(
      line('user', { uuid: 'u-real', origin: { kind: 'channel', server: 'ferretry' }, message: { content: forged } }),
    );
    expect<unknown>(real.proofs.map(proof => proof.key)).toEqual(['send-VICTIM']);
  });

  it('shows a message that merely starts with a command tag, and treats a failed command’s stderr as the harness’s', () => {
    for (const text of [
      '<command-name> is what tag?',
      '<command-name>/cost</command-name> why is this so high?',
      '<local-command-stdout>x</local-command-stdout> and then words',
    ]) {
      const out = one(line('user', { message: { content: text } }));
      expect<unknown>(out.records.map(record => record.text)).toEqual([text]);
      expect<unknown>(out.proofs).toHaveLength(1);
    }
    for (const text of [
      '<local-command-stderr>Error: unknown model</local-command-stderr>',
      '<command-name>/model</command-name>\n<command-args>nope</command-args>\n<local-command-stderr>bad</local-command-stderr>',
    ]) {
      const out = one(line('user', { message: { content: text } }));
      expect<unknown>([out.records.map(record => [record.kind, record.by]), out.proofs, out.registers]).toEqual([
        [['note', 'command']],
        [],
        [],
      ]);
    }
  });

  it('treats a local slash command and its output as the harness’s writing: a note, no proof, no turn change', () => {
    for (const text of [
      '<command-name>/cost</command-name>\n<command-message>cost</command-message>\n<command-args></command-args>',
      '<command-message>model</command-message>',
      '<command-args>opus</command-args>',
      '<local-command-stdout>Total cost: $0.00</local-command-stdout>',
      '  <local-command-stdout></local-command-stdout>',
    ]) {
      for (const content of [text, [{ type: 'text', text }]]) {
        const out = one(line('user', { message: { content } }));
        // A note when the line says anything (a command, or output with words); never a proof, never a turn.
        expect<unknown>([out.records.every(record => record.kind === 'note'), out.proofs, out.registers]).toEqual([
          true,
          [],
          [],
        ]);
      }
    }
    // A person's words that merely mention a tag are still the person's.
    expect<unknown>(one(line('user', { message: { content: 'what does <command-name> mean?' } })).records).toHaveLength(
      1,
    );
    // A slash command at an idle prompt leaves the register where the reply put it.
    const out = read(
      bytesOf(
        line('user', { uuid: 'a', message: { content: 'hi' } }),
        line('assistant', { uuid: 'b', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } }),
        line('user', { uuid: 'c', message: { content: '<command-name>/cost</command-name>' } }),
        line('user', { uuid: 'd', message: { content: '<local-command-stdout>x</local-command-stdout>' } }),
      ),
    );
    expect<unknown>(turnOf(out)).toBe('idle');
  });

  it('shows a message of command-tag pairs that ends in a stray character as the person’s words', () => {
    const text = `${'<command-name></command-name>'.repeat(5)}X`;
    const out = one(line('user', { message: { content: text } }));
    expect<unknown>(out.records.map(record => record.text)).toEqual([text]);
    expect<unknown>(out.proofs).toHaveLength(1);
  });

  it('gives a tool result with a body of text blocks, an empty one, or no id', () => {
    const out = one(
      line('user', {
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'x' }, { type: 'image' }] },
            { type: 'tool_result', content: [] },
            { type: 'text', text: 'and a word' },
          ],
        },
      }),
    );
    expect<unknown>(out.records.map(record => [record.recordId, record.kind, record.tool?.id, record.text])).toEqual([
      ['user-1:0', 'tool-result', 't1', 'x'],
      ['user-1:1', 'tool-result', '', undefined],
      ['user-1:2', 'user', undefined, 'and a word'],
    ]);
    expect<unknown>(out.proofs).toEqual([{ key: 'user-1', recordId: 'user-1:2', via: 'transcript' }]);
  });

  it('proves a queued prompt only when a person or Ferretry’s channel wrote it', () => {
    const queued = (attachment: Record<string, unknown>): TranslatorOutput => one(line('attachment', { attachment }));
    const ok = { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'more' };
    expect<unknown>(queued(ok).proofs).toHaveLength(1);
    expect<unknown>(
      queued({
        ...ok,
        origin: { kind: 'channel', server: 'ferretry' },
        prompt: '<channel source="ferretry">\nvia channel\n</channel>',
      }).records[0]?.text,
    ).toBe('via channel');
    for (const bad of [
      { ...ok, type: 'other' },
      { ...ok, commandMode: 'bash' },
      { ...ok, origin: undefined },
      { ...ok, origin: { kind: 'task-notification' } },
      { ...ok, prompt: '' },
      { ...ok, prompt: [{ type: 'image' }] },
    ])
      expect<unknown>(queued(bad).records).toEqual([]);
    expect<unknown>(turnOf(queued(ok))).toBeUndefined();
  });

  it('turns a compaction boundary into a marker, and tells apart the unlabelled one', () => {
    const boundary = (compactMetadata: unknown): TranslatorOutput =>
      one(line('system', { subtype: 'compact_boundary', compactMetadata }));
    expect<unknown>(boundary({ trigger: 'manual' }).registers.map(op => op.register)).toEqual(['turn']);
    expect<unknown>(boundary(undefined).registers).toEqual([]);
    expect<unknown>(boundary(undefined).records[0]).toMatchObject({ kind: 'turn', text: 'compaction' });
  });
});

describe('Claude pane', () => {
  const look = (text: string, cursor?: string): TranslatorOutput =>
    translator.translate({ input: { source: 'pane', look: text, at: '2026-12-02T09:30:00.000Z' as never }, cursor });

  it('reads a permission prompt as waiting for approval', () => {
    const out = look(pane('permission-prompts/claude-2.1.281-bash.txt'));
    expect<unknown>(out.registers).toEqual([
      { register: 'turn', value: { state: 'waiting_approval', since: '2026-12-02T09:30:00.000Z' } },
    ]);
    expect<unknown>([out.consumed, out.records, out.proofs, out.gaps]).toEqual([1, [], [], []]);
  });

  it('reads the compaction progress line as compacting', () => {
    expect<unknown>(look(pane('compaction/claude-2.1.28x-compacting-progress.txt')).registers).toEqual([
      { register: 'turn', value: { state: 'compacting', since: '2026-12-02T09:30:00.000Z' } },
    ]);
  });

  it('says nothing about any other screen, and keeps the cursor it was given', () => {
    const out = look('❯ \nsome ordinary screen', 'kept');
    expect<unknown>([out.registers, out.consumed, out.cursor]).toEqual([[], 0, 'kept']);
    expect<unknown>(look('plain').cursor).toBe('pane');
  });
});

describe('Claude tail half', () => {
  it('FT-20 an unsupported protocol choice resolves typed and keeps MCP, without offering a protocol attempt', () => {
    expect(resolveChannel('protocol', CLAUDE_CODE_FACTS.protocol, true).channel).toBe('typed');
    expect(claudeTailImplementation.channels).toEqual(['mcp-channel', 'typed']);
    expect(claudeTailImplementation.channels).not.toContain('app-server');
  });
  it('offers one translator for the claude-code harness and consumes nothing from a protocol', () => {
    expect<unknown>(claudeTailImplementation).toMatchObject({ half: 'tail', plugin: 'claude-code' });
    // The order a send tries them: the MCP server's push first, typing second.
    expect<unknown>(claudeTailImplementation.channels).toEqual(['mcp-channel', 'typed']);
    expect<unknown>(translator.harness).toBe('claude-code');
    const out = translator.translate({ input: { source: 'protocol', events: [] } });
    expect<unknown>([out.consumed, out.cursor, out.records]).toEqual([0, '', []]);
    expect<unknown>(translator.translate({ input: { source: 'protocol', events: [] }, cursor: 'c' }).cursor).toBe('c');
  });
});
