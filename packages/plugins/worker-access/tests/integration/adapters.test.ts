import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { heardInterrupt } from '../../cli/adapters/interrupt.ts';
import { openOutFile } from '../../cli/adapters/out-file.ts';
import { ownTerminal, wordOf } from '../../cli/adapters/own-terminal.ts';
import { AddedNames } from '../../daemon/adapters/added-names.ts';
import { asksOf } from '../../daemon/adapters/asks.ts';
import { ferretsOf } from '../../daemon/adapters/ferrets.ts';
import { paneWords } from '../../daemon/adapters/pane-words.ts';
import { HELPER, LAB, OFFICE, OTHER, WILLOW } from '../support/world.ts';

/** What this plugin says to the parts beside it: the agenda, the ferrets, the paired devices, the disk and the signals of the process. */

describe('the file the output goes to', () => {
  let root = '';
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'worker-out-'));
  });
  afterAll(async () => await rm(root, { recursive: true }));

  test('a new one is for this user alone and holds the bytes as they came', async () => {
    const path = join(root, 'new');
    const file = await openOutFile(path);
    await file.begin();
    await file.write(Uint8Array.of(0xff, 0, 1));
    await file.write(Uint8Array.of(2));
    await file.close();
    expect([...(await readFile(path))]).toEqual([0xff, 0, 1, 2]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test('what stood in it stays until a run begins, and none of it is left behind a shorter output', async () => {
    const path = join(root, 'old');
    await writeFile(path, 'what stood here before');
    const file = await openOutFile(path);
    expect(await readFile(path, 'utf8')).toBe('what stood here before');
    await file.begin();
    await file.write(Buffer.from('new'));
    await file.close();
    expect(await readFile(path, 'utf8')).toBe('new');
  });

  test('something that is no file is written to and not cut; a folder that is not there is said', async () => {
    const nowhere = await openOutFile('/dev/null');
    await nowhere.begin();
    await nowhere.write(Buffer.from('gone'));
    await nowhere.close();
    await expect(openOutFile(join(root, 'no', 'such', 'folder'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('the word of a pane', () => {
  let root = '';
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pane-words-'));
  });
  afterAll(async () => await rm(root, { recursive: true }));
  /** The one tree of files it writes, on a real disk, as its definition says. */
  const state = {
    pathOf: (_def: unknown, name = '') => join(root, name),
    write: async (def: { mode?: number }, text: unknown, name = '') =>
      await writeFile(join(root, name), String(text), { mode: def.mode }),
    remove: async (_def: unknown, name = '') => await rm(join(root, name)),
    list: async () => await readdir(root),
  };

  test('is new each time, for this user alone, and gone once it was read', async () => {
    const words = paneWords(state as never);
    const [one, two] = [await words.make(), await words.make()];
    expect(one.word).toMatch(/^[a-f0-9]{64}$/u);
    expect(two.word).not.toBe(one.word);
    expect(one.path).not.toContain(one.word);
    expect((await stat(one.path)).mode & 0o777).toBe(0o600);
    expect(await wordOf(one.path)).toBe(one.word);
    expect(await readdir(root)).toHaveLength(1);
    await expect(wordOf(one.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await words.drop(one.path);
    await words.drop(two.path);
    expect(await readdir(root)).toEqual([]);
    await words.make();
    await words.sweep();
    expect(await readdir(root)).toEqual([]);
  });

  test('a link in its place is not followed', async () => {
    const other = join(root, 'other');
    await writeFile(other, 'x'.repeat(64));
    await symlink(other, join(root, 'link'));
    await expect(wordOf(join(root, 'link'))).rejects.toMatchObject({ code: 'ELOOP' });
  });
});

test('the terminal a pane’s program stands in: every key as it is, its size, and what is printed', () => {
  const [input, output] = [new EventEmitter(), new EventEmitter()];
  const [raw, printed, typed]: [boolean[], unknown[], string[]] = [[], [], []];
  let paused = 0;
  const pause = () => {
    paused += 1;
  };
  Object.assign(input, { isTTY: true, setRawMode: (on: boolean) => raw.push(on), pause });
  Object.assign(output, { columns: 120, rows: 40, write: (bytes: unknown) => printed.push(bytes) });
  const terminal = ownTerminal(input as never, output as never);
  let sized = 0;
  terminal.onTyped(bytes => typed.push(new TextDecoder().decode(bytes)));
  terminal.onSize(() => {
    sized += 1;
  });
  terminal.raw();
  input.emit('data', Buffer.from('\u0003'));
  output.emit('resize');
  terminal.print('red');
  expect([raw, typed, sized, printed, terminal.size()]).toEqual([
    [true],
    ['\u0003'],
    1,
    ['red'],
    { cols: 120, rows: 40 },
  ]);
  terminal.close();
  expect([raw, paused]).toEqual([[true, false], 1]);
  const none = ownTerminal(Object.assign(new EventEmitter(), { pause }) as never, new EventEmitter() as never);
  none.raw();
  none.close();
  expect(none.size()).toEqual({ cols: 80, rows: 24 });
});

test('each way to end this command is heard, and nothing of it is left once nobody listens', () => {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const before = signals.map(signal => process.listenerCount(signal));
  let heard = 0;
  const deaf = heardInterrupt(() => {
    heard += 1;
  });
  // Only ours is called, the last that came: a browser another file left open hears the same signals and would end this process.
  for (const signal of signals) process.listeners(signal).at(-1)?.(signal);
  expect(heard).toBe(3);
  deaf();
  expect(signals.map(signal => process.listenerCount(signal))).toEqual(before);
});

describe('the question on the agenda', () => {
  const words = {
    ferret: WILLOW,
    title: 'Willow wants to run commands on office-box',
    why: 'For 4 hours, as the user deploy there. Willow writes: Read why the database is slow.',
    context: 'The computer: office-box, where commands run as the user deploy.',
    howToResolve: 'Say yes with the passkey for worker computers, or no.',
  };
  const agenda = () => {
    const store = new StubAsksV2Store();
    store.tellers.add('worker-access');
    const api = new StubAsksV2(store, 'worker-access');
    return { store, api, asks: asksOf(api) };
  };

  test('is open until it is closed; closed a second time changes nothing and is no error', async () => {
    const { api, asks } = agenda();
    const ask = await asks.raise({ ...words, once: 'once000000000001' });
    expect(await asks.open(ask)).toBe(true);
    await asks.close(ask, 'approved', 'You said yes.');
    expect(await asks.open(ask)).toBe(false);
    const closed = await api.show(ask as AskId);
    await asks.close(ask, 'refused', 'You said no.');
    expect(await api.show(ask as AskId)).toEqual(closed);
  });

  test('a name that is no question’s is not open, and closing it asks the agenda nothing', async () => {
    const closes: unknown[] = [];
    const asks = asksOf({ close: async (...given: unknown[]) => void closes.push(given) } as never);
    expect(await asks.open('no question')).toBe(false);
    await asks.close('no question', 'refused', 'You said no.');
    expect(closes).toEqual([]);
  });

  test('an agenda that can not be read, or refuses, takes no question away', async () => {
    const no = async () => {
      throw new Error('the agenda is not there');
    };
    const asks = asksOf({ show: no, close: no } as never);
    const ask = await agenda().asks.raise({ ...words, once: 'once000000000001' });
    expect(await asks.open(ask)).toBe(true);
    await asks.close(ask, 'refused', 'You said no.');
  });

  test('one sentence said twice reaches the ferret once', async () => {
    const { asks, store } = agenda();
    await asks.tell(WILLOW, 'The owner said yes.', 'once000000000002');
    await asks.tell(WILLOW, 'The owner said yes.', 'once000000000002');
    expect(store.told.size).toBe(1);
    await asks.tell(WILLOW, 'The owner said no.', 'once000000000003');
    expect(store.told.size).toBe(2);
  });
});

describe('the ferrets', () => {
  const over = (given: Partial<Record<keyof FerretsApi, unknown>>) => ferretsOf(given as never);
  const found = (ferret: unknown, whole?: () => Promise<boolean>) =>
    over({ get: async () => ferret, ...(whole === undefined ? {} : { rosterComplete: whole }) }).stands(WILLOW);

  test('who belongs to whom is the roster’s word, and a ferret it can not name has a plain one', async () => {
    const roster = over({
      mayTouch: (holder: string, runner: string) => holder === WILLOW && runner === HELPER,
      get: async (ferret: string) => {
        if (ferret === OTHER) throw new Error('not read');
        return ferret === WILLOW ? { name: 'willow' } : undefined;
      },
    });
    expect([roster.belongs(WILLOW, HELPER), roster.belongs(HELPER, WILLOW)]).toEqual([true, false]);
    expect(await Promise.all([WILLOW, HELPER, OTHER].map(roster.name))).toEqual(['willow', 'A ferret', 'A ferret']);
  });

  test('only an end that somebody chose is one; a crash and a roster that can not be read are none', async () => {
    const stopped = (kind: string) => ({ state: 'stopped', cause: { kind } });
    expect(await found(stopped('completed'))).toBe('chosen-end');
    expect(await found(stopped('crashed'))).toBe('here');
    expect(await found({ state: 'running' })).toBe('here');
    const unread = async () => {
      throw new Error('not read');
    };
    expect(await over({ get: unread }).stands(WILLOW)).toBe('here');
  });

  test('one that is not in the roster is gone only when the roster says it is whole', async () => {
    expect(await found(undefined, async () => true)).toBe('gone');
    expect(await found(undefined, async () => false)).toBe('here');
    expect(await found(undefined)).toBe('here');
    expect(
      await found(undefined, async () => {
        throw new Error('not read');
      }),
    ).toBe('here');
  });
});

test('the names the computers were added under: read once for many askers, kept when a later read fails, and a new one is told of', async () => {
  const devices = [{ id: OFFICE, name: 'office-box' }];
  const seen = { reads: 0, learned: 0, warned: [] as string[], fails: false };
  const names = new AddedNames(
    async () => {
      seen.reads += 1;
      if (seen.fails) throw new Error('the disk is gone');
      return devices as never;
    },
    {
      learned: () => {
        seen.learned += 1;
      },
      warn: line => seen.warned.push(line),
    },
  );
  await Promise.all([names.read(), names.read()]);
  expect([seen.reads, names.of(OFFICE)]).toEqual([1, 'office-box']);
  devices.push({ id: LAB, name: 'lab-box' });
  // Not known yet: it is no computer of ours at this moment, and the pages hear of it once it is.
  expect(names.of(LAB)).toBeUndefined();
  await names.read();
  expect([seen.learned, names.of(LAB)]).toEqual([1, 'lab-box']);
  seen.fails = true;
  await names.read();
  expect(seen.warned).toEqual(['the names of the paired computers could not be read: Error: the disk is gone']);
  expect(names.of(OFFICE)).toBe('office-box');
});
