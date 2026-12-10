import { afterAll, expect, test } from 'bun:test';
import { AskNotFoundError, AskQueryError } from '../../../../contract/v2/index.ts';
import { AskUnavailableError } from '../../../../daemon/lib/store/ports.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { SECRET, ask, readerOf, write } from '../../../support/daemon/find-rig.ts';
import { failure } from '../../../../contract/testing/v2.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

test('a secret in a title or summary is masked in every row, and the row still fits 512 B', async () => {
  const ref = await rig
    .service()
    .view('plugin-a')
    .raise(
      ask(1, {
        title: `Rotate ${SECRET} now`,
        why: `the key ${SECRET} leaked`,
        tabs: [{ name: 'log', body: `tab ${SECRET}` }],
      }),
      {
        requestId: 'm1',
      },
    );
  const page = await readerOf(rig).find('plugin-a', {});
  const text = JSON.stringify(page);
  expect(text).not.toContain(SECRET);
  expect(text).toContain('[masked]');
  expect(Buffer.byteLength(JSON.stringify(page.rows[0]))).toBeLessThanOrEqual(512);
  const id = Number(ref.slice(1));
  await write(
    rig,
    [
      {
        sql: 'INSERT INTO ask_messages (ask_id, seq, who, text, at) VALUES (?, 1, ?, ?, ?)',
        params: [id, 'host', `say ${SECRET}`, '2026-12-08T00:00:00.000Z'],
      },
    ],
    [{ id: ref }],
  );
  const tabs = await readerOf(rig).child(ref, 'tabs');
  const messages = await readerOf(rig).child(ref, 'messages');
  expect(JSON.stringify([tabs, messages])).not.toContain(SECRET);
  expect(JSON.stringify([tabs, messages])).toContain('[masked]');
});

test('a vault that cannot open fails the read closed: nothing is served', async () => {
  const broken = {
    read: async () => {
      throw new Error('vault down');
    },
  };
  const error = await failure(readerOf(rig, broken as never).find('plugin-a', {}));
  expect(error).toBeInstanceOf(AskUnavailableError);
});

test('an error of the read itself is not turned into "unavailable"', async () => {
  expect(await failure(readerOf(rig).find('plugin-a', { cursor: 'nope' }))).toBeInstanceOf(AskQueryError);
  expect(await failure(readerOf(rig).child('A99999' as never, 'tabs'))).toBeInstanceOf(AskNotFoundError);
});

test('a search that holds a secret finds nothing (rows are matched masked) and says nothing about the guess', async () => {
  const page = await readerOf(rig).find('plugin-a', { search: SECRET });
  expect(page.rows).toHaveLength(0);
  expect((await readerOf(rig).find('plugin-a', { search: 'Rotate' })).rows).toHaveLength(1);
});
