/**
 * THE UPDATE KEEPS EVERY FILE: a home the build before made holds, for every file that was in effect, an accepted record
 * (`state/kernel/accepted-config/<path>`) with its text and the plugin it was accepted for. This build judges a key beside its
 * word only in a text whose etag is NOT the accepted one, so a file in effect stays in effect with every value it has.
 *
 * What this proves, for EVERY kind this build declares (read from the generated registry, so a kind added tomorrow is
 * swept without being listed): a file the build before loaded gets a record from an ordinary load, with the plugin id; and a
 * fresh service over the same home (the update) keeps it in effect, holds nothing, reports nothing.
 *
 * Fake only.
 */
import { describe, expect, test } from 'bun:test';
import { acceptedConfigFile, acceptedName } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { KINDS } from './real-schema-doors.ts';
import { captureLog, HOME, manualClock } from './support.ts';

/** An empty mapping: valid for every kind whose schema has a default for everything. */
const EMPTY = '{}\n';

function open(fs: ReturnType<typeof createMemoryHostFs>) {
  return createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    defs: KINDS.map(({ plugin, def }) => ({ plugin, def })),
  });
}

describe('every declared kind keeps its record across the update', () => {
  test('a file the build before loaded has a record with its plugin; the update keeps it valid, nothing held', async () => {
    const fs = createMemoryHostFs();
    for (const kind of KINDS) fs.seed(`${HOME}/config/${kind.path}`, EMPTY);
    const before = open(fs);
    await before.reload();
    const loaded = before.status().files.filter(file => file.state === 'ok');
    // Most kinds read an empty file; the ones that need fields are not in effect in ANY build, so nothing falls out.
    expect(loaded.length).toBeGreaterThanOrEqual(10);

    const state = createStatePort({ home: HOME, pluginId: 'kernel', files: [acceptedConfigFile], fs });
    for (const file of loaded) {
      const record = await state.read(acceptedConfigFile, acceptedName(file.path));
      expect(record.ok).toBe(true);
      if (record.ok) expect(record.value).toMatchObject({ text: EMPTY, plugin: file.plugin });
    }

    // The update: a new service over the same home, with this build's rule.
    const after = open(fs);
    await after.reload();
    const kept = after.status().files;
    for (const file of loaded)
      expect(kept.find(found => found.path === file.path && found.plugin === file.plugin)?.state).toBe('ok');
    expect(after.held()).toEqual([]);
    // A kind whose empty file needs fields is not in effect in ANY build (and says so before and after); only the kept files must stay quiet.
    const keptPaths = new Set(loaded.map(file => file.path));
    expect(after.status().issues.filter(issue => issue.severity === 'error' && keptPaths.has(issue.path))).toEqual([]);
  });
});
