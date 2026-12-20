import { describe, expect, it } from 'bun:test';
import { copilotTailImplementation } from '../../../tail/index.ts';
import { decodeCursor, encodeCursor, fileFingerprint } from '../../../tail/lib/cursor.ts';
import { splitLines } from '../../../tail/lib/lines.ts';
import { AT, bytesOf, event, fixtureBytes, look, read, screen, translator } from './support.ts';

const turnOf = (out: ReturnType<typeof read>) => {
  const op = out.registers.find(register => register.register === 'turn');
  return op?.register === 'turn' ? op.value : undefined;
};

describe('Copilot tail: a turn', () => {
  it('turns a plain turn into the person, the reply and the usage, with one proof and no partial', () => {
    const bytes = fixtureBytes('plain-turn');
    const out = read(bytes);
    expect<unknown>(out.records).toEqual([
      { recordId: 'e2', kind: 'user', text: 'Say hello to the demo.', at: '2026-12-20T09:00:01.000Z' },
      { recordId: 'e5', kind: 'assistant-text', text: 'Hello from the demo.', at: '2026-12-20T09:00:04.000Z' },
    ]);
    expect<unknown>(out.proofs).toEqual([{ key: 'e2', recordId: 'e2', via: 'transcript' }]);
    expect<unknown>(out.registers).toEqual([
      { register: 'turn', value: { state: 'working', since: '2026-12-20T09:00:04.000Z' } },
      // The input is what is NOT cached: 1500 reported, minus 1000 read from the cache and 100 written to it.
      { register: 'usage', value: { inputTokens: 400, outputTokens: 12, at: '2026-12-20T09:00:04.000Z' } },
    ]);
    expect<unknown>([out.gaps, out.consumed]).toEqual([[], bytes.length]);
    expect(decodeCursor(out.cursor)).toMatchObject({ offset: bytes.length, skipped: 0 });
  });

  it('turns a tool turn into the call, its result and the next reply, naming a tool by its call id', () => {
    const out = read(fixtureBytes('tool-turn'));
    expect<unknown>(out.records.map(record => [record.kind, record.recordId])).toEqual([
      ['user', 'f1'],
      ['assistant-text', 'f2'],
      ['tool-call', 'f2:call_demo_a'],
      ['tool-result', 'f4'],
      ['assistant-text', 'f6'],
    ]);
    expect<unknown>(out.records[2]).toMatchObject({
      text: '{"command":"ls demo"}',
      tool: { name: 'bash', id: 'call_demo_a' },
    });
    expect<unknown>(out.records[3]).toMatchObject({
      text: 'one.txt two.txt',
      tool: { name: 'bash', id: 'call_demo_a' },
    });
    expect<unknown>(out.registers.find(register => register.register === 'usage')).toEqual({
      register: 'usage',
      value: { inputTokens: 1600, outputTokens: 20, at: '2026-12-20T09:00:10.000Z' },
    });
  });

  it('reads the same bytes twice to the same records, so nothing is doubled', () => {
    const bytes = fixtureBytes('tool-turn');
    expect<unknown>(read(bytes).records).toEqual(read(bytes).records);
  });

  it('fills in what a call or result leaves out', () => {
    const out = read(
      bytesOf(
        event('a1', 'assistant.message', { content: '', toolRequests: [{ toolCallId: 'c1' }, { name: 'x' }, 'junk'] }),
        event('a2', 'tool.execution_complete', { toolCallId: 'c1', result: 'plain text' }),
        event('a3', 'tool.execution_complete', {
          toolCallId: 'c2',
          toolName: 'bash',
          result: { detailedContent: 'long' },
        }),
        event('a4', 'tool.execution_complete', { toolCallId: 'c3', result: 7 }),
      ),
    );
    expect<unknown>(out.records.map(record => [record.recordId, record.text, record.tool?.name])).toEqual([
      ['a1:c1', undefined, 'tool'],
      ['a2', 'plain text', 'tool'],
      ['a3', 'long', 'bash'],
      ['a4', '', 'tool'],
    ]);
  });
});

describe('Copilot tail: what it never lets in', () => {
  it('turns a delta, a title, a start and a tool start into no record and no count', () => {
    const out = read(fixtureBytes('plain-turn'));
    const shown = JSON.stringify(out);
    for (const word of ['Invented title', '/demo']) expect(shown).not.toContain(word);
    expect(out.records.map(record => record.text)).not.toContain('Hel');
    expect(out.registers.some(register => register.register === 'partial' || register.register === 'approvals')).toBe(
      false,
    );
    expect(decodeCursor(out.cursor)?.skipped).toBe(0);
  });
});

describe('Copilot tail: what it cannot read', () => {
  it('counts a line that is not JSON, not an event, of an unknown type or without what a record needs, and goes on', () => {
    const out = read(
      bytesOf(
        'not json',
        '[1]',
        { id: 'x' },
        event('n-1', 'brand.new_thing'),
        event('n-2', 'user.message', {}),
        event('n-3', 'tool.execution_complete', {}),
        event('n-4', 'assistant.message', { content: 7 }),
        event('n-5', 'assistant.usage', { inputTokens: 'many' }),
        event('n-6', 'user.message', { content: 'Invented words.' }, 'yesterday'),
        event('ok-1', 'user.message', { content: 'Invented words.' }),
      ),
    );
    expect(decodeCursor(out.cursor)?.skipped).toBe(9);
    expect<unknown>(out.records.map(record => record.recordId)).toEqual(['ok-1']);
  });

  it('keeps counting across reads', () => {
    const first = read(bytesOf('not json'));
    const second = read(bytesOf('still not json'), { from: first.consumed, cursor: first.cursor });
    expect(decodeCursor(second.cursor)?.skipped).toBe(2);
  });

  it('leaves a partial last line for the next read and reads it whole then', () => {
    const bytes = fixtureBytes('plain-turn');
    const cut = bytes.subarray(0, bytes.length - 15);
    const first = read(cut);
    expect(first.consumed).toBeLessThan(cut.length);
    const rest = read(bytes.subarray(first.consumed), { from: first.consumed, cursor: first.cursor });
    expect(rest.gaps).toEqual([]);
    expect(rest.records).toEqual([]);
    expect(decodeCursor(rest.cursor)?.offset).toBe(bytes.length);
  });

  it('says source-rotated when it is handed another file, or bytes that do not start where it stopped', () => {
    const bytes = fixtureBytes('plain-turn');
    const first = read(bytes.subarray(0, 100));
    const other = read(bytes, { file: '/demo/other/events.jsonl', from: first.consumed, cursor: first.cursor });
    expect<unknown>(other.gaps).toEqual([{ reason: 'source-rotated' }]);
    const jumped = read(bytes, { from: first.consumed + 5, cursor: first.cursor });
    expect<unknown>(jumped.gaps).toEqual([{ reason: 'source-rotated' }]);
  });

  it('starts afresh from a cursor it did not write', () => {
    const out = read(bytesOf(event('u', 'user.message', { content: 'Invented words.' })), { cursor: 'garbage' });
    expect<unknown>([out.gaps, out.records.length]).toEqual([[], 1]);
  });

  it('gives no usage that names no count, and no turn when a message has no time', () => {
    const out = read(bytesOf(event('u', 'assistant.usage', { model: 'm' })));
    expect<unknown>([out.registers, out.records]).toEqual([[], []]);
  });
});

describe('Copilot tail: the screen says when the turn is over', () => {
  it('reads working from the 1.0.121 footer and idle from its idle footers', () => {
    expect<unknown>(look(screen('working')).registers).toEqual([
      { register: 'turn', value: { state: 'working', since: AT } },
    ]);
    for (const name of ['idle', 'filled', 'start'])
      expect<unknown>(look(screen(name)).registers).toEqual([
        { register: 'turn', value: { state: 'idle', since: AT } },
      ]);
  });

  it('says nothing for a screen with no footer it knows, and keeps its cursor', () => {
    const out = look(screen('trust'), 'keep');
    expect<unknown>([out.registers, out.cursor, out.consumed]).toEqual([[], 'keep', 0]);
    expect(look('', undefined).cursor).toBe('pane');
  });

  it('counts the look as consumed when it says something', () => {
    expect(look(screen('working'), 'pane').consumed).toBe(1);
  });
});

describe('Copilot tail: the half', () => {
  it('reads nothing from a protocol event: the ACP route is not read here', () => {
    expect<unknown>(translator.translate({ input: { source: 'protocol', events: [] }, cursor: 'keep' })).toEqual({
      records: [],
      registers: [],
      proofs: [],
      gaps: [],
      cursor: 'keep',
      consumed: 0,
    });
    expect(translator.translate({ input: { source: 'protocol', events: [] } }).cursor).toBe('');
  });

  it('is a tail half for Copilot that sends over ACP or the pane', () => {
    expect<unknown>([
      copilotTailImplementation.half,
      copilotTailImplementation.plugin,
      copilotTailImplementation.channels,
    ]).toEqual(['tail', 'copilot', ['acp', 'typed']]);
    expect(copilotTailImplementation.translator.harness).toBe('copilot');
  });
});

describe('Copilot tail: lines and cursor', () => {
  it('splits whole lines with their offsets and leaves a partial last line unconsumed', () => {
    const out = splitLines(new TextEncoder().encode('one\n\n  \ntwo\npart'));
    expect<unknown>(out.lines).toEqual([
      { text: 'one', offset: 0 },
      { text: 'two', offset: 8 },
    ]);
    expect(out.consumed).toBe(12);
  });

  it('round-trips a cursor and refuses what it did not write', () => {
    const cursor = { file: fileFingerprint('/a/events.jsonl'), offset: 120, skipped: 3 };
    expect<unknown>(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor(undefined)).toBeUndefined();
    expect(decodeCursor('not json')).toBeUndefined();
    expect(decodeCursor('{"v":2}')).toBeUndefined();
    expect(fileFingerprint('/a')).not.toBe(fileFingerprint('/b'));
  });
});
