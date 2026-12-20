import { describe, expect, test } from 'bun:test';
import { encodeHostMessage, HostMessageSchema, LineSplitter, parseChildLine } from '../../daemon/lib/channel.ts';

describe('the channel framing', () => {
  test('a scope report is bounded bootstrap data, distinct from plugin readiness', () => {
    expect(parseChildLine('{"t":"prepared","cgroup":"0::/user.slice/plugin.scope"}')).toEqual({
      t: 'prepared',
      cgroup: '0::/user.slice/plugin.scope',
    });
    expect(parseChildLine('{"t":"prepared","cgroup":""}')).toBeUndefined();
  });
  test('lines are split across pushes and the unfinished one is held', () => {
    const splitter = new LineSplitter();
    expect(splitter.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(splitter.push(':2}\n\nlast')).toEqual(['{"b":2}', '']);
    expect(splitter.push('\n')).toEqual(['last']);
  });

  test('a line longer than the limit is dropped whole, and the next one is read', () => {
    const splitter = new LineSplitter(10);
    expect(splitter.push('x'.repeat(30))).toEqual([]);
    expect(splitter.push('y'.repeat(5))).toEqual([]);
    expect(splitter.push('\nok\n')).toEqual(['ok']);
    expect(new LineSplitter(10).push(`${'z'.repeat(11)}\nfine\n`)).toEqual(['fine']);
  });

  test('a child line is a message only when it matches a schema', () => {
    expect(parseChildLine('{"t":"ready"}')).toEqual({ t: 'ready' });
    expect(parseChildLine('{"t":"res","id":3,"status":200}')).toEqual({
      t: 'res',
      id: 3,
      status: 200,
      headers: {},
      body: '',
    });
    expect(parseChildLine('{"t":"log","line":"hi"}')).toEqual({ t: 'log', line: 'hi' });
    for (const stray of ['hello', '{"t":"res","id":0,"status":200}', '{"t":"nope"}', '{"t":"ready","extra":1}', '[]'])
      expect(parseChildLine(stray)).toBeUndefined();
  });

  test('the host speaks requests and stop, one JSON object a line', () => {
    const request = { t: 'req', id: 1, method: 'GET', path: '/v1/x/y', query: '', headers: {} } as const;
    expect(HostMessageSchema.parse(request)).toEqual(request);
    expect(encodeHostMessage({ t: 'stop' })).toBe('{"t":"stop"}\n');
  });
});
