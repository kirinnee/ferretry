import { expect, test } from 'bun:test';
import {
  readConversationAround,
  readConversationPage,
  readConversationRecord,
} from '../../../../app/chat/conversation-reads.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';

const row = { id: 'invented:1', version: { epoch: 1, seq: 1 }, kind: 'assistant-text', text: 'Invented words' };
const head = { epoch: 1, seq: 2 };
test('UP and DOWN keep their own cursor direction and isolate an unreadable page row', async () => {
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/conversation-rows': call => {
      const rows = [row, { id: 'bad', version: { epoch: 1, seq: 2 }, kind: 'unknown-kind' }];
      return call.query.afterId === undefined
        ? { rows, next: '1.1', below: 'more', head }
        : { rows, next: '1.2', above: 'head', head };
    },
  });
  const up = await readConversationPage(client, 'f', { beforeId: 'invented:3' });
  expect(up.rows[1]).toMatchObject({ id: 'bad', kind: 'gap', reason: 'unreadable' });
  expect(up.next).toBe('1.1');
  expect(up.below).toBe('more');
  const down = await readConversationPage(client, 'f', { afterId: row.id });
  expect(down.next).toBe('1.2');
  expect(down.below).toBe('start');
  expect(client.calls[1]?.query).toEqual({ afterId: row.id, max: '50' });
  await readConversationPage(client, 'f', { afterId: row.id, max: 20 });
  expect(client.calls[2]?.query).toEqual({ afterId: row.id, max: '20' });
});
test('the newest of what came after a row: a machine that knows it says what is below, and one that does not is read as today', async () => {
  const given = [
    { rows: [row], next: '1.1', below: 'more', head },
    { rows: [row], next: '1.1', above: 'more', head },
    { rows: [], next: null, above: 'head', head },
  ];
  const client = fakeClient({ 'GET /v1/ferrets/:ferretId/conversation-rows': () => given.shift() });
  const ask = { afterId: 'invented:0', max: 10, newest: true } as const;
  expect(await readConversationPage(client, 'f', ask)).toMatchObject({ below: 'more', newest: true });
  expect(client.calls[0]?.query).toEqual({ afterId: 'invented:0', max: '10', newest: 'true' });
  const older = await readConversationPage(client, 'f', ask);
  expect([older.below, older.newest]).toEqual(['more', undefined]);
  const nothing = await readConversationPage(client, 'f', ask);
  expect([nothing.rows, nothing.below, nothing.newest]).toEqual([[], 'start', undefined]);
});
test('AROUND sends exact identity and line start, and reads its bounded piece', async () => {
  const identity = '0123456789abcdef';
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/conversation-around': () => ({
      rows: [row],
      hit: row.id,
      first: '1.1',
      last: '1.1',
      below: 'more',
      above: 'more',
      head,
    }),
  });
  expect((await readConversationAround(client, 'f', { identity, offset: 40 })).hit).toBe(row.id);
  expect(client.calls[0]?.query).toEqual({ identity, offset: '40', before: '10', after: '10' });
});
test('AROUND by record id sends the id and no file place', async () => {
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/conversation-around': () => ({
      rows: [row],
      hit: row.id,
      first: '1.1',
      last: '1.1',
      below: 'more',
      above: 'more',
      head,
    }),
  });
  expect((await readConversationAround(client, 'f', { recordId: row.id })).hit).toBe(row.id);
  expect(client.calls[0]?.query).toEqual({ recordId: row.id, before: '10', after: '10' });
});
test('WHOLE retains the row version and shortened-text mark, and refuses a different record', async () => {
  let wrong = false;
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/conversation-rows/:recordId': () => ({
      row: { ...row, id: wrong ? 'another' : row.id, clippedFrom: 200_000 },
    }),
  });
  expect((await readConversationRecord(client, 'f', row.id)).row).toMatchObject({
    version: row.version,
    clippedFrom: 200_000,
  });
  wrong = true;
  await expect(readConversationRecord(client, 'f', row.id)).rejects.toThrow('another conversation record');
});

test('WHOLE accepts the final read cap mark from the tail-page contract', async () => {
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/conversation-rows/:recordId': () => ({ row: { ...row, shortened: true } }),
  });
  expect((await readConversationRecord(client, 'f', row.id)).row.shortened).toBe(true);
});
