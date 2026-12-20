import { describe, expect, test } from 'bun:test';
import { type AddedManifest, checkAddedManifest, type ManifestVerdict } from '../../daemon/lib/manifest.ts';
import { pluginYaml } from '../../daemon/lib/plugin-yaml.ts';

const base = {
  id: 'standup',
  title: 'Standup',
  version: '1.2.0',
  api: 5,
  core: false,
  kinds: ['command'],
  author: 'a person',
  describe: 'Says hello.',
  whatChanged: 'Added a route.',
  actions: { routes: [{ key: 'GET /v1/standup/today', method: 'GET', path: '/v1/standup/today' }] },
};
const check = (
  overrides: Readonly<Record<string, unknown>> = {},
  context: Partial<Parameters<typeof checkAddedManifest>[1]> = {},
): ManifestVerdict =>
  checkAddedManifest(
    { ...base, ...overrides },
    {
      folderId: 'standup',
      inTreeIds: new Set(['board', 'agenda']),
      reservedSegments: new Set(['pair', 'sessions']),
      hasApprovedVersion: false,
      ...context,
    },
  );
const problems = (verdict: ManifestVerdict): readonly string[] => (verdict.ok ? [] : verdict.problems);

describe('an added manifest', () => {
  test('keeps approved jobs and concrete OS limits with the same version', () => {
    const verdict = check({
      jobs: [{ id: 'refresh', everyMs: 60_000 }],
      osLimits: true,
      limits: { memoryMiB: 128, folders: [{ path: '/srv/standup', write: false }] },
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) throw new Error(verdict.problems.join('\n'));
    expect(verdict.manifest.daemonHooks?.jobs).toEqual([{ id: 'refresh', everyMs: 60_000 }]);
    expect(verdict.manifest.limits).toEqual({ memoryMiB: 128, folders: [{ path: '/srv/standup', write: false }] });
    expect(verdict.manifest.hookPoints).toContain('job refresh every 60000 ms');
    expect(verdict.manifest.hookPoints).toContain('OS limits: 128 MiB; extra folders: 1 (manifest.ts)');
    expect(problems(check({ jobs: [{ id: 'refresh', everyMs: 0 }] })).length).toBeGreaterThan(0);
  });
  test('a good one is accepted, with its hook points named', () => {
    const verdict = check({
      programs: ['grafana-cli'],
      osLimits: true,
      actions: {
        routes: [{ key: 'GET /v1/standup/today', method: 'GET', path: '/v1/standup/today' }],
        cli: [{ verb: 'x-standup today', summary: 'Read today' }],
        agentTools: [{ name: 'standup_today', summary: 'Read today' }],
      },
      ui: {
        panels: [{ slot: 'main', id: 'p', order: 1 }],
        screens: [{ id: 's', path: 'standup' }],
        settings: [{ id: 't', label: 'Standup', order: 1 }],
        renderers: [{ kind: 'ask', key: 'ask:standup' }],
        layouts: [{ id: 'wide' }],
        themes: [{ id: 'dusk' }],
      },
    });
    expect(verdict.ok).toBe(true);
    const manifest = (verdict as { manifest: AddedManifest }).manifest;
    expect(manifest.osLimits).toBe(true);
    expect(manifest.programs).toEqual(['grafana-cli']);
    expect(manifest.hookPoints).toEqual([
      'route GET /v1/standup/today',
      'fy x-standup today',
      'ferret tool standup_today',
      'panel in main',
      'screen standup',
      'settings tab Standup',
      'renderer ask:standup',
      'layout wide',
      'theme dusk',
      'starts program grafana-cli',
      'OS limits: 512 MiB; extra folders: 0 (manifest.ts)',
    ]);
  });

  test('defaults: osLimits is off, programs are none, a first version needs no whatChanged', () => {
    const { whatChanged: _unused, ...withoutNote } = base;
    const verdict = checkAddedManifest(withoutNote, {
      folderId: 'standup',
      inTreeIds: new Set(),
      reservedSegments: new Set(),
      hasApprovedVersion: false,
    });
    expect(verdict.ok).toBe(true);
    const manifest = (verdict as { manifest: AddedManifest }).manifest;
    expect(manifest.osLimits).toBe(false);
    expect(manifest.programs).toEqual([]);
    expect(manifest.whatChanged).toBeUndefined();
  });

  test('it must be an object that exports the plugin', () => {
    expect(
      problems(
        checkAddedManifest(undefined, {
          folderId: 'x',
          inTreeIds: new Set(),
          reservedSegments: new Set(),
          hasApprovedVersion: false,
        }),
      )[0],
    ).toContain('must export');
    expect(
      problems(
        checkAddedManifest([], {
          folderId: 'x',
          inTreeIds: new Set(),
          reservedSegments: new Set(),
          hasApprovedVersion: false,
        }),
      )[0],
    ).toContain('must export');
  });

  test('REJECTS an id that clashes with an in-tree plugin', () => {
    expect(problems(check({ id: 'board' }, { folderId: 'board' })).join()).toContain(
      'belongs to a plugin built into Ferretry',
    );
  });

  test('REJECTS an id that is a core or security-path plugin, even one the build does not list', () => {
    for (const id of ['gate', 'access', 'connections', 'catalogs', 'kernel'])
      expect(problems(check({ id }, { folderId: id, inTreeIds: new Set() })).join()).toContain(
        'belongs to a plugin built into Ferretry',
      );
  });

  test('REJECTS a core claim and the kinds only core and security-path plugins have', () => {
    expect(problems(check({ core: true })).join()).toContain('cannot be core');
    for (const kind of ['carrier', 'session-mode', 'credential-provider', 'login'])
      expect(problems(check({ kinds: [kind] })).join()).toContain(`kind "${kind}"`);
  });

  test('REJECTS a route outside /v1/<id>/', () => {
    const outside = check({
      actions: { routes: [{ key: 'GET /v1/board/cards', method: 'GET', path: '/v1/board/cards' }] },
    });
    expect(problems(outside).join()).toContain('outside /v1/standup/');
    const prefixOnly = check({
      actions: { routes: [{ key: 'GET /v1/standupx/a', method: 'GET', path: '/v1/standupx/a' }] },
    });
    expect(problems(prefixOnly).join()).toContain('outside /v1/standup/');
  });

  test('accepts the bare prefix, captures and a trailing catch-all, and refuses odd segments', () => {
    const fine = check({
      actions: {
        routes: [
          { key: 'GET /v1/standup', method: 'GET', path: '/v1/standup' },
          { key: 'POST /v1/standup/:day/note', method: 'POST', path: '/v1/standup/:day/note' },
          { key: 'GET /v1/standup/files/*rest', method: 'GET', path: '/v1/standup/files/*rest' },
        ],
      },
    });
    expect(fine.ok).toBe(true);
    for (const path of ['/v1/standup//a', '/v1/standup/../a', '/v1/standup/*rest/more', '/v1/standup/a\\b'])
      expect(problems(check({ actions: { routes: [{ key: `GET ${path}`, method: 'GET', path }] } })).join()).toContain(
        'segment that is empty',
      );
  });

  test('refuses a route that is malformed, uses a method it cannot, is declared twice or waives sign-in', () => {
    expect(problems(check({ actions: { routes: [{ key: 'x' }] } })).join()).toContain('must name its method and path');
    expect(
      problems(
        check({ actions: { routes: [{ key: 'HEAD /v1/standup/a', method: 'HEAD', path: '/v1/standup/a' }] } }),
      ).join(),
    ).toContain('the method must be one of');
    const twice = { key: 'GET /v1/standup/a', method: 'GET', path: '/v1/standup/a' };
    expect(problems(check({ actions: { routes: [twice, twice] } })).join()).toContain('declared twice');
    expect(problems(check({ actions: { routes: [{ ...twice, door: 'public' }] } })).join()).toContain(
      'cannot serve a public route',
    );
    expect(problems(check({ actions: { routes: [{ ...twice, unlockExempt: true }] } })).join()).toContain(
      'cannot serve a public route',
    );
    expect(problems(check({ actions: { routes: [{ ...twice, minimum: 'none' }] } })).join()).toContain(
      'cannot serve a public route',
    );
    expect(problems(check({ actions: { routes: [{ ...twice, principal: 'worker' }] } })).join()).toContain(
      'be a worker route',
    );
  });

  test('refuses what wires a plugin into the daemon process, sockets and member routes', () => {
    for (const field of ['needs', 'uses', 'provides', 'hooks'])
      expect(problems(check({ [field]: {} })).join()).toContain(`\`${field}\``);
    expect(problems(check({ actions: { sockets: [{}] } })).join()).toContain('sockets');
    expect(problems(check({ actions: { memberRoutes: [{}] } })).join()).toContain('member routes');
  });

  test('needs the metadata a plugin must carry to be shared', () => {
    for (const field of ['title', 'author', 'describe'])
      expect(problems(check({ [field]: undefined })).join()).toContain(`\`${field}\``);
    expect(problems(check({ version: '1' })).join()).toContain('semantic version');
    expect(problems(check({ api: 4 })).join()).toContain('`api` must be 5');
    expect(problems(check({ id: 'Bad Id' })).join()).toContain('kebab-case');
    expect(problems(check({ id: 'other' })).join()).toContain('the folder is "standup"');
  });

  test('every version after the first needs whatChanged', () => {
    expect(problems(check({ whatChanged: undefined }, { hasApprovedVersion: true })).join()).toContain(
      'every version after the first needs `whatChanged`',
    );
    expect(check({}, { hasApprovedVersion: true }).ok).toBe(true);
    expect(problems(check({ whatChanged: '' })).join()).toContain('`whatChanged`');
  });

  test('loadsCodeAtRunTime is off unless declared, and is a boolean', () => {
    expect((check({}) as { manifest: AddedManifest }).manifest.loadsCodeAtRunTime).toBe(false);
    expect((check({ loadsCodeAtRunTime: true }) as { manifest: AddedManifest }).manifest.loadsCodeAtRunTime).toBe(true);
    expect(problems(check({ loadsCodeAtRunTime: 'yes' })).join()).toContain('`loadsCodeAtRunTime`');
    const yaml = pluginYaml((check({ loadsCodeAtRunTime: true }) as { manifest: AddedManifest }).manifest, []);
    expect(yaml).toContain('loadsCodeAtRunTime: true');
  });

  test('osLimits is a boolean and programs a list of names', () => {
    expect(problems(check({ osLimits: 'yes' })).join()).toContain('`osLimits`');
    expect(problems(check({ programs: 'grafana' })).join()).toContain('`programs`');
    expect(problems(check({ programs: [1] })).join()).toContain('`programs`');
  });
});

describe('plugin.yaml, generated from the manifest', () => {
  test('writes every scalar as JSON, so no value can leave its line', () => {
    const verdict = check({ describe: 'Says "hello"\nand more: x', programs: ['go-tool'], osLimits: true });
    const manifest = (verdict as { manifest: AddedManifest }).manifest;
    const yaml = pluginYaml(manifest, ['daemon', 'client']);
    expect(yaml).toContain('# Generated by Ferretry from manifest.ts');
    expect(yaml).toContain('describe: "Says \\"hello\\"\\nand more: x"');
    expect(yaml).toContain('osLimits: true');
    expect(yaml).toContain('shapes: ["daemon", "client"]');
    expect(yaml).toContain('programs:\n  - "go-tool"');
    expect(yaml).toContain('  - "route GET /v1/standup/today"');
    expect(yaml).toContain('whatChanged: "Added a route."');
  });

  test('says empty lists as empty, and leaves out a note the author did not write', () => {
    const { whatChanged: _unused, ...rest } = base;
    const verdict = checkAddedManifest(
      { ...rest, actions: {} },
      { folderId: 'standup', inTreeIds: new Set(), reservedSegments: new Set(), hasApprovedVersion: false },
    );
    const yaml = pluginYaml((verdict as { manifest: AddedManifest }).manifest, []);
    expect(yaml).toContain('programs: []');
    expect(yaml).toContain('hookPoints: []');
    expect(yaml).toContain('shapes: []');
    expect(yaml).not.toContain('whatChanged');
  });
});
