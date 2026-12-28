import { expect, test } from 'bun:test';
import type { ConfigCollectionDef, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { LOGINS_CONFIG } from '../../../contract/index.ts';

/**
 * The owner's mark "allowed for automatic moves" (`allowAutoMove` in `config/logins/<id>.yaml`) through the real kernel
 * config writer and the real Logins schema and judge: turning it on loosens what the Warden may do, so it is HELD unless the
 * owner's judge lets it in (the tighter version stays in effect); turning it off applies at once and asks nobody.
 */

const HOME = '/home/fy';
const FILE = `${HOME}/config/logins/work.yaml`;
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;

async function world(text: string | undefined, initial: boolean) {
  const verdict = { owner: initial };
  const fs = state.createMemoryHostFs();
  if (text !== undefined) fs.seed(FILE, text);
  const asked: (readonly string[])[] = [];
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-17T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'logins', def: LOGINS_CONFIG }],
    judge: input => (asked.push(input.sentences), verdict.owner),
  });
  await files.reload();
  const port = files.port('logins');
  const marked = (): unknown =>
    port.collection(LOGINS_CONFIG as ConfigCollectionDef<{ readonly allowAutoMove?: boolean }>).get('work')
      ?.allowAutoMove;
  return { port, files, asked, marked, fs, verdict, state: () => port.fileState(LOGINS_CONFIG, 'work') };
}

const UNMARKED = 'harness: claude-code\n# the work login\nlabel: Work\n';
const MARKED = `${UNMARKED}allowAutoMove: true\n`;

test('an edit that is not the owner’s (false → true) is HELD: the login stays unmarked until the owner confirms it', async () => {
  const w = await world(UNMARKED, false);

  const outcome = await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: true } });

  expect(outcome.kind).toBe('held');
  // The card names the login by its OWN name: the kernel gives a collection's rule the item's name.
  if (outcome.kind === 'held') {
    expect(outcome.sentences[0]).toContain('login "work" is allowed for automatic moves');
    expect(outcome.sentences.join(' ')).not.toContain('this login');
  }
  expect(w.marked()).toBeUndefined();
  expect(w.state().state).toBe('held');
  expect(w.state().inEffect).toBe(true);
  // the file keeps its comment: only the key was edited
  expect(String(w.fs.snapshot().get(FILE))).toContain('# the work login');
});

test('the same edit made for the owner is in effect at once', async () => {
  const w = await world(UNMARKED, true);

  const outcome = await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: true } });

  expect(outcome.kind).toBe('written');
  expect(w.marked()).toBe(true);
  expect(w.asked).toHaveLength(1);
});

test('taking the mark away (true → false, or removing the key) applies at once and asks nobody', async () => {
  for (const patch of [{ allowAutoMove: false }, { allowAutoMove: undefined }]) {
    // The owner marked it (the judge lets that in), then nobody is the owner.
    const w = await world(UNMARKED, true);
    await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: true } });
    expect(w.marked()).toBe(true);
    w.verdict.owner = false;
    w.asked.length = 0;

    const outcome = await w.port.write(LOGINS_CONFIG, 'work', { patch });

    expect(outcome.kind).toBe('written');
    expect(w.marked() === true).toBe(false);
    expect(w.asked).toEqual([]);
  }
});

test('a NEW login file that carries the mark is held too: a login cannot be born allowed by someone but the owner', async () => {
  const w = await world(undefined, false);

  const outcome = await w.port.write(LOGINS_CONFIG, 'work', 'harness: claude-code\nallowAutoMove: true\n');

  expect(outcome.kind).toBe('held');
  expect(w.marked()).toBeUndefined();
});

test('a hand edit on the disk that turns it on is held as well (nobody can tell who made it)', async () => {
  const w = await world(UNMARKED, false);
  w.fs.seed(FILE, MARKED);
  await w.files.reload();

  expect(w.marked()).toBeUndefined();
  expect(w.state().state).toBe('held');
});

test('a login file that does not check is not a mark, whatever it says', async () => {
  const w = await world(UNMARKED, true);
  await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: true } });
  w.fs.seed(FILE, `${MARKED}allowAutoMove: [not, a, boolean\n`);
  await w.files.reload();

  // The kernel keeps the last good version in effect; the state says the file is broken, which Logins reads as unmarked.
  expect(w.state().state).toBe('invalid');
});

test('a hand edit and a removal are held under the login’s own name too, never "this login"', async () => {
  const w = await world(UNMARKED, false);

  w.fs.seed(FILE, MARKED);
  await w.files.reload();

  const held = w.files.status().held.flatMap(entry => entry.sentences);
  expect(held.join(' ')).toContain('login "work" is allowed for automatic moves');
  expect(held.join(' ')).not.toContain('this login');
});
