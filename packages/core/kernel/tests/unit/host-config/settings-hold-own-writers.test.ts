/**
 * THE OWNER'S OWN WAYS IN DO NOT WAIT, AND NONE OF THEM IS LEFT HALF DONE: an import or a change in the app writes profiles
 * and runtimes as one set and settings files one after the other. As a person each lands whole; when the phone locks before
 * the write, or the daemon stops in the middle, everything is as it was and nothing waits. And an edit the owner makes by hand that
 * is too long for a card still has a way into effect. Over the REAL declared kinds and the REAL writer.
 */
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import type { ConfigDef } from '../../../contract/index.ts';
import type { ConfigWriteAllDocument } from '../../../contract/ports.ts';
import { cannotBeAllowed } from '../../../host/config/held-for-agents.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import type { HostFs } from '../../../host/state/host-fs.ts';
import { createMemoryHostFs, type MemoryHostFs } from '../../../host/state/memory-fs.ts';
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
const RUNTIMES = owning('runtimes');
const PROFILES = owning('profiles');
const SETTINGS = owning('codex/settings');
const CLAUDE = owning('claude-code/settings');

/** `person` answers the one question asked about the caller, each time it is asked. */
function daemon(base: MemoryHostFs, person: () => boolean, fs: HostFs = base) {
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    etagKey: TEST_ETAG_KEY,
    defs: DECLARED,
    judge: () => person(),
  });
  const config = (): ReadonlyMap<string, string> =>
    new Map([...base.snapshot()].filter(([path]) => path.startsWith(`${HOME}/config/`)));
  return { files, config, runtimes: files.port(RUNTIMES.plugin) };
}
/** A person for the first `times` questions, then a phone that locked. */
const lockedAfter = (times: number): (() => boolean) => {
  let asked = 0;
  return () => {
    asked += 1;
    return asked <= times;
  };
};

const document = (declared: Declared, name: string, edit: ConfigWriteAllDocument['edit']): ConfigWriteAllDocument => ({
  def: declared.def as ConfigWriteAllDocument['def'],
  name,
  edit,
});
const IMPORT: readonly ConfigWriteAllDocument[] = [
  document(PROFILES, 'imported', 'contents:\n  - settings/imported\n  - hooks/guard\n'),
  document(RUNTIMES, 'imported', 'login: work\nprofile: imported\n'),
];
/** A machine in use: a profile and a runtime, in effect, written by the owner. */
async function inUse(): Promise<MemoryHostFs> {
  const base = createMemoryHostFs();
  const { files, runtimes } = daemon(base, () => true);
  await files.reload();
  const outcome = await runtimes.writeAll([
    document(PROFILES, 'main', 'contents:\n  - hooks/guard\n'),
    document(RUNTIMES, 'main', 'login: work\nprofile: main\n'),
  ]);
  expect(outcome.kind).toBe('written');
  return base;
}
/** The disk of a daemon that stops for good at the first `target`. */
function dyingAt(base: MemoryHostFs, target: (op: 'write' | 'remove', path: string) => boolean): HostFs {
  let dead = false;
  const step = (op: 'write' | 'remove', path: string): void => {
    dead ||= target(op, path);
    if (dead) throw new Error('the daemon stopped');
  };
  return {
    ...base,
    writeAtomic: async (path, data, mode) => {
      step('write', path);
      await base.writeAtomic(path, data, mode);
    },
    remove: async path => {
      step('remove', path);
      await base.remove(path);
    },
  };
}
const JOURNAL = `${HOME}/state/kernel/config-write-set.json`;

describe('an import of the owner', () => {
  test('runs to its end: the set and every settings file are in effect, now and after a restart', async () => {
    const base = await inUse();
    const { files, runtimes } = daemon(base, () => true);
    await files.reload();
    expect((await runtimes.writeAll(IMPORT)).kind).toBe('written');
    const settings = files.port(SETTINGS.plugin);
    for (let at = 0; at < 20; at++) {
      const text = `settings:\n  notify:\n    - ./made-up-${String(at)}.sh\n`;
      expect((await settings.writeAsCaller(SETTINGS.def as never, `imported-${String(at)}`, text)).kind).toBe(
        'written',
      );
    }
    // The owner's plain `write` (the way Claude Code's import goes) of an address, a status line and a hook is in effect like the rest.
    const own = JSON.stringify({
      settings: {
        env: { ANTHROPIC_BASE_URL: 'https://made-up.example/one' },
        statusLine: { command: './made-up.sh' },
        hooks: { Stop: [{ hooks: [{ type: 'command', command: './made-up-stop.sh' }] }] },
      },
    });
    expect((await files.port(CLAUDE.plugin).write(CLAUDE.def as never, 'imported', own)).kind).toBe('written');
    expect(files.held()).toEqual([]);

    const next = daemon(base, () => false);
    await next.files.reload();
    expect(next.files.held()).toEqual([]);
    expect(
      next.files
        .port(CLAUDE.plugin)
        .collection(CLAUDE.def as never)
        .has('imported'),
    ).toBe(true);
    expect(next.runtimes.collection(RUNTIMES.def as never).has('imported')).toBe(true);
    expect(next.files.port(SETTINGS.plugin).collection(SETTINGS.def as never).size).toBe(20);
  });

  for (const answered of [0, 1])
    test(`a phone that locked after ${String(answered)} of its files: the set says it is held and nothing of it is written`, async () => {
      const base = await inUse();
      const { files, config, runtimes } = daemon(base, lockedAfter(answered));
      await files.reload();
      const before = config();
      const outcome = await runtimes.writeAll(IMPORT);
      expect(outcome.kind).toBe('held');
      expect(outcome.kind === 'held' ? outcome.sentence : '').toContain('none of its 2 documents was written');
      expect(config()).toEqual(before);
      expect(files.held()).toEqual([]);
    });

  test('a phone that locks between two settings files: the first is in effect, the second waits whole', async () => {
    const base = await inUse();
    const { files } = daemon(base, lockedAfter(1));
    await files.reload();
    const settings = files.port(SETTINGS.plugin);
    const text = 'settings:\n  notify:\n    - ./made-up.sh\n';
    expect((await settings.writeAsCaller(SETTINGS.def as never, 'one', text)).kind).toBe('written');
    expect((await settings.writeAsCaller(SETTINGS.def as never, 'two', text)).kind).toBe('held');
    expect([...settings.collection(SETTINGS.def as never).keys()]).toEqual(['one']);
    const held = files.held();
    expect(held.map(item => item.path)).toEqual(['codex/settings/two.yaml']);
    expect(await files.confirm(held[0]?.id ?? '')).toBe(true);
    expect([...settings.collection(SETTINGS.def as never).keys()].sort()).toEqual(['one', 'two']);
  });

  const REPLACES: readonly ConfigWriteAllDocument[] = [
    ...IMPORT,
    document(RUNTIMES, 'main', { remove: true }),
    document(PROFILES, 'main', { remove: true }),
  ];
  for (const [where, target] of [
    ['between two files', (op: string, path: string) => op === 'write' && path.endsWith('runtimes/imported.yaml')],
    ['at a removal of its own', (op: string, path: string) => op === 'remove' && path.endsWith('profiles/main.yaml')],
    ['after the last file', (op: string, path: string) => op === 'remove' && path === JOURNAL],
  ] as const)
    test(`a daemon that stops ${where}: the next start has everything as before, in effect, and nothing waits`, async () => {
      const base = await inUse();
      const before = daemon(base, () => true).config();
      const dying = daemon(base, () => true, dyingAt(base, target));
      await dying.files.reload();
      await expect(dying.runtimes.writeAll(REPLACES)).rejects.toThrow('the daemon stopped');
      expect(base.snapshot().get(JOURNAL)).toBeDefined();

      const next = daemon(base, () => false);
      await next.files.reload();
      expect(next.config()).toEqual(before);
      expect(next.files.held()).toEqual([]);
      expect([...next.runtimes.collection(RUNTIMES.def as never).keys()]).toEqual(['main']);
      expect([...next.runtimes.collection(PROFILES.def as never).keys()]).toEqual(['main']);
    });
});

describe('an edit the owner makes by hand', () => {
  test('that is too long for a card has no Allow; discarded and saved in the app, the same text is in effect', async () => {
    const base = createMemoryHostFs();
    const { files } = daemon(base, () => true);
    await files.reload();
    const long = `settings:\n  notify:\n    - ./made-up.sh\n    - ${'a'.repeat(2100)}\n`;
    base.seed(`${HOME}/config/codex/settings/own.yaml`, long);
    await files.reload();
    const [held] = files.held();
    expect(held?.sentences.some(cannotBeAllowed)).toBe(true);
    expect(held?.sentences.join(' ')).toContain('discard this and add it in the app or with fy');
    expect(await files.confirm(held?.id ?? '')).toBe(false);

    expect(await files.discard(held?.id ?? '')).toBe(true);
    const saved = await files.write(SETTINGS.plugin, SETTINGS.def, 'own', long, { byPerson: true });
    expect(saved.kind).toBe('applied');
    expect(files.held()).toEqual([]);
    expect(
      files
        .port(SETTINGS.plugin)
        .collection(SETTINGS.def as never)
        .has('own'),
    ).toBe(true);
  });
});
