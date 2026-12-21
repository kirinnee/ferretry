import { expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { Redaction, StatePort } from '@ferretry/kernel/contract';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { realClock } from '../support/clock.ts';

test('stopping while a missing salt is read cannot persist its replacement without a durable pairing gap', async () => {
  const read = Promise.withResolvers<{ ok: false }>();
  const entered = Promise.withResolvers<void>();
  const appended: unknown[] = [];
  const salts: unknown[] = [];
  const state = {
    read: async () => {
      entered.resolve();
      return await read.promise;
    },
    list: async () => ['oak.session'],
    stat: async () => ({ modifiedMs: 1 }),
    append: async (_def: unknown, entry: unknown) => {
      appended.push(entry);
    },
    write: async (_def: unknown, value: unknown) => {
      salts.push(value);
    },
  } as unknown as StatePort;
  const plain: Redaction = { read: async fn => await fn({ text: (text: string) => text } as never) };
  const files = new TranscriptFiles(realClock, state, plain);
  const starting = files.toolIds(ferretId('oak'));
  await entered.promise;
  files.stop();
  read.resolve({ ok: false });
  await expect(starting).rejects.toThrow();
  expect(appended).toEqual([]);
  expect(salts).toEqual([]);
});
