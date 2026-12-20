import { expect, test } from 'bun:test';
import { readForkChoices } from '../../../../app/fork/fork-api.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';

const identity = '0123456789abcdef';
const page = (file: string) => ({
  v: 1,
  ferret: 'f',
  identity: file,
  messages: [{ point: '100.0', role: 'user', text: 'Invented chosen message', selectionBinding: 'invented-binding' }],
  nextCursor: null,
  previousCursor: null,
});

test('fork from this row joins both source identity and offset, even after a login change', async () => {
  const client = fakeClient({ 'GET /v1/ferrets/:ferretId/messages': () => page(identity) });
  expect((await readForkChoices(client, 'f', [100], identity)).initial).toBe('100.0');
  client.on('GET /v1/ferrets/:ferretId/messages', () => page('fedcba9876543210'));
  await expect(readForkChoices(client, 'f', [100], identity)).rejects.toThrow('earlier file');
});

test('changing sources between backward pages never selects the same offset from the other file', async () => {
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/messages': call =>
      call.query['through'] === undefined
        ? { ...page(identity), messages: [], previousCursor: 'invented-cursor' }
        : page('fedcba9876543210'),
  });
  await expect(readForkChoices(client, 'f', [100], identity)).rejects.toThrow('earlier file');
});

test('a clicked row without proved file identity cannot pick a current-file message', async () => {
  let calls = 0;
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/messages': () => {
      calls++;
      return page(identity);
    },
  });
  await expect(readForkChoices(client, 'f', [100])).rejects.toThrow('no proved source file');
  expect(calls).toBe(0);
});
