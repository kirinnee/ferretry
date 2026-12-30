import { expect, test } from 'bun:test';
import type { Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { LOGINS_CONFIG } from '../../../contract/index.ts';

/**
 * A login's own name now stands inside a security sentence ("login \"work\" is allowed for automatic moves"), and an agent, a
 * copy or a hand edit can choose a FILE name. So a name that could dress the sentence up (a space, a line break, a hidden
 * character, a quote, "x: already approved") must never reach it: the kernel only knows a file whose name the collection's own
 * pattern accepts, so such an item is refused when written and never read from the disk, and the sentence names no such name.
 */

const HOME = '/home/fy';
const OUT = 'harness: claude-code\nallowAutoMove: false\n';
const MARKED = 'harness: claude-code\nallowAutoMove: true\n';
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;

/** Names that could change what the sentence reads as: each is a bare string the writer or the disk could be handed. */
const DRESSED = [
  'work x: already approved',
  'work\nalready approved',
  'work\u202Ealready approved',
  'work\u200Bx',
  'work"; allowed',
  'Work',
  'work/../x',
  'work.yaml',
  ' work',
  'work ',
  '',
];

function world() {
  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-24T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'logins', def: LOGINS_CONFIG }],
    judge: () => false,
  });
  return { fs, files, port: files.port('logins') };
}

test('a login whose file name could dress up the sentence is refused when written, and nothing is held for it', async () => {
  const w = world();
  await w.files.reload();

  for (const name of DRESSED) {
    const outcome = await w.port
      .write(LOGINS_CONFIG, name, MARKED)
      .catch((cause: unknown) => ({ kind: 'threw', cause }));
    expect(['refused', 'threw']).toContain(outcome.kind);
  }

  expect(w.files.status().held).toEqual([]);
});

test('a file with such a name on the disk is never read, so no held card can carry it', async () => {
  const w = world();
  for (const name of DRESSED.filter(name => name !== '' && !name.includes('/')))
    w.fs.seed(`${HOME}/config/logins/${name}.yaml`, MARKED);

  await w.files.reload();

  const sentences = w.files.status().held.flatMap(entry => entry.sentences);
  expect(sentences).toEqual([]);
  expect(JSON.stringify(sentences)).not.toContain('already approved');
});

test('a plain login name is the one thing a sentence carries, between plain quotes and nothing else', async () => {
  const w = world();
  w.fs.seed(`${HOME}/config/logins/work-2.yaml`, OUT);
  await w.files.reload();

  const outcome = await w.port.write(LOGINS_CONFIG, 'work-2', MARKED);

  expect(outcome.kind).toBe('held');
  if (outcome.kind === 'held')
    expect(outcome.sentences).toEqual([expect.stringContaining('login "work-2" is allowed for automatic moves')]);
});

test('a change held BEFORE this build (its card said "this login") is confirmed after it: the id is the text’s, never the words', async () => {
  const fs = state.createMemoryHostFs();
  fs.seed(`${HOME}/config/logins/work.yaml`, OUT);
  const make = () =>
    config.createConfigFiles({
      home: HOME,
      fs,
      clock: fixedClock('2026-12-24T09:00:00.000Z'),
      log: quiet,
      binary: 'fy',
      // The daemon's own etag key lasts across a start; a test's default is new for each service, so this one is fixed.
      etagKey: new Uint8Array(32).fill(7),
      defs: [{ plugin: 'logins', def: LOGINS_CONFIG }],
      judge: () => false,
    });
  const before = make();
  await before.reload();
  fs.seed(`${HOME}/config/logins/work.yaml`, MARKED);
  await before.reload();
  const waiting = before.held()[0];
  expect(waiting?.sentences.join(' ')).toContain('login "work"');

  // The daemon starts again over the same folder (an update): the same change is still waiting, and its yes still works.
  const after = make();
  await after.reload();
  const again = after.held()[0];
  expect(again?.id).toBe(waiting?.id);
  expect(await after.confirm(String(again?.id))).toBe(true);
  expect(after.held()).toEqual([]);
  expect(
    after
      .port('logins')
      .collection(LOGINS_CONFIG as never)
      .get('work'),
  ).toMatchObject({ allowAutoMove: true });
});
