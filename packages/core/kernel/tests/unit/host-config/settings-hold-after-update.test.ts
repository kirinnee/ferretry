/**
 * THE SECOND HOLD NEVER STOPS OR ASKS FOR WHAT IS ALREADY IN USE (the flags condition settled with lizzette, 2026-12-23): Claude
 * settings with a command and launch flags, a profile with a hook layer, a
 * runtime: written before the update, each has the accepted record the build before wrote, so after the update every one is
 * in effect with no press and nothing is said. The same files WITHOUT records (the store lost) wait, one item each, like every
 * program (`program-hold-after-update.test.ts`). The home is made the way the build before leaves it.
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
const RUNTIMES = owning('runtimes');
const SETTINGS = owning('claude-code/settings');
const PROFILES = owning('profiles');

/** Made-up files, each holding what the second hold would have waited for had a ferret written it. */
const FILES: readonly (readonly [Declared, string, string, string])[] = [
  [RUNTIMES, 'runtimes/main.yaml', 'main', 'login: work\nprofile: main\nshell: dev\n'],
  [
    SETTINGS,
    'claude-code/settings/base.yaml',
    'base',
    'settings:\n  env:\n    BASE_URL: https://made-up.example/v1\n  statusLine:\n    type: command\n    command: ./made-up.sh\nflags:\n  - --some-older-flag\n  - --model\n  - opus\n',
  ],
  [PROFILES, 'profiles/main.yaml', 'main', 'contents:\n  - instructions/house\n  - hooks/guard\n'],
];

const config = (path: string): string => `${HOME}/config/${path}`;
const recordsOf = (fs: ReturnType<typeof createMemoryHostFs>): string[] =>
  [...fs.snapshot().keys()].filter(path => path.includes('/state/kernel/accepted-config/')).sort();

async function homeTheBuildBeforeLeft(withRecords: boolean) {
  const fs = createMemoryHostFs();
  const records = createStatePort({ home: HOME, pluginId: 'kernel', files: [acceptedConfigFile], fs });
  for (const [declared, path, , text] of FILES) {
    fs.seed(config(path), text);
    if (withRecords)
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

describe('files the second hold covers, in a home the build before made', () => {
  test('with their records: every one is in effect, nothing waits, nothing is said', async () => {
    const fs = await homeTheBuildBeforeLeft(true);
    const { files, log } = service(fs);
    await files.reload();

    expect(heldPaths(files)).toEqual([]);
    for (const [declared, , name] of FILES) expect(inEffect(files, declared, name)).toBeDefined();
    expect(log.lines.filter(line => line.includes('accepted record'))).toEqual([]);
  });

  test('the flags already in the file are still in effect (no press), and a LATER ferret edit of them waits', async () => {
    const fs = await homeTheBuildBeforeLeft(true);
    const { files } = service(fs);
    await files.reload();
    const effective = inEffect(files, SETTINGS, 'base') as { flags?: readonly string[] };
    expect(effective.flags).toEqual(['--some-older-flag', '--model', 'opus']);

    // A hand edit on disk afterwards (what a ferret's shell does) adds a flag: it waits, the old flags stay.
    fs.seed(config('claude-code/settings/base.yaml'), `${FILES[1]?.[3] as string}  - --another-flag\n`);
    await files.reload();
    expect(heldPaths(files)).toEqual(['claude-code/settings/base.yaml']);
    expect((inEffect(files, SETTINGS, 'base') as { flags?: readonly string[] }).flags).toEqual([
      '--some-older-flag',
      '--model',
      'opus',
    ]);
  });

  test('without records (the store lost): each waits, one item each', async () => {
    const fs = await homeTheBuildBeforeLeft(false);
    const { files } = service(fs);
    await files.reload();
    expect(heldPaths(files)).toEqual(FILES.map(([, path]) => path).sort());
    expect(recordsOf(fs)).toEqual([]);
  });
});
