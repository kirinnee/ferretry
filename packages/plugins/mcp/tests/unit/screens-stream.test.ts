import { expect, test } from 'bun:test';
import { ProbeInbox, ProbeInput } from '../../daemon/features/screens/stream.ts';

test('a one-byte fragmented line is parsed exactly once after its terminator', async () => {
  const input = new ProbeInput(false, () => Bun.sleep(1));
  const received: string[] = [];
  const text = JSON.stringify({ id: 1, result: { html: 'x'.repeat(8192) } });
  for (const byte of text)
    await input.feed(byte, async data => {
      received.push(data);
    });
  expect(received).toEqual([]);
  await input.feed('\n', async data => {
    received.push(data);
  });
  expect(received).toEqual([text]);
});

test('SSE event fields and CRLF split at any byte assemble once', async () => {
  const input = new ProbeInput(true, () => Bun.sleep(1));
  const events: { data: string; event: string }[] = [];
  for (const byte of 'event: endpoint\r\ndata: /messages\r\n\r\ndata: {"id":1,\r\ndata: "result":{}}\r\n\r\n')
    await input.feed(byte, async (data, event) => {
      events.push({ data, event });
    });
  expect(events).toEqual([
    { data: '/messages', event: 'endpoint' },
    { data: '{"id":1,\n"result":{}}', event: 'message' },
  ]);
});

test('unrelated notices are discarded and a review refuses the thousand-and-first', async () => {
  const inbox = new ProbeInbox(() => Bun.sleep(1));
  inbox.expect(1);
  for (let i = 0; i < 1000; i++)
    await inbox.receive(JSON.stringify({ method: 'notifications/progress', params: { i } }));
  expect(inbox.answer(1)).toBeUndefined();
  await expect(inbox.receive('{}')).rejects.toThrow('too many unrelated');
});

test('the unrelated byte cap, expected response and error are handled without a retained queue scan', async () => {
  const inbox = new ProbeInbox(() => Bun.sleep(1));
  inbox.expect(1);
  await expect(inbox.receive(JSON.stringify({ method: 'notice', value: 'x'.repeat(1024 * 1024) }))).rejects.toThrow(
    'too many unrelated',
  );
  const next = new ProbeInbox(() => Bun.sleep(1));
  next.expect(2);
  await next.receive('[{"id":2,"result":{"ok":true}}]');
  expect(next.answer(2)).toEqual({ ok: true });
  next.expect(3);
  expect(next.answer(3)).toBeUndefined();
  await next.receive('{"id":3,"error":{"message":"fixture refusal"}}');
  expect(() => next.answer(3)).toThrow('fixture refusal');
});
