import { describe, expect, test } from 'bun:test';
import { MAX_LINE_BYTES, MAX_TOOL_TITLE, SessionUpdateSchema } from '../../contract/index.ts';
import {
  codeLabel,
  decodeFrame,
  encodeError,
  encodeNotification,
  encodeRequest,
  encodeResult,
  kindOf,
  LineSplitter,
} from '../../daemon/lib/codec.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('a tool call whose title is longer than any that is kept', () => {
  test('stays in the chat, without the title and never with a cut one', () => {
    for (const sessionUpdate of ['tool_call', 'tool_call_update'] as const) {
      const call = { sessionUpdate, toolCallId: 't', kind: 'execute', rawInput: { command: 'ls' } };
      const kept = 'a'.repeat(MAX_TOOL_TITLE);
      expect(SessionUpdateSchema.parse({ ...call, title: kept })).toMatchObject({ title: kept });
      expect(SessionUpdateSchema.parse({ ...call, title: `${kept}a` })).toEqual({ ...call, title: undefined } as never);
    }
  });
});

describe('the line splitter', () => {
  test('cuts at newlines, holds a partial line, and joins it with the rest', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(bytes('{"a":1}\n{"b"'))).toEqual({ ok: true, value: ['{"a":1}'] });
    expect(splitter.push(bytes(':2}\n\n{"c":3}\n'))).toEqual({ ok: true, value: ['{"b":2}', '{"c":3}'] });
  });

  test('a multi-byte character split across two reads is whole again', () => {
    const splitter = new LineSplitter();
    const line = bytes('"é"\n');
    expect(splitter.push(line.subarray(0, 2)).ok).toBe(true);
    expect(splitter.push(line.subarray(2))).toEqual({ ok: true, value: ['"é"'] });
  });

  test('a line past the cap is a fault, without a newline or with one', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(new Uint8Array(MAX_LINE_BYTES + 1))).toEqual({ ok: false, error: 'line_too_long' });
    const held = new LineSplitter();
    expect(held.push(new Uint8Array(MAX_LINE_BYTES)).ok).toBe(true);
    expect(held.push(bytes('x\n'))).toEqual({ ok: false, error: 'line_too_long' });
  });
});

describe('frames', () => {
  test('a request, a notification and a response are told apart', () => {
    const frame = (line: string) => {
      const decoded = decodeFrame(line);
      if (!decoded.ok) throw new Error('bad');
      return kindOf(decoded.value);
    };
    expect(frame('{"jsonrpc":"2.0","id":1,"method":"m"}')).toBe('request');
    expect(frame('{"jsonrpc":"2.0","method":"m"}')).toBe('notification');
    expect(frame('{"jsonrpc":"2.0","id":1,"result":{}}')).toBe('response');
    expect(frame('{"jsonrpc":"2.0","id":"x","error":{"code":-1}}')).toBe('response');
  });

  test('anything else is a fault that quotes nothing of the line', () => {
    expect(decodeFrame('not json')).toEqual({ ok: false, error: 'bad_json' });
    expect(decodeFrame('{"jsonrpc":"1.0","id":1}')).toEqual({ ok: false, error: 'bad_shape' });
    expect(decodeFrame('[1,2]')).toEqual({ ok: false, error: 'bad_shape' });
  });

  test('a request is one line', () => {
    expect(encodeRequest(1, 'initialize', { a: 1 })).toBe(
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"a":1}}\n',
    );
  });
});

describe('the frames we write', () => {
  test('a result, a notification and an error are each one JSON-RPC line', () => {
    expect(JSON.parse(encodeResult(3, { ok: true }))).toEqual({ jsonrpc: '2.0', id: 3, result: { ok: true } });
    expect(JSON.parse(encodeNotification('session/cancel', { sessionId: 's' }))).toEqual({
      jsonrpc: '2.0',
      method: 'session/cancel',
      params: { sessionId: 's' },
    });
    expect(JSON.parse(encodeError('a', -32601, 'method not found'))).toEqual({
      jsonrpc: '2.0',
      id: 'a',
      error: { code: -32601, message: 'method not found' },
    });
    expect(encodeResult(1, null).endsWith('\n')).toBe(true);
  });
});

describe('naming an error code the agent chose', () => {
  test('a code the protocol defines is named; any other number is `other`', () => {
    expect(codeLabel(-32601)).toBe('-32601');
    expect(codeLabel(-32000)).toBe('-32000');
    expect(codeLabel(987654321)).toBe('other');
    expect(codeLabel(-32099)).toBe('other');
    expect(codeLabel(0)).toBe('other');
  });
});
