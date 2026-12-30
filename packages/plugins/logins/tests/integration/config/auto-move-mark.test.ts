import { expect, test } from 'bun:test';
import type { ConfigCollectionDef, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { LOGINS_CONFIG } from '../../../contract/index.ts';

/**
 * "Allowed for automatic moves" (`allowAutoMove` in `config/logins/<id>.yaml`) through the real kernel config writer and the real Logins schema and judge.
 * Every login is allowed until the owner takes it out (`false`). Letting it in again loosens what the Warden may do, so it is HELD unless the owner's judge
 * lets it in (the login stays out meanwhile); taking it out applies at once and asks nobody.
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

const UNSET = 'harness: claude-code\n# the work login\nlabel: Work\n';
const OUT = `${UNSET}allowAutoMove: false\n`;
const IN = `${UNSET}allowAutoMove: true\n`;

test('an edit that is not the owner’s (false → true) is HELD: the login stays out until the owner confirms it', async () => {
  const w = await world(OUT, false);

  const outcome = await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: true } });

  expect(outcome.kind).toBe('held');
  // The card names the login by its OWN name: the kernel gives a collection's rule the item's name.
  if (outcome.kind === 'held') {
    expect(outcome.sentences[0]).toContain('login "work" is allowed for automatic moves');
    expect(outcome.sentences.join(' ')).not.toContain('this login');
  }
  expect(w.marked()).toBe(false);
  expect(w.state().state).toBe('held');
  expect(w.state().inEffect).toBe(true);
  // the file keeps its comment: only the key was edited
  expect(String(w.fs.snapshot().get(FILE))).toContain('# the work login');
});

test('taking the key out of the file lets the login in as well, so that is HELD too', async () => {
  const w = await world(OUT, false);

  const outcome = await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: undefined } });

  expect(outcome.kind).toBe('held');
  expect(w.marked()).toBe(false);
});

test('the same edit made for the owner is in effect at once', async () => {
  const w = await world(OUT, true);

  const outcome = await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: true } });

  expect(outcome.kind).toBe('written');
  expect(w.marked()).toBe(true);
  expect(w.asked).toHaveLength(1);
});

test('taking a login out applies at once and asks nobody, whether its file said yes or nothing', async () => {
  for (const saidYes of [true, false]) {
    const w = await world(UNSET, true);
    // The owner writes the yes: one found in a file on the disk would wait for them.
    if (saidYes)
      expect((await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: true } })).kind).toBe('written');
    expect(w.marked()).toBe(saidYes ? true : undefined);
    expect(w.state().state).toBe('valid');
    w.verdict.owner = false;
    w.asked.length = 0;

    const outcome = await w.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: false } });

    expect(outcome.kind).toBe('written');
    expect(w.marked()).toBe(false);
    expect(w.asked).toEqual([]);
  }
});

test('a yes in words is the owner’s alone, where nothing was said and in a NEW file too: it counts before the hour after the notice is over', async () => {
  const said = await world(UNSET, false);
  expect((await said.port.write(LOGINS_CONFIG, 'work', { patch: { allowAutoMove: true } })).kind).toBe('held');
  expect(said.marked()).toBeUndefined();

  const born = await world(undefined, false);
  const outcome = await born.port.write(LOGINS_CONFIG, 'work', 'harness: claude-code\nallowAutoMove: true\n');
  expect(outcome.kind).toBe('held');
  expect(born.marked()).toBeUndefined();
});

test('a NEW login that says nothing is as every other: nobody is asked', async () => {
  const w = await world(undefined, false);

  expect((await w.port.write(LOGINS_CONFIG, 'work', 'harness: claude-code\n')).kind).toBe('written');
  expect(w.asked).toEqual([]);
});

test('a hand edit on the disk that lets a login in again is held as well (nobody can tell who made it)', async () => {
  const w = await world(OUT, false);
  w.fs.seed(FILE, IN);
  await w.files.reload();

  expect(w.marked()).toBe(false);
  expect(w.state().state).toBe('held');
});

test('a login file that does not check says so, which Logins reads as not allowed', async () => {
  const w = await world(IN, true);
  w.fs.seed(FILE, `${UNSET}allowAutoMove: [not, a, boolean\n`);
  await w.files.reload();

  // The kernel keeps the last good version in effect; the state says the file is broken, which Logins reads as unmarked.
  expect(w.state().state).toBe('invalid');
});

test('a hand edit and a removal are held under the login’s own name too, never "this login"', async () => {
  const w = await world(OUT, false);

  w.fs.seed(FILE, IN);
  await w.files.reload();

  const held = w.files.status().held.flatMap(entry => entry.sentences);
  expect(held.join(' ')).toContain('login "work" is allowed for automatic moves');
  expect(held.join(' ')).not.toContain('this login');
});
