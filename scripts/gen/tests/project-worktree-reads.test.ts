/** Real Gate admission, Access proof ledger, worktree handlers, pinned roots and Git. Synthetic disk only. */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { instantFromEpochMs } from '../../../packages/std/src/index.ts';
import { ApiError, type CallContext, type ScopedRoute } from '../../../packages/core/kernel/contract/index.ts';
import { currentStanding, runInCall } from '../../../packages/core/kernel/host/index.ts';
import {
  WorktreesFile,
  type ProjectRepository,
  type RepoWorktreeListResponse,
} from '../../../packages/core/ferrets/contract/index.ts';
import actions from '../../../packages/core/ferrets/manifest/actions/90-worktrees.actions.ts';
import { worktreeRouteWorld } from '../../../packages/core/ferrets/tests/support/daemon/worktree-world.ts';
import {
  cleanupTempDirectories,
  setupGit,
  tempDirectory,
} from '../../../packages/core/ferrets/tests/integration/daemon/support/repository.ts';
import { fixture, phone } from '../../../packages/plugins/access/tests/support/daemon/step-up-fixture.ts';
import { stepUpProvider } from '../../../packages/plugins/access/daemon/step-up-provider.ts';
import {
  DEFAULT_GATE_CONFIG,
  DEFAULT_GATE_SECURITY,
  FULL_DEVICE_GRANTS,
} from '../../../packages/core/gate/contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, holder } from '../../../packages/core/gate/contract/testing/index.ts';
import { GateAdmission } from '../../../packages/core/gate/daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../packages/core/gate/daemon/lib/step-up/witness.ts';
import {
  ADMIN,
  carried,
  declaredRoutes,
  descriptor,
  request,
} from '../../../packages/core/gate/tests/unit/daemon/support.ts';

afterAll(cleanupTempDirectories);
const NOW = Date.parse('2026-11-01T12:00:00Z');
const LIST = 'GET /v1/worktrees/repo';
// A test that adopts a checkout and then lists or moves it runs ~90-110 Git children, and the reads after the first are
// spawned with the checkout PINNED as the working directory (~35 ms each against ~3 ms of Git). That is ~1.1-1.8 s on a quiet
// machine against ~0.25 s for the tests that only read once, so a CI runner a few times slower passes the 5000 ms default.
// The work is legitimately serial real Git; the bound moves, not the assertions.
const REAL_GIT_TIMEOUT_MS = 30_000;
const route = descriptor(actions.routes!.find(candidate => candidate.path === '/v1/worktrees/repo')!);

async function machine() {
  const projects = new Map<string, ProjectRepository>();
  const repoPins: string[] = [];
  const disk = await worktreeRouteWorld('scoped-project-read', undefined, undefined, {
    projects,
    repoPins,
    projectHome: root => root,
  });
  const root = disk.repository.root;
  projects.set('alpha', { folder: root, commonDirectory: path.join(root, '.git'), worktreeGroup: 'alpha' });
  const inside = path.join(root, 'inside');
  const outside = path.join(await tempDirectory('external-project-row'), 'checkout');
  const missing = path.join(root, 'gone');
  await setupGit(root, 'worktree', 'add', '-b', 'safe-branch', inside);
  await setupGit(root, 'worktree', 'add', '-b', 'external-branch', outside);
  await setupGit(root, 'worktree', 'add', '-b', 'missing-branch', missing);
  await rm(missing, { recursive: true });
  const access = fixture({
    nowMs: NOW,
    settings: { stepUpOnActions: true, stepUpWindowMinutes: 0, unlockOnOpen: false },
    window: { minutes: 0 },
  });
  const subject = { deviceId: phone.deviceId, appSession: 'project-page' };
  access.registry.open(subject);
  const devices = new FakeDeviceProvider();
  devices.enrol(holder(phone.deviceId), FULL_DEVICE_GRANTS, instantFromEpochMs(NOW + 3_600_000));
  const gate = new GateAdmission({
    tokens: () => ({ admin: ADMIN, warden: 'warden-token-for-tests-000000000000000000000' }),
    ferrets: () => new FakeFerretBearers(),
    devices: () => devices,
    members: () => undefined,
    policy: () => ({
      ...DEFAULT_GATE_CONFIG,
      security: { ...DEFAULT_GATE_SECURITY, unlockOnOpen: false, stepUpOnActions: true, stepUpWindowMinutes: 0 },
    }),
    remedies: () => undefined,
    stepUps: new FailClosedStepUps(() => stepUpProvider(() => access.service)),
    now: () => instantFromEpochMs(NOW),
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  });
  const admit = (query: Record<string, string>, remoteAdmin = false) => {
    const call = request(
      remoteAdmin ? { bearer: ADMIN, arrival: carried() } : { device: phone.deviceId, appSession: subject.appSession },
    );
    const decision = gate.admit({ table: 'route', descriptor: route, request: call, params: new Map() });
    if (decision.outcome !== 'admitted') throw new Error(`list admission refused: ${decision.response.body}`);
    return {
      request: { ...call, query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])) },
      params: new Map(),
      ...decision.standing,
    } as CallContext;
  };
  const run = async (call: CallContext) => {
    try {
      const answer = await runInCall({ actor: 'owner-viewer', standing: call }, () => disk.built.routes[LIST](call));
      return {
        status: answer.status,
        json: JSON.parse(answer.body) as RepoWorktreeListResponse,
        code: undefined as string | undefined,
      };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { status: error.status, json: undefined, code: error.code };
    }
  };
  return {
    ...disk,
    root,
    inside,
    outside,
    missing,
    projects,
    repoPins,
    gate,
    devices,
    access,
    subject,
    admit,
    run,
    prove: () => access.registry.grant(subject, NOW - 1_000, true),
  };
}

describe('paired project reads keep their output inside the authorized project', () => {
  test('a registered subfolder remains readable when its repository metadata is in another authorized project root', async () => {
    const m = await machine();
    const subfolder = path.join(m.root, 'src');
    await mkdir(subfolder);
    m.projects.set('nested', { folder: subfolder, commonDirectory: path.join(m.root, '.git') });
    const answer = await m.run(m.admit({ project: 'nested' }));
    expect(answer.status).toBe(200);
    expect(answer.json?.worktrees.map(row => row.path)).toEqual([m.root, m.inside]);
  });

  test.each(['before', 'after'])(
    'an unresolved registered root %s a healthy project does not block ordinary reads',
    async order => {
      const m = await machine();
      const healthy = m.projects.get('alpha')!;
      m.projects.clear();
      const gone = {
        folder: path.join(m.root, 'unresolved-project'),
        commonDirectory: path.join(m.root, 'unresolved-project', '.git'),
      };
      if (order === 'before') m.projects.set('gone', gone);
      m.projects.set('alpha', healthy);
      if (order === 'after') m.projects.set('gone', gone);
      const answer = await m.run(m.admit({ project: 'alpha' }));
      expect(answer.status).toBe(200);
      expect(answer.json?.worktrees.map(row => row.path)).toEqual([m.root, m.inside]);
      expect(await m.run(m.admit({ project: 'gone' }))).toMatchObject({ status: 403, code: 'grant_step_up_required' });
    },
  );

  test.each(['gitdir', 'commondir', 'symlink'])(
    '%s metadata outside the request scope is never opened or inspected',
    async kind => {
      const m = await machine();
      // The real host can reach both registered roots; the request may reach only roots under its home.
      m.projects.set('external', { folder: path.dirname(m.outside), commonDirectory: path.join(m.root, '.git') });
      const pointer = await Bun.file(path.join(m.inside, '.git')).text();
      const gitDirectory = pointer.trim().slice(8);
      const externalMetadata = path.join(m.io.managedRoot, 'metadata');
      await rename(gitDirectory, externalMetadata);
      await Bun.write(path.join(externalMetadata, 'commondir'), `${m.root}/.git\n`);
      // Keep Git's worktree-list record in scope; only the checkout's metadata attempts to leave it.
      await mkdir(gitDirectory);
      await Bun.write(path.join(gitDirectory, 'gitdir'), `${m.inside}/.git\n`);
      if (kind === 'gitdir') await Bun.write(path.join(m.inside, '.git'), `gitdir: ${externalMetadata}\n`);
      if (kind === 'commondir') {
        await Bun.write(path.join(m.inside, '.git'), pointer);
        await Bun.write(path.join(gitDirectory, 'commondir'), `${externalMetadata}\n`);
      }
      if (kind === 'symlink') {
        await rm(path.join(m.inside, '.git'));
        await symlink(externalMetadata, path.join(m.inside, '.git'));
      }
      m.repoPins.length = 0;
      const answer = await m.run(m.admit({ project: 'alpha' }));
      expect(answer.status).toBe(200);
      expect(answer.json?.worktrees.map(row => row.path)).toEqual([m.root]);
      expect(m.repoPins.filter(folder => folder.startsWith(externalMetadata))).toEqual([]);
    },
  );

  test('reinspection repeats the metadata scope check before opening a newly redirected gitdir', async () => {
    const m = await machine();
    const externalMetadata = path.join(m.io.managedRoot, 'metadata');
    const checkout = m.io.repoAccess.checkout;
    let inspections = 0;
    m.io.repoAccess.checkout = async (...args) => {
      if (args[0] === m.inside && ++inspections === 2) {
        const pointer = await Bun.file(path.join(m.inside, '.git')).text();
        await rename(pointer.trim().slice(8), externalMetadata);
        await Bun.write(path.join(externalMetadata, 'commondir'), `${m.root}/.git\n`);
        await Bun.write(path.join(m.inside, '.git'), `gitdir: ${externalMetadata}\n`);
      }
      return await checkout(...args);
    };
    const answer = await m.run(m.admit({ commonDir: path.join(m.root, '.git') }));
    expect(answer.status).toBe(200);
    expect(inspections).toBe(2);
    expect(m.repoPins.filter(folder => folder.startsWith(externalMetadata))).toEqual([]);
    expect(answer.json?.worktrees.find(row => row.path === m.inside)?.live.status).toBeUndefined();
  });

  test(
    'Move on an adopted scoped checkout asks for configure, then returns the existing offer and applies through Gate',
    async () => {
      const m = await machine();
      expect((await m.call('POST /v1/worktrees/adopt', { body: { path: m.inside } })).status).toBe(200);
      const scoped = await m.run(m.admit({ project: 'alpha' }));
      expect(scoped.json?.worktrees.find(row => row.path === m.inside)?.tracked).toBe('adopted');
      expect(scoped.json?.worktrees.find(row => row.path === m.inside)?.move).toBeUndefined();
      const query = { project: 'alpha', full: '1' };
      expect(await m.run(m.admit(query))).toMatchObject({ status: 403, code: 'grant_step_up_required' });
      m.prove();
      const full = await m.run(m.admit(query));
      const offer = full.json?.worktrees.find(row => row.path === m.inside)?.move;
      expect(offer?.destination).toBeDefined();
      expect(offer?.reviewedIdentity).toBeDefined();
      expect(m.access.service.held(m.subject)).toBe(false);
      const declared = descriptor(actions.routes!.find(candidate => candidate.path === '/v1/worktrees/move')!);
      const call = request({
        method: 'POST',
        path: '/v1/worktrees/move',
        device: phone.deviceId,
        appSession: m.subject.appSession,
      });
      expect(m.gate.admit({ table: 'route', descriptor: declared, request: call, params: new Map() }).outcome).toBe(
        'refused',
      );
      m.prove();
      const admitted = m.gate.admit({ table: 'route', descriptor: declared, request: call, params: new Map() });
      expect(admitted.outcome).toBe('admitted');
      if (admitted.outcome !== 'admitted') return;
      const context = {
        request: {
          ...call,
          text: async () =>
            JSON.stringify({
              project: 'alpha',
              worktreeId: offer!.worktreeId,
              reviewedIdentity: offer!.reviewedIdentity,
            }),
        },
        params: new Map(),
        ...admitted.standing,
      } as CallContext;
      const moved = await runInCall({ actor: 'owner-viewer', standing: context }, () =>
        m.built.routes['POST /v1/worktrees/move'](context),
      );
      expect(moved.status).toBe(200);
      expect(JSON.parse(moved.body)).toEqual({ from: m.inside, to: offer!.destination });
    },
    REAL_GIT_TIMEOUT_MS,
  );

  test.each(['project', 'moveProject', 'commonDir'])(
    '%s: use reads without a proof omit external and unreachable rows and their metadata',
    async selector => {
      const m = await machine();
      const commonDir = path.join(m.root, '.git');
      const query: Record<string, string> =
        selector === 'project'
          ? { project: 'alpha' }
          : selector === 'moveProject'
            ? { moveProject: 'alpha', commonDir }
            : { commonDir };
      const before = m.state.raw(WorktreesFile);
      const answer = await m.run(m.admit(query));
      expect(answer.status).toBe(200);
      expect(answer.json?.worktrees.map(row => row.path)).toEqual([m.root, m.inside]);
      expect(answer.json?.total).toBe(2);
      expect(answer.json?.truncated).toBe(false);
      expect(JSON.stringify(answer.json)).not.toContain('external-branch');
      expect(JSON.stringify(answer.json)).not.toContain('missing-branch');
      expect(answer.json?.worktrees.every(row => row.move === undefined)).toBe(true);
      expect(m.state.raw(WorktreesFile)).toBe(before);
    },
  );

  test('the explicit full listing asks for configure, then one proof admits it', async () => {
    const m = await machine();
    const query = { project: 'alpha', full: '1' };
    expect(await m.run(m.admit(query))).toMatchObject({ status: 403, code: 'grant_step_up_required' });
    m.prove();
    const answer = await m.run(m.admit(query));
    expect(answer.status).toBe(200);
    expect(answer.json?.worktrees.some(row => row.path === m.outside)).toBe(true);
    expect(answer.json?.worktrees.some(row => row.path === m.missing)).toBe(true);
    expect(m.access.service.held(m.subject)).toBe(false);
  });

  test('ordinary reads retain a held proof and return only the safe projection', async () => {
    const m = await machine();
    m.prove();
    const calls = [m.admit({ project: 'alpha' }), m.admit({ project: 'alpha' })];
    const answers = await Promise.all(calls.map(m.run));
    expect(answers.every(answer => answer.status === 200)).toBe(true);
    expect(m.access.service.held(m.subject)).toBe(true);
    for (const answer of answers) expect(answer.json?.worktrees.map(row => row.path)).toEqual([m.root, m.inside]);
  });

  test('registering an outside-home ancestor does not authorize a use-only device to map it', async () => {
    const m = await machine();
    m.projects.set('outside', { folder: '/', commonDirectory: path.join(m.root, '.git') });
    expect(await m.run(m.admit({ project: 'outside' }))).toMatchObject({ status: 403, code: 'grant_step_up_required' });
    m.projects.clear();
    m.projects.set('outside', { folder: '/', commonDirectory: path.join(m.root, '.git') });
    expect(await m.run(m.admit({ commonDir: path.join(m.root, '.git') }))).toMatchObject({
      status: 403,
      code: 'grant_step_up_required',
    });
  });

  test('a redirected project root cannot make an external folder a use read', async () => {
    const m = await machine();
    const linked = path.join(m.root, 'external-link');
    await symlink(path.dirname(m.outside), linked);
    m.projects.set('linked', { folder: linked, commonDirectory: path.join(linked, 'checkout', '.git') });
    expect(await m.run(m.admit({ project: 'linked' }))).toMatchObject({ status: 403, code: 'grant_step_up_required' });
  });

  test('filesystem.use without configure reads only scoped rows; a limited device still lacks use', async () => {
    const m = await machine();
    m.devices.enrol(
      holder(phone.deviceId),
      { ...FULL_DEVICE_GRANTS, filesystem: { use: true, configure: false } },
      instantFromEpochMs(NOW + 3_600_000),
    );
    expect((await m.run(m.admit({ project: 'alpha' }))).json?.total).toBe(2);
    expect(await m.run(m.admit({ project: 'alpha', full: '1' }))).toMatchObject({
      status: 403,
      code: 'grant_device_not_granted',
    });
    m.devices.enrol(
      holder(phone.deviceId),
      { ...FULL_DEVICE_GRANTS, filesystem: { use: false, configure: false } },
      instantFromEpochMs(NOW + 3_600_000),
    );
    const call = request({ device: phone.deviceId, appSession: m.subject.appSession });
    const answer = m.gate.admit({ table: 'route', descriptor: route, request: call, params: new Map() });
    expect(answer.outcome).toBe('refused');
    if (answer.outcome === 'refused') expect(JSON.parse(answer.response.body).code).toBe('grant_device_not_granted');
  });

  test('a remote admin credential still cannot use the project-list lift', async () => {
    const m = await machine();
    expect(await m.run(m.admit({ project: 'alpha' }, true))).toMatchObject({
      status: 403,
      code: 'grant_step_up_required',
    });
  });

  test('two admitted full reads claim one live zero-window proof before an external read', async () => {
    const m = await machine();
    const readers = new Set<unknown>();
    const runBytes = m.io.git.runBytes;
    m.io.git.runBytes = async (...args) => {
      readers.add(currentStanding());
      return await runBytes(...args);
    };
    m.prove();
    const query = { commonDir: path.join(m.root, '.git'), full: '1' };
    const calls = [m.admit(query), m.admit(query)];
    const answers = await Promise.all(calls.map(m.run));
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 403]);
    expect(answers.find(answer => answer.status === 403)?.code).toBe('grant_step_up_required');
    expect(readers.size).toBe(1);
    expect(readers.has(undefined)).toBe(false);
  });

  test(
    'a use read never recovers a pending move or changes the registry',
    async () => {
      const m = await machine();
      expect((await m.call('POST /v1/worktrees/adopt', { body: { path: m.inside } })).status).toBe(200);
      const saved = JSON.parse(m.state.raw(WorktreesFile)!);
      saved.worktrees[0].pendingMove = {
        destination: path.join(m.root, 'not-moved'),
        identity: saved.worktrees[0].adoptionIdentity,
      };
      m.state.plant(WorktreesFile, JSON.stringify(saved));
      const before = m.state.raw(WorktreesFile);
      const answer = await m.run(m.admit({ project: 'alpha' }));
      expect(answer.status).toBe(200);
      expect(m.state.raw(WorktreesFile)).toBe(before);
      m.prove();
      expect((await m.run(m.admit({ project: 'alpha', full: '1' }))).status).toBe(200);
      expect(JSON.parse(m.state.raw(WorktreesFile)!).worktrees[0].pendingMove).toBeUndefined();
    },
    REAL_GIT_TIMEOUT_MS,
  );

  test('every project write and credential read still asks Gate before reaching a handler or body', async () => {
    const m = await machine();
    const routes = await declaredRoutes();
    const keys = [
      'POST /v1/worktrees',
      'POST /v1/worktrees/adopt',
      'POST /v1/worktrees/move',
      'POST /v1/worktrees/remove',
      'POST /v1/projects',
      'DELETE /v1/projects/:id',
      'POST /v1/projects/folders',
      'PUT /v1/projects/:id/accounts',
      'POST /v1/projects/:id/repos',
      'PUT /v1/board/projects/:projectId/switch',
      'PATCH /v1/pulls/watch/:project',
      'GET /v1/git-accounts',
      'POST /v1/git-accounts/:id/keys',
    ];
    for (const key of keys) {
      const declared = routes.get(key) as ScopedRoute | undefined;
      expect(declared, key).toBeDefined();
      const call = request({
        method: declared!.method,
        path: declared!.path,
        device: phone.deviceId,
        appSession: m.subject.appSession,
      });
      const answer = m.gate.admit({ table: 'route', descriptor: declared!, request: call, params: new Map() });
      expect(answer.outcome, key).toBe('refused');
      if (answer.outcome === 'refused')
        expect(JSON.parse(answer.response.body).code, key).toBe('grant_step_up_required');
      expect(call.bodyRead()).toBe(false);
    }
  });
});
