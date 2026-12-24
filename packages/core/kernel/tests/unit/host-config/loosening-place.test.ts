/**
 * WHERE A FILE STANDS (`LooseningPlace`): a def's `loosens` is told the file's own name and which other files there are, on every way a
 * file is judged. A def needs it when something is in effect that no file holds, so that a first file is a change.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig, type LooseningPlace } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, loginsDef, manualClock, TEST_ETAG_KEY } from './support.ts';

function world() {
  const seen: { name: string | undefined; logins: readonly string[] }[] = [];
  const note = (place: LooseningPlace | undefined): readonly string[] => {
    seen.push({ name: place?.name, logins: place?.names('logins') ?? ['no place'] });
    return [];
  };
  const item = defineConfig({
    collection: 'things',
    name: /^[a-z]{1,40}$/,
    schema: z.strictObject({ size: z.number().optional() }),
    axis: 'configure',
    loosens: (_before, _after, place) => note(place),
  });
  const single = defineConfig({
    file: 'single.yaml',
    schema: z.strictObject({ size: z.number().optional() }),
    axis: 'configure',
    loosens: (_before, _after, place) => note(place),
  });
  const fs = createMemoryHostFs();
  for (const id of ['amber', 'birch']) fs.seed(`${HOME}/config/logins/${id}.yaml`, 'model: x\n');
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    etagKey: TEST_ETAG_KEY,
    defs: [
      { plugin: 'things', def: item },
      { plugin: 'things', def: single },
      { plugin: 'logins', def: loginsDef },
    ],
  });
  /** What the def was told since the last ask, each answer once. */
  const told = () =>
    [...new Set(seen.splice(0).map(one => JSON.stringify(one)))].map(one => JSON.parse(one) as unknown);
  return { fs, files, port: files.port('things'), item, single, told };
}

describe('the place a file is judged at', () => {
  const both = ['amber', 'birch'];

  test('a load, a write, a patch, a set and a removal all say the name and the files of another collection', async () => {
    const w = world();
    w.fs.seed(`${HOME}/config/things/one.yaml`, 'size: 1\n');
    await w.files.reload();
    expect(w.told()).toEqual([{ name: 'one', logins: both }]);

    await w.port.write(w.item, 'two', 'size: 1\n');
    expect(w.told()).toEqual([{ name: 'two', logins: both }]);
    await w.port.write(w.item, 'two', { patch: { size: 2 } });
    expect(w.told()).toEqual([{ name: 'two', logins: both }]);
    await w.port.writeAll([
      { def: w.item, name: 'two', edit: { patch: { size: 3 } } },
      { def: w.item, name: 'one', edit: { remove: true } },
    ]);
    expect(w.told()).toEqual([
      { name: 'two', logins: both },
      { name: 'one', logins: both },
    ]);
    await w.port.remove(w.item, 'two');
    expect(w.told()).toEqual([{ name: 'two', logins: both }]);
  });

  test('a file whose removal still waits for the owner is named: what it stands for is still in effect', async () => {
    const w = world();
    w.fs.seed(`${HOME}/config/logins/amber.yaml`, 'budget: 5\n');
    await w.files.reload();
    await w.fs.remove(`${HOME}/config/logins/amber.yaml`);
    await w.files.reload();
    expect(w.files.held().map(edit => edit.path)).toEqual(['logins/amber.yaml']);
    w.told();
    w.fs.seed(`${HOME}/config/things/one.yaml`, 'size: 1\n');
    await w.files.reload();
    expect(w.told()).toEqual([{ name: 'one', logins: both }]);
  });

  test('a single file has no name, a collection nobody declares has no files, and a login that is gone is not named', async () => {
    const w = world();
    await w.files.reload();
    await w.fs.remove(`${HOME}/config/logins/birch.yaml`);
    await w.files.reload();
    await w.files.reload();
    await w.port.write(w.single, undefined, 'size: 1\n');
    expect(w.told()).toEqual([{ logins: ['amber'] }]);
  });
});
