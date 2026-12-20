import { describe, expect, test } from 'bun:test';
import { serveRows, type RowsScope } from '../../../../daemon/lib/tail-rows/port.ts';
import type { RowsServer } from '../../../../daemon/lib/tail-rows/serve.ts';

function scope() {
  const posted: unknown[] = [];
  const made: RowsScope = { onmessage: null, postMessage: message => posted.push(message) };
  return { made, posted, send: (data: unknown) => made.onmessage?.({ data }) };
}
const server: RowsServer = { handle: request => ({ id: request.id, ok: true, value: 5 }) };

describe('the worker thread’s loop', () => {
  test('answers each request in order', () => {
    const s = scope();
    serveRows(s.made, server, false);
    s.send({ id: 1, key: 'k', op: 'version', file: 'f' });
    s.send({ id: 2, key: 'k', op: 'close' });
    expect(s.posted).toEqual([
      { id: 1, ok: true, value: 5 },
      { id: 2, ok: true, value: 5 },
    ]);
  });

  test('ignores what is not a request', () => {
    const s = scope();
    serveRows(s.made, server, false);
    for (const data of [
      null,
      'text',
      4,
      {},
      { id: 1 },
      { id: 1, key: 'k', op: 'drop' },
      { id: '1', key: 'k', op: 'close' },
    ])
      s.send(data);
    expect(s.posted).toEqual([]);
  });

  test('a load probe is answered and nothing else is opened', () => {
    const s = scope();
    serveRows(s.made, server, true);
    s.send({ probe: true });
    s.send({ id: 1, key: 'k', op: 'version', file: 'f' });
    s.send(null);
    expect(s.posted).toEqual([{ probe: true }]);
  });
});
