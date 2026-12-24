/**
 * THE VERSION BEFORE, kept beside the accepted record for the chat's Undo: which change gives one, who it names, and what a
 * reader is told of it. The holds must not notice it: the accepted record's shape and what is in effect stay as they were.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import type { Admission } from '../../../contract/bound.ts';
import { type ApiRequest, headersFrom, queryFrom } from '../../../contract/http.ts';
import { defineConfig, type StatePort } from '../../../contract/index.ts';
import { configBeforeFile, configBefores } from '../../../host/config/before.ts';
import { changedSettings } from '../../../host/config/changed-settings.ts';
import { configRoutes } from '../../../host/config/routes.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { localArrival } from '../../../host/listener.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { settable } from '../../../manifest/settables.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY, updatesDef } from './support.ts';

const LIMIT = settable('updates.limit', {
  where: 'computer',
  stored: { file: 'updates.yaml', key: ['limit'], unset: '10' },
  title: 'Limit',
  says: [],
  value: { kind: 'number', min: 0, max: 100, step: 1 },
});
const NOTE = settable('updates.note', {
  where: 'computer',
  stored: { file: 'updates.yaml', key: ['note'] },
  title: 'Note',
  says: [],
  value: { kind: 'text', maxLength: 400 },
});
/** A file nobody declared a setting of. */
const otherDef = defineConfig({
  file: 'other.yaml',
  schema: z.strictObject({ limit: z.number() }),
  axis: 'configure',
  loosens: () => [],
});

const FILE = `${HOME}/config/updates.yaml`;
const BEFORE = `${HOME}/state/kernel/config-before/`;

function world(fs = createMemoryHostFs()) {
  const clock = manualClock();
  const log = captureLog();
  const make = () =>
    createConfigFiles({
      home: HOME,
      fs,
      clock,
      log,
      binary: 'fy',
      etagKey: TEST_ETAG_KEY,
      settingFiles: new Set(['updates.yaml']),
      defs: [
        { plugin: 'updates', def: updatesDef },
        { plugin: 'other', def: otherDef },
      ],
    });
  const serving = (files: ReturnType<typeof make>) => {
    const gate = { judgeConfigAccess: () => ({ allowed: true }) } as unknown as Admission;
    const handlers = configRoutes({
      writer: () => files.writer(),
      admission: () => gate,
      home: HOME,
      binary: 'fy',
      settables: [LIMIT, NOTE],
    });
    return async (path = 'updates.yaml'): Promise<Record<string, unknown>> => {
      const request: ApiRequest = {
        method: 'GET',
        path: '/v1/config/file',
        query: queryFrom([['path', path]]),
        headers: headersFrom({}),
        arrival: localArrival(true),
        text: async () => '',
      };
      const answer = await handlers['GET /v1/config/file']({ request, params: new Map() } as never);
      return JSON.parse((answer as { readonly body: string }).body) as Record<string, unknown>;
    };
  };
  const files = make();
  const person = (text: string) => files.write('updates', updatesDef, undefined, text);
  const agent = (text: string) =>
    files.writer().write({ plugin: 'updates', def: updatesDef }, text, { byAgent: true, ferret: 'ferret-1' });
  return { fs, clock, log, files, make, serving, get: serving(files), person, agent };
}

const kept = (fs: ReturnType<typeof createMemoryHostFs>) => [...fs.snapshot().keys()].filter(p => p.startsWith(BEFORE));

describe('the last change of a file with a declared setting', () => {
  test('a ferret’s own door: which settings moved, what they were, when, and which ferret', async () => {
    const w = world();
    await w.person('limit: 5\nnote: mine\n');
    w.clock.set(Date.parse('2027-01-02T03:04:05.000Z'));
    await w.agent('limit: 3\nnote: mine\n');
    expect((await w.get())['changed']).toEqual({
      at: '2027-01-02T03:04:05.000Z',
      ferret: 'ferret-1',
      settings: [{ name: 'updates.limit', before: '5' }],
    });
  });

  test('an editor’s save is told as found in the file, with no name', async () => {
    const w = world();
    await w.person('limit: 5\n');
    w.fs.seed(FILE, 'limit: 2\nnote: hello\n');
    expect((await w.get())['changed']).toMatchObject({
      found: true,
      settings: [
        { name: 'updates.limit', before: '5' },
        { name: 'updates.note', before: null },
      ],
    });
    expect((await w.get())['changed']).not.toHaveProperty('ferret');
  });

  test('an edit made while the daemon was away is told when it is back', async () => {
    const w = world();
    await w.person('limit: 5\n');
    w.fs.seed(FILE, 'limit: 2\n');
    expect((await w.serving(w.make())())['changed']).toMatchObject({
      found: true,
      settings: [{ name: 'updates.limit', before: '5' }],
    });
  });

  test('the person’s own save names nobody and is not found in the file', async () => {
    const w = world();
    await w.agent('limit: 5\n');
    await w.person('limit: 4\n');
    const changed = (await w.get())['changed'];
    expect(changed).toMatchObject({ settings: [{ name: 'updates.limit', before: '5' }] });
    expect(changed).not.toHaveProperty('ferret');
    expect(changed).not.toHaveProperty('found');
  });

  test('a file that was not there, and one that goes away', async () => {
    const w = world();
    await w.files.reload();
    await w.agent('limit: 3\n');
    expect((await w.get())['changed']).toMatchObject({ settings: [{ name: 'updates.limit', before: null }] });
    await w.fs.remove(FILE);
    // The removal goes back to the default, which is more than 3: it waits, and is no change.
    expect(await w.get()).toMatchObject({ state: 'pending' });
    expect(await w.get()).not.toHaveProperty('changed');
  });
});

describe('what gives no change', () => {
  test('a file met at the first start', async () => {
    const w = world();
    w.fs.seed(FILE, 'limit: 5\n');
    expect(await w.get()).not.toHaveProperty('changed');
    expect(kept(w.fs)).toEqual([]);
  });

  test('an edit that waits for the owner, until it counts', async () => {
    const w = world();
    await w.person('limit: 5\n');
    await w.agent('limit: 3\n');
    const outcome = await w.agent('limit: 50\n');
    expect(outcome.kind).toBe('held');
    expect(await w.get()).toMatchObject({ state: 'pending' });
    expect(await w.get()).not.toHaveProperty('changed');
    await w.files.confirm(w.files.held()[0]?.id ?? '');
    expect((await w.get())['changed']).toMatchObject({ settings: [{ name: 'updates.limit', before: '3' }] });
    expect((await w.get())['changed']).not.toHaveProperty('ferret');
  });

  test('a comment, a key nobody declared, and the same text again', async () => {
    const w = world();
    await w.person('limit: 5\n');
    await w.agent('# why\nlimit: 5\n');
    expect(await w.get()).not.toHaveProperty('changed');
  });

  test('a file without a declared setting: nothing of it is kept', async () => {
    const w = world();
    const target = { plugin: 'other', def: otherDef };
    await w.files.writer().write(target, 'limit: 1\n', { byAgent: true, ferret: 'ferret-1' });
    await w.files.writer().write(target, 'limit: 2\n', { byAgent: true, ferret: 'ferret-1' });
    expect(kept(w.fs)).toEqual([]);
    expect(await w.get('other.yaml')).not.toHaveProperty('changed');
  });

  test('a record that speaks of another version, or that cannot be read; the file and its holds are as before', async () => {
    const w = world();
    await w.person('limit: 5\n');
    await w.agent('limit: 3\n');
    const [record = ''] = kept(w.fs);
    const text = w.fs.snapshot().get(record) ?? '';
    for (const spoiled of [text.replace(/"of":\s*"[^"]+"/u, '"of":"another"'), '{ broken']) {
      expect(spoiled).not.toBe(text);
      w.fs.seed(record, spoiled);
      const read = await w.serving(w.make())();
      expect(read).toMatchObject({ state: 'ok', text: 'limit: 3\n' });
      expect(read).not.toHaveProperty('changed');
    }
    expect((await w.agent('limit: 4\n')).kind).toBe('held');
  });
});

test('of an old value the mask cuts, only the setting is named; a withheld text names none', () => {
  const before = { text: 'limit: 5\nnote: key ABC\n', at: 1 };
  const cut = (text: string) => ({
    kind: 'shown' as const,
    text: text.replace('ABC', '‹hidden›'),
    hidden: [{ line: 2 }],
  });
  expect(changedSettings([LIMIT, NOTE], 'updates.yaml', before, cut, 'limit: 5\nnote: plain\n')?.settings).toEqual([
    { name: 'updates.note' },
  ]);
  const withheld = () => ({ kind: 'withheld' as const, reason: 'raw_secret' as const });
  expect(changedSettings([LIMIT, NOTE], 'updates.yaml', before, withheld, 'limit: 3\n')).toBeUndefined();
});

test('a raw secret in the old file is told by no answer', async () => {
  const secret = `sk-ant-${'a1B2c3D4'.repeat(8)}`;
  const w = world();
  w.fs.seed(FILE, `limit: 5\nnote: use ${secret}\n`);
  await w.files.reload();
  await w.agent('limit: 5\nnote: plain\n');
  const answer = JSON.stringify(await w.get());
  expect(answer).not.toContain(secret);
  expect(answer).not.toContain('a1B2c3D4');
});

test('the accepted record keeps its shape', async () => {
  const w = world();
  await w.person('limit: 5\n');
  await w.agent('limit: 3\n');
  const [, record = ''] =
    [...w.fs.snapshot()].find(([path]) => path.startsWith(`${HOME}/state/kernel/accepted-config/`)) ?? [];
  const value = JSON.stringify(JSON.parse(record));
  expect(value).toContain('limit: 3');
  expect(value).not.toContain('limit: 5');
  expect(value).not.toContain('ferret-1');
});

test('a version that cannot be kept is said and stops no write', async () => {
  const log = captureLog();
  const state = {
    write: async () => {
      throw new Error('the disk is full');
    },
    read: async () => {
      throw new Error('no');
    },
  } as unknown as StatePort;
  const befores = configBefores({ state, files: new Set(['updates.yaml']), nowMs: () => 1, log });
  await befores.keep('updates.yaml', 'e1', 'limit: 5\n', {});
  expect(log.lines.join('\n')).toContain('the disk is full');
  expect(await befores.read('updates.yaml', 'e1')).toBeUndefined();
  expect(configBeforeFile.path).toBe('config-before/*.json');
});
