import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { PROJECT_SETTINGS_CONFIG, type ProjectId, type ProjectSettings } from '../../../contract/index.ts';
import type { ProjectRegistry } from '../../../daemon/lib/registry.ts';
import { projectsPort } from '../../../daemon/projects-port.ts';

const WORK = '11111111-1111-4111-8111-111111111111' as ProjectId;
const BARE = '22222222-2222-4222-8222-222222222222' as ProjectId;

const settings = { browser: { homeProfile: 'work' } } as unknown as ProjectSettings;

/** Records which registry member the port called, and with what. */
const harness = (commons = new Map<string, string>(), listed?: readonly unknown[]) => {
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
  } as unknown as KernelPorts['config'];
  return { calls, port: projectsPort(registry, config, async folder => commons.get(folder)) };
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

  test('settings, mergeConsent and homeProfileOf read the project file through the kernel config', async () => {
    const { port } = harness();
    expect(await port.settings(WORK)).toBe(settings);
    expect(await port.settings(BARE)).toBeUndefined();
    expect(await port.mergeConsent(WORK)).toBe('ask');
    expect(await port.mergeConsent(BARE)).toBe('ask');
    expect(await port.homeProfileOf(WORK)).toBe('work');
    expect(await port.homeProfileOf(BARE)).toBeUndefined();
  });
});
