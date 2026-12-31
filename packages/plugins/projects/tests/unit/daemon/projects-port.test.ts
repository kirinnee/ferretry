import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { PROJECT_SETTINGS_CONFIG, type ProjectId, type ProjectSettings } from '../../../contract/index.ts';
import type { ProjectRegistry } from '../../../daemon/lib/registry.ts';
import { projectsPort } from '../../../daemon/projects-port.ts';
import { OWNERSHIP_TABLE, TABLE_HOME } from '../../../contract/testing/index.ts';

const WORK = '11111111-1111-4111-8111-111111111111' as ProjectId;
const BARE = '22222222-2222-4222-8222-222222222222' as ProjectId;
const BROKEN = '33333333-3333-4333-8333-333333333333' as ProjectId;

const settings = { browser: { homeProfile: 'work' } } as unknown as ProjectSettings;

/** Records which registry member the port called, and with what. */
const harness = (commons = new Map<string, string>(), listed?: readonly unknown[], home?: string) => {
  const calls: unknown[][] = [];
  const stub =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return Promise.resolve(ok(name));
    };
  const registry = {
    list: listed === undefined ? stub('list') : () => Promise.resolve(listed),
    find: stub('find'),
    register: stub('register'),
    remove: stub('remove'),
    setAccounts: stub('setAccounts'),
  } as unknown as ProjectRegistry;
  const config = {
    collection: (name: unknown) => {
      expect(name).toBe(PROJECT_SETTINGS_CONFIG);
      return new Map<string, ProjectSettings>([[WORK, settings]]);
    },
    fileState: (_def: unknown, name: string) => ({ state: name === BROKEN ? 'invalid' : 'absent', etag: 'e' }),
  } as unknown as KernelPorts['config'];
  return {
    calls,
    port: projectsPort(
      registry,
      config,
      async folder => commons.get(folder),
      home === undefined ? undefined : async () => home,
    ),
  };
};

describe('projectsPort', () => {
  test('list, find, register, remove and setAccounts go to the registry', async () => {
    const { calls, port } = harness();
    await port.list();
    await port.find(WORK);
    await port.register({ path: '/work' } as never);
    await port.remove(WORK);
    await port.setAccounts(WORK, ['a', 'b']);
    expect(calls).toEqual([
      ['list'],
      ['find', WORK],
      ['register', { path: '/work' }],
      ['remove', WORK],
      ['setAccounts', WORK, ['a', 'b']],
    ]);
  });

  test('ownershipOfFolder answers by the one resolver with the folder’s own Git repository, and says that repository', async () => {
    const at = '2026-12-19T09:00:00.000Z' as never;
    const make = (id: string, path: string, extra: object = {}) => ({
      id: id as ProjectId,
      name: path,
      path,
      source: 'existing-folder',
      createdAt: at,
      ...extra,
    });
    const broad = make('44444444-4444-4444-8444-444444444444', '/home/k');
    const repo = make('66666666-6666-4666-8666-666666666666', '/work/repo', {
      git: { commonDirectory: '/work/repo/.git' },
    });
    const { port } = harness(new Map([['/home/k/scratch/wt', '/work/repo/.git']]), [broad, repo]);
    const tree = await port.ownershipOfFolder('/home/k/scratch/wt');
    expect(tree.project?.id).toBe(repo.id);
    expect(tree.commonDirectory).toBe('/work/repo/.git');
    expect((await port.ownershipOfFolder('/home/k/docs')).project?.id).toBe(broad.id);
    expect((await port.ownershipOfFolder('/home/k/docs')).commonDirectory).toBeUndefined();
    expect(await port.ownershipOfFolder('/nowhere')).toEqual({ project: undefined, commonDirectory: undefined });
  });

  test('ownershipOfFolder judges the home project by the home folder it reads, and says it (Pulls reads it from here)', async () => {
    // Table line 4: a non-home scan listing only a work tree beats the home scan holding the main checkout.
    const row = OWNERSHIP_TABLE.find(each => each.line === '4');
    if (row === undefined) throw new Error('the table has a line 4');
    const commons = new Map([[row.folder, row.commonDirectory ?? '']]);
    const withHome = await harness(commons, row.projects, TABLE_HOME).port.ownershipOfFolder(row.folder);
    expect(withHome.project?.id).toBe(row.owner as never);
    expect(withHome.home).toBe(TABLE_HOME);
    // Without the home folder no project is the home project, and its main checkout wins.
    expect((await harness(commons, row.projects).port.ownershipOfFolder(row.folder)).project?.id).toBe('home' as never);
  });

  test('settings, mergeConsent and homeProfileOf read the project file through the kernel config', async () => {
    const { port } = harness();
    expect(await port.settings(WORK)).toBe(settings);
    expect(await port.settings(BARE)).toBeUndefined();
    expect(await port.mergeConsent(WORK)).toBe('always');
    expect(await port.mergeConsent(BARE)).toBe('always');
    // A first file that does not check has nothing in effect: it asks, it is never "nothing written".
    expect(await port.mergeConsent(BROKEN)).toBe('ask');
    expect(await port.homeProfileOf(WORK)).toBe('work');
    expect(await port.homeProfileOf(BARE)).toBeUndefined();
  });
});
