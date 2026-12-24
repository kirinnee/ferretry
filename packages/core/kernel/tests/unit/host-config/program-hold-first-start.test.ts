/**
 * The update never stops or asks for a program already in use. MCP servers and Claude hooks written BEFORE this build existed
 * (by the app, by hand, by a ferret) have no baseline, or a baseline from the build before: after the update they must stay in
 * effect, with no card and no line to press. The hold on programs is for what arrives AFTER the first start of this build.
 *
 * The first start of a kind takes what is on the disk as in effect, ONCE, and records that it did (a marker in the accepted store,
 * one per kind). Every case below starts from a home "made by the build before": the real declared defs, the real writer, the
 * accepted records that build left, and NO marker. A lost or unreadable record store loses the markers with it, so it adopts
 * again instead of switching every program off in silence.
 */
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import type { ConfigDef } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY } from './support.ts';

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

const BASE_MCP = 'command: tool-mcp\nargs:\n  - --safe\n';
const EDITED_MCP = 'command: tool-mcp\nargs:\n  - --safe\n  - --extra\n';
const HAND_MCP = 'command: other-mcp\n';
const BASE_HOOK = 'hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: echo done\n';
const ADOPTED = '.adopted-for-agents';

const config = (path: string): string => `${HOME}/config/${path}`;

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
    // Gate says nobody is a person: only the first start can let anything through here.
    judge: () => false,
  });
  return { files, log };
}

const inEffect = (files: ReturnType<typeof service>['files'], declared: Declared, name: string): unknown =>
  files
    .port(declared.plugin)
    .collection(declared.def as never)
    .get(name);

/**
 * A home the BUILD BEFORE made: this build's own writer puts the MCP server and the hook in as the owner does (so the accepted
 * records exist), then everything the new build adds — the markers — is taken away, as it never existed.
 */
async function olderBuildHome(
  options: { readonly keepRecords?: boolean; readonly markersToKeep?: readonly string[] } = {},
) {
  const fs = createMemoryHostFs();
  const first = service(fs);
  await first.files.reload();
  for (const [declared, name, text] of [
    [MCP, 'tool', BASE_MCP],
    [HOOKS, 'guard', BASE_HOOK],
  ] as const) {
    const result = await first.files.write(declared.plugin, declared.def, name, text, {
      confirmedLoosening: true,
      byPerson: true,
    });
    expect(result.kind).toBe('applied');
  }
  const older = createMemoryHostFs();
  for (const [path, text] of fs.snapshot()) {
    const isMarker = path.includes(ADOPTED) || path.includes(encodeURIComponent(ADOPTED));
    const isRecord = path.includes('/state/kernel/accepted-config/');
    if (isMarker && !(options.markersToKeep ?? []).some(kept => path.includes(encodeURIComponent(kept)))) continue;
    if (isRecord && !isMarker && options.keepRecords === false) continue;
    older.seed(path, text);
  }
  return older;
}

describe('the first start of this build adopts what is already there', () => {
  test('MCP servers and hooks written before the update stay in effect: nothing waits, nothing is asked', async () => {
    const fs = await olderBuildHome();
    // Written by hand while the build before ran and never loaded: no record. And one edited in the window of the update.
    fs.seed(config('mcp/hand.yaml'), HAND_MCP);
    fs.seed(config('mcp/tool.yaml'), EDITED_MCP);

    const { files, log } = service(fs);
    await files.reload();

    expect(files.status().held).toEqual([]);
    expect(inEffect(files, MCP, 'tool')).toEqual({ command: 'tool-mcp', args: ['--safe', '--extra'] });
    expect(inEffect(files, MCP, 'hand')).toEqual({ command: 'other-mcp' });
    expect(inEffect(files, HOOKS, 'guard')).toBeDefined();
    expect(
      log.lines.some(line => line.startsWith('info config: first start with the hold on programs for mcp: 2 file')),
    ).toBe(true);
  });

  test('a lost record store adopts again, once, instead of switching every program off in silence', async () => {
    const fs = await olderBuildHome({ keepRecords: false });
    fs.seed(config('mcp/hand.yaml'), HAND_MCP);

    const { files } = service(fs);
    await files.reload();

    expect(files.status().held).toEqual([]);
    expect(inEffect(files, MCP, 'tool')).toBeDefined();
    expect(inEffect(files, MCP, 'hand')).toBeDefined();
    expect(inEffect(files, HOOKS, 'guard')).toBeDefined();
  });

  test('once adopted, a file that arrives later without the owner is held as before, and the older ones stay', async () => {
    const fs = await olderBuildHome();
    const { files } = service(fs);
    await files.reload();
    expect(files.status().held).toEqual([]);

    // A ferret's shell writes a server into the folder; the watcher loads it. It waits, the old server is untouched.
    fs.seed(config('mcp/late.yaml'), HAND_MCP);
    await files.reload();

    expect(files.status().held.map(held => held.path)).toEqual(['mcp/late.yaml']);
    expect(inEffect(files, MCP, 'late')).toBeUndefined();
    expect(inEffect(files, MCP, 'tool')).toBeDefined();
    expect(inEffect(files, HOOKS, 'guard')).toBeDefined();
  });

  test('the marker holds across restarts: a second start adopts nothing new', async () => {
    const fs = await olderBuildHome();
    const first = service(fs);
    await first.files.reload();
    fs.seed(config('mcp/late.yaml'), HAND_MCP);

    const second = service(fs);
    await second.files.reload();

    expect(second.files.status().held.map(held => held.path)).toEqual(['mcp/late.yaml']);
  });

  test('each kind is adopted at its own first start: hooks already adopted do not adopt a later MCP file', async () => {
    const fs = await olderBuildHome({ markersToKeep: ['claude-code/hooks'] });
    fs.seed(config('mcp/hand.yaml'), HAND_MCP);
    fs.seed(config('claude-code/hooks/late.yaml'), BASE_HOOK);

    const { files } = service(fs);
    await files.reload();

    // MCP has no marker yet: its file is adopted. Hooks have one: the new hook file waits.
    expect(inEffect(files, MCP, 'hand')).toBeDefined();
    expect(files.status().held.map(held => held.path)).toEqual(['claude-code/hooks/late.yaml']);
  });
});
