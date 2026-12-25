/**
 * AN UPDATE NEVER STOPS OR ASKS FOR A PROGRAM ALREADY IN USE, and there is no rule for it: the build before wrote an accepted
 * record {etag, text} for EVERY file it had in effect, at every load, whoever wrote the file (the app, a hand edit, a
 * ferret's shell) and however long ago, so after the update every program in use still has a record with its own etag and is
 * in effect with no press. What has NO record (written while no daemon ran, or the records are gone) is judged as new and WAITS
 * for the owner, with its sentence. A record that is damaged reads as no record, never as a new home, and a load that decides
 * nothing is accepted writes no snapshot.
 *
 * Every case starts from a home made as the build before leaves it: the files, and the records, written the way that build
 * wrote them (this build's own writer is not used, because it would hold the hand-written ones). The same is proven against
 * the real code of that build in the pull request text.
 */
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { acceptedConfigFile, acceptedName, type ConfigDef } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY, testEtag } from './support.ts';

const ROOT = resolve(import.meta.dir, '../../../../../..');

interface Declared {
  readonly plugin: string;
  readonly def: ConfigDef;
}

const { loaded } = await loadManifests(loadWorkspace(ROOT));
const DECLARED: readonly Declared[] = loaded.flatMap(({ manifest }) =>
  ((manifest as { readonly data?: { readonly config?: readonly ConfigDef[] } }).data?.config ?? []).map(def => ({
    plugin: manifest.id,
    def,
  })),
);
const owning = (collection: string): Declared => {
  const found = DECLARED.find(({ def }) => def.shape === 'collection' && def.collection === collection);
  if (found === undefined) throw new Error(`no declared collection ${collection}`);
  return found;
};
const MCP = owning('mcp');
const HOOKS = owning('claude-code/hooks');

const APP_MCP = 'command: tool-mcp\nargs:\n  - --safe\n';
const HAND_MCP = 'command: other-mcp\n';
const FERRET_MCP = 'command: ferret-mcp\n';
const BASE_HOOK = 'hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: echo done\n';

const FILES: readonly (readonly [Declared, string, string, string])[] = [
  [MCP, 'mcp/app.yaml', 'app', APP_MCP],
  [MCP, 'mcp/hand.yaml', 'hand', HAND_MCP],
  [MCP, 'mcp/ferret.yaml', 'ferret', FERRET_MCP],
  [HOOKS, 'claude-code/hooks/guard.yaml', 'guard', BASE_HOOK],
];

const config = (path: string): string => `${HOME}/config/${path}`;
const recordsOf = (fs: ReturnType<typeof createMemoryHostFs>): string[] =>
  [...fs.snapshot().keys()].filter(path => path.includes('/state/kernel/accepted-config/')).sort();

/** A home as the build before leaves it: every file on the disk, and an accepted record for each. */
async function homeTheBuildBeforeLeft() {
  const fs = createMemoryHostFs();
  const records = createStatePort({ home: HOME, pluginId: 'kernel', files: [acceptedConfigFile], fs });
  for (const [declared, path, , text] of FILES) {
    fs.seed(config(path), text);
    await records.write(
      acceptedConfigFile,
      { etag: testEtag(text), text, plugin: declared.plugin },
      acceptedName(path),
    );
  }
  return fs;
}

function service(fs: ReturnType<typeof createMemoryHostFs>) {
  const log = captureLog();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log,
    binary: 'fy',
    etagKey: TEST_ETAG_KEY,
    defs: DECLARED,
    // Gate says nobody is a person: nothing here gets in by a person's yes.
    judge: () => false,
  });
  return { files, log };
}

const inEffect = (files: ReturnType<typeof service>['files'], declared: Declared, name: string): unknown =>
  files
    .port(declared.plugin)
    .collection(declared.def as never)
    .get(name);
const heldPaths = (files: ReturnType<typeof service>['files']): string[] =>
  files
    .status()
    .held.map(held => held.path)
    .sort();
const ALL = FILES.map(([, path]) => path).sort();

describe('a home the build before made, started by this build', () => {
  test('every program in use stays in effect: nothing waits, nothing is asked, nothing is said', async () => {
    const fs = await homeTheBuildBeforeLeft();
    const before = recordsOf(fs);

    const { files, log } = service(fs);
    await files.reload();

    expect(heldPaths(files)).toEqual([]);
    for (const [declared, , name] of FILES) expect(inEffect(files, declared, name)).toBeDefined();
    expect(log.lines.filter(line => line.includes('accepted record'))).toEqual([]);
    expect(recordsOf(fs)).toEqual(before);
  });

  test('a file written while no daemon ran has no record: it waits, the others stay, and the log names it', async () => {
    const fs = await homeTheBuildBeforeLeft();
    fs.seed(config('mcp/late.yaml'), HAND_MCP);

    const { files, log } = service(fs);
    await files.reload();

    expect(heldPaths(files)).toEqual(['mcp/late.yaml']);
    expect(inEffect(files, MCP, 'late')).toBeUndefined();
    expect(inEffect(files, MCP, 'app')).toBeDefined();
    expect(log.lines.some(line => line.includes('mcp/late.yaml') && line.includes('wait for the owner'))).toBe(true);
  });

  test('the accepted store DELETED: every program waits, shown with its sentence, none is in effect, and no snapshot is made', async () => {
    const fs = await homeTheBuildBeforeLeft();
    for (const path of recordsOf(fs)) await fs.remove(path);

    const { files, log } = service(fs);
    await files.reload();

    expect(heldPaths(files)).toEqual(ALL);
    for (const [declared, , name] of FILES) expect(inEffect(files, declared, name)).toBeUndefined();
    expect(recordsOf(fs)).toEqual([]);
    expect(log.lines.some(line => line.includes('3 file(s) for mcp'))).toBe(true);
    // A second start of the same thing says it just as clearly and still holds everything.
    const again = service(fs);
    await again.files.reload();
    expect(heldPaths(again.files)).toEqual(ALL);
  });

  test('the accepted store DAMAGED: every program waits, and a damaged record is not a new home', async () => {
    const fs = await homeTheBuildBeforeLeft();
    for (const path of recordsOf(fs)) fs.seed(path, '{ not json');
    const garbage = [...fs.snapshot()].filter(([path]) => path.includes('/accepted-config/'));

    const { files } = service(fs);
    await files.reload();

    expect(heldPaths(files)).toEqual(ALL);
    for (const [declared, , name] of FILES) expect(inEffect(files, declared, name)).toBeUndefined();
    // Nothing was accepted on the way: the damaged records are as they were.
    expect([...fs.snapshot()].filter(([path]) => path.includes('/accepted-config/'))).toEqual(garbage);
  });

  test('ONE record deleted: only that file waits; the rest stay in effect', async () => {
    const fs = await homeTheBuildBeforeLeft();
    await fs.remove(recordsOf(fs).find(path => path.includes('hand')) as string);

    const { files } = service(fs);
    await files.reload();

    expect(heldPaths(files)).toEqual(['mcp/hand.yaml']);
    expect(inEffect(files, MCP, 'hand')).toBeUndefined();
    expect(inEffect(files, MCP, 'app')).toBeDefined();
    expect(inEffect(files, MCP, 'ferret')).toBeDefined();
    expect(inEffect(files, HOOKS, 'guard')).toBeDefined();
  });

  test('ONE record damaged: only that file waits', async () => {
    const fs = await homeTheBuildBeforeLeft();
    fs.seed(recordsOf(fs).find(path => path.includes('ferret')) as string, 'xx');

    const { files } = service(fs);
    await files.reload();

    expect(heldPaths(files)).toEqual(['mcp/ferret.yaml']);
    expect(inEffect(files, MCP, 'app')).toBeDefined();
  });

  test('a file edited by hand after the update, with its record there, waits as any edit does', async () => {
    const fs = await homeTheBuildBeforeLeft();
    const first = service(fs);
    await first.files.reload();
    fs.seed(config('mcp/hand.yaml'), 'command: swapped-mcp\n');
    await first.files.reload();

    expect(heldPaths(first.files)).toEqual(['mcp/hand.yaml']);
    expect(inEffect(first.files, MCP, 'hand')).toEqual({ command: 'other-mcp' });
  });
});
