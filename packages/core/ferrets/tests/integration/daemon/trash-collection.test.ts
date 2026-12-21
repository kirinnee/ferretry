import { expect, test } from 'bun:test';
import { trashCollection } from '../../../daemon/adapters/trash-collection.ts';

const later = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test('one collector per work folder: a second start only runs its own done; another folder has its own', async () => {
  const log: string[] = [];
  const collection = trashCollection();
  let open!: () => void;
  const gate = new Promise<void>(resolve => (open = resolve));
  collection.start(
    '/a',
    async () => {
      log.push('collect a1');
      await gate;
    },
    async () => {
      log.push('done a1');
    },
  );
  collection.start(
    '/a',
    async () => {
      log.push('collect a2');
    },
    async () => {
      log.push('done a2');
    },
  );
  collection.start(
    '/b',
    async () => {
      log.push('collect b');
    },
    async () => {
      log.push('done b');
    },
  );
  await later();
  expect(log).toEqual(['collect a1', 'done a2', 'collect b', 'done b']);
  open();
  await collection.idle();
  expect(log).toEqual(['collect a1', 'done a2', 'collect b', 'done b', 'done a1']);
  collection.start(
    '/a',
    async () => {
      log.push('collect a3');
    },
    async () => {
      log.push('done a3');
    },
  );
  await collection.idle();
  expect(log.slice(5)).toEqual(['collect a3', 'done a3']);
});

test('a failing collector or a failing done never escapes and never blocks the next collector', async () => {
  const collection = trashCollection();
  const log: string[] = [];
  collection.start(
    '/a',
    async () => {
      throw new Error('collect failed');
    },
    async () => {
      log.push('done');
      throw new Error('close failed');
    },
  );
  collection.start(
    '/a',
    async () => {},
    async () => {
      throw new Error('refused close failed');
    },
  );
  await collection.idle();
  expect(log).toEqual(['done']);
  collection.start(
    '/a',
    async () => {
      log.push('again');
    },
    async () => {},
  );
  await collection.idle();
  expect(log).toEqual(['done', 'again']);
});
