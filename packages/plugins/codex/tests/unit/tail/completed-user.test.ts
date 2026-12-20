import { expect, test } from 'bun:test';
import { AT, bytesOf, event, item, read } from './support.ts';

const completed = (id: string, text: string, clientId?: string) =>
  event('item_completed', {
    thread_id: 'thread-demo',
    turn_id: 'turn-demo',
    item: {
      type: 'UserMessage',
      id,
      client_id: clientId ?? null,
      content: [{ type: 'text', text, text_elements: [] }],
    },
  });

test('a current rollout gives the user item its own id and proves only the client message', () => {
  const out = read(bytesOf(completed('user-demo', 'Invented greeting.', 'client-demo')));
  expect(out.records).toEqual([
    {
      recordId: 'user-demo',
      kind: 'user',
      text: 'Invented greeting.',
      turnId: 'turn-demo',
      at: AT,
    },
  ]);
  expect(out.proofs).toEqual([{ key: 'client-demo', recordId: 'user-demo', via: 'transcript' }]);
  expect(out.cursor).not.toContain('Invented');
});

test('every client message has its own proof', () => {
  const first = bytesOf(completed('user-one', 'Invented first.', 'client-one'));
  const out = read(bytesOf(completed('user-two', 'Invented second.', 'client-two')), {
    from: first.length,
    cursor: read(first).cursor,
  });
  expect(out.records.map(record => record.recordId)).toEqual(['user-two']);
  expect(out.proofs).toEqual([{ key: 'client-two', recordId: 'user-two', via: 'transcript' }]);
});

test('a repeated completed user item across a checkpoint gives no second record or proof', () => {
  const bytes = bytesOf(completed('user-one', 'Invented first.', 'client-one'));
  const out = read(bytes, { from: bytes.length, cursor: read(bytes).cursor });
  expect(out.records).toEqual([]);
  expect(out.proofs).toEqual([]);
});

test('an old user event followed by its completed item remains one record across reads', () => {
  const bytes = bytesOf(
    event('task_started', { turn_id: 'turn-demo' }),
    event('user_message', { message: 'Invented.' }),
  );
  const old = read(bytes);
  const out = read(bytesOf(completed('user-demo', 'Invented.', 'client-demo')), {
    from: bytes.length,
    cursor: old.cursor,
  });
  expect(old.records.filter(record => record.kind === 'user')).toHaveLength(1);
  expect(out.records).toEqual([]);
  expect(old.proofs.map(proof => proof.key)).toEqual(['turn-demo']);
  expect(out.proofs).toEqual([]);
});

test('a completed item followed by an old user event remains one record and one turn proof across reads', () => {
  const bytes = bytesOf(completed('user-demo', 'Invented.', 'client-demo'));
  const first = read(bytes);
  const out = read(bytesOf(event('user_message', { message: 'Invented.' })), {
    from: bytes.length,
    cursor: first.cursor,
  });
  expect(first.records).toHaveLength(1);
  expect(out.records).toEqual([]);
  expect(out.proofs).toEqual([]);
  const next = read(bytesOf(completed('user-next', 'Another invented note.', 'client-next')), {
    from: bytes.length + bytesOf(event('user_message', { message: 'Invented.' })).length,
    cursor: out.cursor,
  });
  expect(next.records.map(record => record.recordId)).toEqual(['user-next']);
  expect(next.proofs.map(proof => proof.key)).toEqual(['client-next']);
});

test('the response-item copy and other completed item kinds never duplicate the user record', () => {
  const out = read(
    bytesOf(
      item('message', { id: 'copy', role: 'user', content: [{ type: 'input_text', text: 'Invented.' }] }),
      completed('user-demo', 'Invented.'),
      event('item_completed', { item: { type: 'AgentMessage', id: 'assistant-copy' } }),
      event('item_completed', { item: { type: 'CommandExecution', id: 'tool-copy' } }),
    ),
  );
  expect(out.records.map(record => record.recordId)).toEqual(['user-demo']);
  expect(out.proofs.map(proof => proof.key)).toEqual(['turn-demo']);
});

test('image-only, empty, missing-id and malformed items emit neither a user record nor a proof', () => {
  const out = read(
    bytesOf(
      completed('empty', '', 'client-empty'),
      completed('bad id', 'Invented.', 'client-bad'),
      event('item_completed', {
        item: { type: 'UserMessage', id: 'image', content: [{ type: 'image', url: 'demo' }] },
      }),
      event('item_completed', { item: { type: 'UserMessage', content: [{ type: 'text', text: 'Invented.' }] } }),
      event('item_completed', { item: null }),
      event('item_completed', { item: { type: 'UserMessage', id: 'missing-content' } }),
    ),
  );
  expect(out.records).toEqual([]);
  expect(out.proofs).toEqual([]);
});

test('a user item without an explicit turn inherits the current turn and tolerates absent client ids', () => {
  const out = read(
    bytesOf(
      event('task_started', { turn_id: 'turn-demo' }),
      event('item_completed', {
        item: { type: 'UserMessage', id: 'user-demo', content: [{ type: 'text', text: 'Invented.' }] },
      }),
    ),
  );
  expect(out.records.at(-1)).toMatchObject({ recordId: 'user-demo', turnId: 'turn-demo' });
  expect(out.proofs).toEqual([{ key: 'turn-demo', recordId: 'user-demo', via: 'transcript' }]);
});

test('a client id identical to the turn id is proved once', () => {
  expect(read(bytesOf(completed('user-demo', 'Invented.', 'turn-demo'))).proofs).toEqual([
    { key: 'turn-demo', recordId: 'user-demo', via: 'transcript' },
  ]);
});

test('starting another turn clears the bounded mixed-form pair state', () => {
  const bytes = bytesOf(completed('user-demo', 'Invented.', 'client-demo'));
  const out = read(
    bytesOf(
      event('task_started', { turn_id: 'turn-next' }),
      event('user_message', { message: 'Another invented note.' }),
    ),
    { from: bytes.length, cursor: read(bytes).cursor },
  );
  expect(out.records.map(record => record.kind)).toEqual(['turn', 'user']);
  expect(out.proofs.map(proof => proof.key)).toEqual(['turn-next']);
  expect(out.cursor).not.toContain('user-demo');
});

test('a client message marks the turn proved: a later bare message gives no turn-id alias', () => {
  const first = bytesOf(completed('user-one', 'Invented first.', 'client-one'));
  const one = read(first);
  const two = read(bytesOf(completed('user-two', 'Invented second.')), { from: first.length, cursor: one.cursor });
  expect(one.proofs.map(proof => proof.key)).toEqual(['client-one']);
  expect(two.records.map(record => record.recordId)).toEqual(['user-two']);
  expect(two.proofs).toEqual([]);
});

test('each proof names a different record even when a turn has several client messages and mixed-form copies', () => {
  const out = read(
    bytesOf(
      completed('user-one', 'Invented first.', 'client-one'),
      event('user_message', { message: 'Invented first.' }),
      completed('user-two', 'Invented second.', 'client-two'),
      event('user_message', { message: 'Invented second.' }),
      completed('user-three', 'Invented bare message.'),
    ),
  );
  expect(out.proofs.map(proof => proof.key)).toEqual(['client-one', 'client-two']);
  expect(new Set(out.proofs.map(proof => proof.recordId)).size).toBe(out.proofs.length);
});
