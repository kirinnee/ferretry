import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { createMemoryHostFs } from '../../../kernel/host/state/memory-fs.ts';
import { createStatePort } from '../../../kernel/host/state/state-port.ts';
import { type OverAsked, OverAskedFiles } from '../../contract/index.ts';
import { askedStore } from '../../daemon/lib/over/asked-store.ts';

/**
 * The stored claim over the REAL state port (an in-memory disk under it): the judge's own port was only ever tested with
 * fakes, and a fake said yes where the real port refuses to write over a file it found damaged.
 */
const HOME = '/invented';
const FERRET = 'F-invented';
const FILE = `${HOME}/state/ferrets/${FERRET}/over-asked.json`;
const at = instantFromEpochMs(1_000);
const record: OverAsked = { launch: 1, over: { at, refusedAt: at } };

function world(remove?: () => Promise<void>) {
  const fs = createMemoryHostFs();
  const port = createStatePort({ home: HOME, pluginId: 'ferrets', files: [OverAskedFiles], fs });
  const state = remove === undefined ? port : { read: port.read, write: port.write, remove };
  return { fs, port, store: askedStore(state as typeof port) };
}

describe('the stored claim over the real state port', () => {
  test('should read nothing asked as none, and a written record as the record', async () => {
    const { store } = world();
    expect(await store.read(FERRET)).toEqual({ state: 'none' });
    expect(await store.write(FERRET, record)).toBe(true);
    expect(await store.read(FERRET)).toEqual({ state: 'record', record });
  });

  const damaged: ReadonlyArray<readonly [string, string]> = [
    ['no JSON', '{ broken'],
    ['no format key', '{"launch":1}'],
    ['JSON that is not the schema', '{"format":1,"launch":"one"}'],
  ];
  for (const [name, text] of damaged) {
    test(`should read a file of ${name} as damaged, refuse a plain write over it, and heal it by remove then write`, async () => {
      const { fs, store } = world();
      fs.seed(FILE, text);
      expect(await store.read(FERRET)).toEqual({ state: 'damaged' });
      // The state port refuses to write over a damaged file: this is what the fake had said yes to.
      expect(await store.write(FERRET, record)).toBe(false);
      expect(fs.snapshot().get(FILE)).toBe(text);
      expect(await store.rewriteDamaged(FERRET, record)).toBe(true);
      expect(await store.read(FERRET)).toEqual({ state: 'record', record });
    });
  }

  const untouched: ReadonlyArray<readonly [string, string]> = [
    ['a newer build (higher format)', '{"format":2,"launch":1}'],
    ['an older format (lower format)', '{"format":0,"launch":1}'],
  ];
  for (const [name, text] of untouched) {
    test(`should read a file of ${name} as unreadable and leave it byte for byte as it was`, async () => {
      const { fs, store } = world();
      fs.seed(FILE, text);
      expect(await store.read(FERRET)).toEqual({ state: 'unreadable' });
      expect(fs.snapshot().get(FILE)).toBe(text);
    });
  }

  test('should answer false, and leave a damaged file as it is, when the remove fails', async () => {
    const { fs, store } = world(async () => {
      throw new Error('invented remove failure');
    });
    fs.seed(FILE, '{ broken');
    expect(await store.rewriteDamaged(FERRET, record)).toBe(false);
    expect(fs.snapshot().get(FILE)).toBe('{ broken');
    expect(await store.read(FERRET)).toEqual({ state: 'damaged' });
  });

  test('should read a file the disk cannot give as unreadable', async () => {
    const { fs, store } = world();
    fs.seed(FILE, '{"format":1,"launch":1}');
    const broken = askedStore({
      read: async () => {
        throw new Error('invented read failure');
      },
      write: async () => {},
      remove: async () => {},
    } as never);
    expect(await broken.read(FERRET)).toEqual({ state: 'unreadable' });
    expect(await store.read(FERRET)).toEqual({ state: 'record', record: { launch: 1 } });
  });
});
