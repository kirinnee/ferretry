import { describe, expect, test } from 'bun:test';
import type { Log, LogFields } from '../../../contract/ports.ts';
import { removeLeftoverScratch } from '../../../host/state/leftover-scratch.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { stateOpener } from '../../../host/wiring.ts';
import { definePlugin } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { allFiles, counterFile, HOME, requiredFile } from './support.ts';

const ROOT = `${HOME}/state/demo`;
const MINUTE = 60_000;
const START = 100 * MINUTE;
const DIGITS = '0123456789abcdef';
const LEFT = `.counter.json.${DIGITS}.tmp`;
const WHOLE = '{"format":2,"count":1}';

/** A plugin's folder whose files were written at the times the row gives. */
function folder(files: Readonly<Record<string, number>>) {
  let at = 0;
  const fs = createMemoryHostFs(() => at);
  for (const [name, writtenAt] of Object.entries(files)) {
    at = writtenAt;
    fs.seed(`${ROOT}/${name}`, WHOLE);
  }
  return fs;
}
const clean = (fs: ReturnType<typeof createMemoryHostFs>) =>
  removeLeftoverScratch({ root: ROOT, files: allFiles, fs, startedAtMs: START });
const names = (fs: ReturnType<typeof createMemoryHostFs>): string[] =>
  [...fs.snapshot().keys()].map(path => path.slice(ROOT.length + 1)).toSorted();

describe('what a hard stop left beside a state file', () => {
  test('goes at a start; the state file beside it is not touched', async () => {
    const fs = folder({
      'counter.json': 0,
      [LEFT]: 0,
      [`.message-token.key.${DIGITS}.tmp`]: 0,
      'message-token.key': 0,
    });
    const kept = await fs.readText(`${ROOT}/counter.json`);
    expect((await clean(fs)).toSorted()).toEqual([LEFT, `.message-token.key.${DIGITS}.tmp`]);
    expect(names(fs)).toEqual(['counter.json', 'message-token.key']);
    expect(await fs.readText(`${ROOT}/counter.json`)).toBe(kept as string);
    expect(await clean(fs)).toEqual([]);
  });

  test('stays when it is younger than ten minutes before this start: another process of ours may be writing it', async () => {
    for (const writtenAt of [START - 10 * MINUTE + 1, START, START + MINUTE]) {
      const fs = folder({ 'counter.json': 0, [LEFT]: writtenAt });
      expect(await clean(fs)).toEqual([]);
      expect(names(fs)).toContain(LEFT);
    }
    expect(await clean(folder({ 'counter.json': 0, [LEFT]: START - 10 * MINUTE }))).toEqual([LEFT]);
  });

  test('stays when the state file itself is missing: it may be all there is', async () => {
    const fs = folder({ [LEFT]: 0 });
    expect(await clean(fs)).toEqual([]);
    expect(names(fs)).toEqual([LEFT]);
  });

  test('a name our writer does not make is a person’s, however near it comes', async () => {
    const theirs = [
      '.counter.json.tmp',
      '.counter.json.old.tmp',
      `.counter.json.${DIGITS.toUpperCase()}.tmp`,
      `.counter.json.${DIGITS}0.tmp`,
      `.counter.json.${DIGITS.slice(1)}.tmp`,
      `.counter.json.${DIGITS}.tmp.bak`,
      `counter.json.${DIGITS}.tmp`,
      `.my-notes.json.${DIGITS}.tmp`,
      `cards/.one.json.${DIGITS}.tmp`,
      `kept/.counter.json.${DIGITS}.tmp`,
      `.blob.bin.${DIGITS}.tmp`,
    ];
    const fs = folder(
      Object.fromEntries(['counter.json', 'blob.bin', 'cards/one.json', ...theirs].map(name => [name, 0])),
    );
    const before = names(fs);
    expect(await clean(fs)).toEqual([]);
    expect(names(fs)).toEqual(before);
  });

  test('a folder of that name stays, with what is in it', async () => {
    const fs = folder({ 'counter.json': 0, [`${LEFT}/a-file`]: 0 });
    expect(await clean(fs)).toEqual([]);
    expect(names(fs)).toContain(`${LEFT}/a-file`);
    await expect(fs.removeFile(`${ROOT}/${LEFT}`)).rejects.toThrow('not a file');
  });
});

describe('at a start', () => {
  const manifest = definePlugin({
    id: 'demo',
    title: 'Demo',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    data: { state: [counterFile, requiredFile] },
  });
  const start = async (fs: ReturnType<typeof createMemoryHostFs>) => {
    const said: { message: string; fields?: LogFields }[] = [];
    const log: Log = {
      debug: () => {},
      info: (message, fields) => said.push(fields === undefined ? { message } : { message, fields }),
      warn: () => {},
      error: () => {},
      child: () => log,
    };
    const damage = await stateOpener(HOME, fs, fixedClock(), log)(manifest).open();
    return { said, damage };
  };

  test('the plugin’s files are open, the leftover is gone and the log names it', async () => {
    const fs = folder({ 'counter.json': 0, 'required.json': 0, [LEFT]: 0 });
    fs.seed(`${ROOT}/required.json`, '{"format":1,"count":1}');
    const { said, damage } = await start(fs);
    expect(damage).toEqual([]);
    expect(names(fs)).toEqual(['counter.json', 'required.json']);
    expect(said).toEqual([
      { message: 'removed what a hard stop left of a write', fields: { plugin: 'demo', files: LEFT } },
    ]);
  });

  test('a leftover that cannot be removed does not hold the start up', async () => {
    const fs = folder({ 'counter.json': 0, [LEFT]: 0 });
    fs.seed(`${ROOT}/required.json`, '{"format":1,"count":1}');
    const stuck = { ...fs, removeFile: async () => Promise.reject(new Error('no room')) };
    const { said, damage } = await start(stuck);
    expect(damage).toEqual([]);
    expect(said).toEqual([]);
    expect(names(fs)).toContain(LEFT);
  });
});
