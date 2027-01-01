/** Claude's own sandbox and a ferret whose Git is an account of Ferretry: what the launch's settings add, and what the ferret is told. */
import { describe, expect, test } from 'bun:test';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { RootHandle } from '@ferretry/kernel/contract';
import { writeHomeFiles } from '../../../daemon/lib/harness/home-files.ts';
import { HOME_FILES } from '../../../daemon/lib/harness/launch.ts';
import { SSH_IN_SANDBOX } from '../../../daemon/lib/harness/own-sandbox.ts';

const ACCOUNT: LaunchPart = { kind: 'pane-env', plugin: 'git-accounts', env: {}, personSshKeys: 'hidden-in-sandbox' };
const NEVER: LaunchPart = { kind: 'pane-env', plugin: 'git-accounts', env: {} };
const project = (settings: object): LaunchPart =>
  ({ kind: 'project-settings', documents: [settings], directories: [], content: false }) as unknown as LaunchPart;

/** The files a launch on this Claude writes, as the harness writes them. */
async function launch(parts: readonly LaunchPart[], version: string | undefined, own: object = {}) {
  const written = new Map<string, string>();
  const home = {
    resolve: (name: string) => ({ ok: true, value: name }),
    stat: async () => undefined,
    readText: async () => '',
    writeText: async (path: string, text: string) => void written.set(path, text),
  } as unknown as RootHandle;
  const spec = { ferret: 'f1', folder: '/work', instructions: [], parts } as unknown as LaunchSpec;
  const inputs = { permissionMode: 'skip' as const, settings: new Map([['own', { settings: own }]]), hooks: new Map() };
  await writeHomeFiles(home, { spec, inputs: inputs as never, version, fyCommand: 'fy' });
  return {
    sandbox: JSON.parse(written.get(HOME_FILES.overlay) ?? '{}').sandbox as unknown,
    settings: JSON.parse(written.get(HOME_FILES.settings) ?? '{}').sandbox as unknown,
    memory: written.get(HOME_FILES.memory) ?? '',
  };
}
const LIST = { filesystem: { denyRead: ['~/.ssh'] } };

describe('the list a launch hands to Claude’s sandbox', () => {
  test.each([
    ['2.1.281', LIST],
    ['2.1.340', LIST],
    [undefined, LIST],
    ['2.1.341', undefined],
    ['2.1.353', undefined],
    ['2.2.0', undefined],
  ] as const)('Claude %s: a ferret of an account', async (version, expected) => {
    expect((await launch([ACCOUNT], version)).sandbox).toEqual(expected);
  });
  test('a ferret that never had an account is as it was, on every Claude', async () => {
    for (const version of ['2.1.281', '2.1.353', undefined])
      for (const parts of [[], [NEVER]]) {
        const made = await launch(parts, version, { sandbox: { enabled: true } });
        expect(made.sandbox).toBeUndefined();
        expect(made.memory).not.toContain('sandbox');
      }
  });
  test('the person’s own words stay whole beside it, and no sandbox is turned on', async () => {
    const own = { sandbox: { enabled: false, filesystem: { denyRead: ['~/mine'], allowWrite: ['/tmp/x'] } } };
    const made = await launch([ACCOUNT], '2.1.340', own);
    expect(made.settings).toEqual(own.sandbox);
    expect(made.sandbox).toEqual(LIST);
  });
  test('the approved settings of a project ride in the same file: their lists stay, ours is added once', async () => {
    const theirs = { sandbox: { filesystem: { denyRead: ['./keys', '~/.ssh'], allowWrite: ['./out'] } } };
    const made = await launch([ACCOUNT, project(theirs)], '2.1.340');
    expect(made.sandbox).toEqual({ filesystem: { denyRead: ['./keys', '~/.ssh'], allowWrite: ['./out'] } });
  });
});

describe('the ferret is told', () => {
  test('where its settings, or the project’s approved ones, turn that sandbox on: once, on old and new', async () => {
    const on = { sandbox: { enabled: true } };
    for (const version of ['2.1.340', '2.1.353']) {
      expect((await launch([ACCOUNT], version, on)).memory.split(SSH_IN_SANDBOX)).toHaveLength(2);
      expect((await launch([ACCOUNT, project(on)], version, on)).memory.split(SSH_IN_SANDBOX)).toHaveLength(2);
      expect((await launch([ACCOUNT, project(on)], version)).memory).toContain(SSH_IN_SANDBOX);
    }
  });
  test('not where it is off', async () => {
    for (const own of [{}, { sandbox: {} }, { sandbox: { enabled: false } }])
      expect((await launch([ACCOUNT], '2.1.340', own)).memory).not.toContain('sandbox');
    const off = project({ sandbox: { enabled: false } });
    expect((await launch([ACCOUNT, off], '2.1.340', { sandbox: { enabled: true } })).memory).not.toContain('sandbox');
  });
});
