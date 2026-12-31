import { describe, expect, test } from 'bun:test';
import { owner, testHost } from '@ferretry/kernel/testing';
import {
  homeProfileOf,
  PROJECT_SETTINGS_CONFIG,
  PROJECT_SETTINGS_NAME,
  type ProjectId,
  type ProjectInfo,
  ProjectsPort,
  ProjectSettingsSchema,
  projectSettingsPath,
} from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import { fakeMachine } from '../../unit/daemon/support.ts';

const ALPHA = '11111111-1111-4111-8111-111111111111';
const BETA = '22222222-2222-4222-8222-222222222222';
const project = (id: string, path: string): ProjectInfo => ({
  id: id as ProjectInfo['id'],
  name: path.slice(1),
  path,
  source: 'existing-folder',
  createdAt: '2026-12-12T09:00:00.000Z' as ProjectInfo['createdAt'],
});

/** Two registered projects, each with a settings file already on disk (the host's seeded config). */
const start = async (config: Record<string, unknown>) => {
  const host = await testHost({
    plugins: [implementProjects(fakeMachine(['/work/alpha', '/work/beta']))],
    config: { projects: config },
  });
  host
    .state('projects')
    .files.set(
      'projects.json',
      JSON.stringify({ format: 1, projects: [project(ALPHA, '/work/alpha'), project(BETA, '/work/beta')] }),
    );
  return host;
};

describe('config/projects/<project-id>.yaml', () => {
  test('is declared as a collection of this plugin, named by project id, and nothing in it is a loosening', () => {
    expect(PROJECT_SETTINGS_CONFIG).toMatchObject({ shape: 'collection', collection: 'projects', axis: 'configure' });
    expect(PROJECT_SETTINGS_CONFIG.loosens(undefined, { defaults: { runtime: 'claude-opus' } })).toEqual([]);
    expect(PROJECT_SETTINGS_CONFIG.loosens({ defaults: { runtime: 'a' } }, {})).toEqual([]);
    expect(projectSettingsPath('11111111-1111-4111-8111-111111111111')).toBe(
      'projects/11111111-1111-4111-8111-111111111111.yaml',
    );
  });
  test('removing a project removes its settings file, and only its own', async () => {
    const host = await start({
      [ALPHA]: { defaults: { runtime: 'claude-opus' } },
      [BETA]: { setup: { completedAt: '2026-12-12T09:00:00.000Z' } },
    });

    const removed = await host.request('DELETE', `/v1/projects/${ALPHA}`, { as: owner() });

    expect(removed.status).toBe(200);
    const moved = host.configChanges.filter(change => change.plugin === 'projects');
    expect(moved.map(change => [change.path, change.state])).toContainEqual([projectSettingsPath(ALPHA), 'absent']);
    expect(moved.some(change => change.path === projectSettingsPath(BETA) && change.state === 'absent')).toBe(false);
    expect(
      (await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>().map(each => each.id),
    ).toEqual([BETA as ProjectInfo['id']]);
  });
  test('removing a project that never had a settings file still removes it', async () => {
    const host = await start({});
    expect((await host.request('DELETE', `/v1/projects/${ALPHA}`, { as: owner() })).status).toBe(200);
    expect((await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>()).toHaveLength(1);
  });
  test('the schema is closed and its name is a project id', () => {
    expect(ProjectSettingsSchema.safeParse({}).success).toBe(true);
    expect(
      ProjectSettingsSchema.safeParse({
        defaults: { runtime: 'claude-opus' },
        setup: { completedAt: '2026-12-12T09:00:00.000Z' },
      }).success,
    ).toBe(true);
    for (const bad of [
      { defaults: { runtime: '' } },
      { defaults: { runtime: ' padded ' } },
      { defaults: { runtime: 'x', extra: 1 } },
      { setup: { completedAt: 'yesterday' } },
      { permissions: 'skip' },
    ])
      expect(ProjectSettingsSchema.safeParse(bad).success).toBe(false);
    expect(PROJECT_SETTINGS_NAME.test('11111111-1111-4111-8111-111111111111')).toBe(true);
    for (const bad of [
      'unfiled',
      'alpha',
      '11111111-1111-4111-8111-11111111111',
      '../x',
      '11111111-1111-4111-8111-111111111111.yaml',
    ])
      expect(PROJECT_SETTINGS_NAME.test(bad)).toBe(false);
  });
});

describe('browser.secure (secure browsing by default)', () => {
  test('turning it on widens nothing; turning it off, or removing it, is held for the owner', () => {
    const loosens = PROJECT_SETTINGS_CONFIG.loosens;
    expect(loosens(undefined, { browser: { secure: true } })).toEqual([]);
    expect(loosens({ browser: { secure: false } }, { browser: { secure: true } })).toEqual([]);
    expect(loosens({ browser: { secure: true } }, { browser: { secure: true }, setup: {} })).toEqual([]);
    expect(loosens({ browser: { secure: true } }, { browser: { secure: false } })).toHaveLength(1);
    expect(loosens({ browser: { secure: true } }, { browser: {} })).toHaveLength(1);
    expect(loosens({ browser: { secure: true } }, undefined)).toHaveLength(1);
    expect(loosens(undefined, { browser: { secure: false } })).toEqual([]);
  });
  test('the schema takes a boolean and nothing else', () => {
    expect(ProjectSettingsSchema.safeParse({ browser: { secure: true } }).success).toBe(true);
    for (const bad of [{ browser: { secure: 'yes' } }, { browser: { secure: true, x: 1 } }, { browser: true }])
      expect(ProjectSettingsSchema.safeParse(bad).success).toBe(false);
  });
});

describe('consent.merge (owner, Q4: may a ferret merge here)', () => {
  test('every rise in merge permission is held for the owner, including removing never', () => {
    const loosens = PROJECT_SETTINGS_CONFIG.loosens;
    // Nothing written reads as always, so saying always widens nothing, and taking an explicit ask away does.
    expect(loosens(undefined, { consent: { merge: 'always' } })).toEqual([]);
    expect(loosens({ consent: { merge: 'ask' } }, undefined)).toHaveLength(1);
    expect(loosens({ consent: { merge: 'ask' } }, { consent: { merge: 'always' } })).toHaveLength(1);
    expect(loosens({ consent: { merge: 'never' } }, { consent: { merge: 'always' } })).toHaveLength(1);
    expect(loosens({ consent: { merge: 'never' } }, { consent: { merge: 'ask' } })).toHaveLength(1);
    expect(loosens({ consent: { merge: 'never' } }, undefined)).toHaveLength(1);
    expect(
      loosens(
        { defaults: { runtime: 'a' }, consent: { merge: 'ask' } },
        { defaults: { runtime: 'a' }, consent: { merge: 'always' } },
      ),
    ).toHaveLength(1);
    // Staying at `always`, or moving to a narrower value, or never saying, widens nothing.
    expect(loosens({ consent: { merge: 'always' } }, { consent: { merge: 'always' }, setup: {} })).toEqual([]);
    expect(loosens({ consent: { merge: 'always' } }, { consent: { merge: 'ask' } })).toEqual([]);
    expect(loosens({ consent: { merge: 'always' } }, { consent: { merge: 'never' } })).toEqual([]);
    expect(loosens({ consent: { merge: 'always' } }, undefined)).toEqual([]);
    expect(loosens(undefined, { consent: { merge: 'never' } })).toEqual([]);
    expect(loosens(undefined, { consent: {} })).toEqual([]);
  });
  test('the home profile is read through the port, is not a loosening, and is a plain name', async () => {
    const host = await start({ [ALPHA]: { browser: { homeProfile: 'work' } }, [BETA]: { defaults: { runtime: 'x' } } });
    const projects = host.provided(ProjectsPort);
    expect(await projects.homeProfileOf(ALPHA as ProjectId)).toBe('work');
    expect(await projects.homeProfileOf(BETA as ProjectId)).toBeUndefined();
    expect(await projects.homeProfileOf('33333333-3333-4333-8333-333333333333' as ProjectId)).toBeUndefined();
    expect(PROJECT_SETTINGS_CONFIG.loosens(undefined, { browser: { homeProfile: 'work' } })).toEqual([]);
    expect(PROJECT_SETTINGS_CONFIG.loosens({ browser: { homeProfile: 'work' } }, {})).toEqual([]);
    for (const bad of [
      { homeProfile: '' },
      { homeProfile: ' work' },
      { homeProfile: 'a\nb' },
      { homeProfile: 'x'.repeat(129) },
      { x: 1 },
    ])
      expect(ProjectSettingsSchema.safeParse({ browser: bad }).success).toBe(false);
    expect(homeProfileOf({ browser: { homeProfile: 'work' } })).toBe('work');
    expect(homeProfileOf(undefined)).toBeUndefined();
  });
  test('the schema takes ask, always and never and nothing else', () => {
    for (const merge of ['ask', 'always', 'never'])
      expect(ProjectSettingsSchema.safeParse({ consent: { merge } }).success).toBe(true);
    for (const bad of [
      { consent: { merge: 'yes' } },
      { consent: { merge: true } },
      { consent: { merge: 'ask', x: 1 } },
      { consent: 'always' },
    ])
      expect(ProjectSettingsSchema.safeParse(bad).success).toBe(false);
  });
  test('the port says what each project’s file says, and `always` (nothing written: the lead decides) for a project with none or one nobody knows', async () => {
    const host = await start({ [ALPHA]: { consent: { merge: 'never' } }, [BETA]: { consent: { merge: 'always' } } });
    const projects = host.provided(ProjectsPort);
    expect(await projects.mergeConsent(ALPHA as ProjectId)).toBe('never');
    expect(await projects.mergeConsent(BETA as ProjectId)).toBe('always');
    expect(await projects.mergeConsent('33333333-3333-4333-8333-333333333333' as ProjectId)).toBe('always');
    const bare = await start({ [ALPHA]: { defaults: { runtime: 'x' } } });
    expect(await bare.provided(ProjectsPort).mergeConsent(ALPHA as ProjectId)).toBe('always');
  });
});
