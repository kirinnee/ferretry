import { nodeHostFacts } from '../../../../../kernel/host/adapters/host-facts.ts';
/** Run explicitly on a test server: bun <this file> [files=20000] [recentArchived=2000]. No timing assertion or CI budget. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, type TestHost } from '@ferretry/kernel/testing';
import type { RootHandle } from '@ferretry/kernel/contract';
import { createStatePort, createNodeHostFs, type HostStatePort } from '../../../../../kernel/host/state/index.ts';
import {
  AGENT_ORIGIN,
  PERSON_ORIGIN,
  ArchiveKeeps,
  FerretsPort,
  Harnesses,
  Runners,
  WorktreesFile,
  FerretFiles,
  FerretDetailsFile,
  FerretWaitFiles,
  type FerretId,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';
import manifest from '../../../../manifest.ts';
import worktreesFeature from '../../../../daemon/features/worktrees.feature.ts';
import type { BuiltWorktrees } from '../../../../daemon/modules/worktrees.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { composeWorktreeWorld } from '../../../support/daemon/worktree-world.ts';
import { saying } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit, tempRemote } from '../support/repository.ts';

const files = Number(process.argv[2] ?? 20_000),
  archived = Number(process.argv[3] ?? 2_000);
assert(Number.isSafeInteger(files) && files > 0 && files <= 150_000);
assert(Number.isSafeInteger(archived) && archived > 0 && archived <= 10_000);
const world = await composeWorktreeWorld('trash-throughput');
const sandbox = path.join(world.parent, 'workers');
await mkdir(sandbox);
const beforeTmp = process.env.TMPDIR;
process.env.TMPDIR = sandbox;
const identity = (id: string) => ({ id, title: id, version: '5.0.0', api: 5 as const, core: false, kinds: [] });
let state: HostStatePort | undefined, host: TestHost | undefined;
let diagnostics: (() => Promise<unknown>) | undefined;
let seedArchived: ((ids: readonly FerretId[], owner: FerretId, endedAt: number) => Promise<void>) | undefined;
let service: BuiltWorktrees['service'] | undefined;
let measuring = false,
  tagged = false,
  queueAt = 0,
  enteredAt = 0,
  otherFinishedAt = 0,
  firstDeleteAt = 0,
  startedAt = 0,
  vetoes = 0;
let queued: ReturnType<BuiltWorktrees['service']['create']> | undefined;
const timings = new Map<string, { calls: number; ms: number }>();
function timed<A extends unknown[], R>(name: string, act: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args) => {
    if (!measuring) return await act(...args);
    const start = performance.now();
    try {
      return await act(...args);
    } finally {
      const count = timings.get(name) ?? { calls: 0, ms: 0 };
      count.calls++;
      count.ms += performance.now() - start;
      timings.set(name, count);
    }
  };
}
function observedRoot(name: string, root: RootHandle): RootHandle {
  return {
    ...root,
    lstat: timed(`${name}:lstat`, root.lstat.bind(root)),
    readText: timed(`${name}:readText`, root.readText.bind(root)),
    fileIdentity: timed(`${name}:fileIdentity`, root.fileIdentity.bind(root)),
  };
}
const register = worktreesFeature.register;
worktreesFeature.register = ctx => {
  const contribution = register(ctx);
  diagnostics = async () => {
    await ctx.ready();
    return {
      complete: await ctx.service.rosterComplete(),
      archived: ctx.registry.lineage.archivedRows().length,
      indexed: ctx.registry.lineage.size(),
      records: (await ctx.kernel.state.list(FerretFiles)).length,
    };
  };
  seedArchived = async (ids, owner, endedAt) => {
    assert(await ctx.service.rosterComplete());
    const template = ctx.registry.lineage.get(owner);
    assert(template?.archive !== undefined);
    for (const id of ids)
      ctx.registry.lineage.set({
        ...template,
        id,
        endedAtMs: endedAt,
        archived: true,
        archive: { ...template.archive, archivedAtMs: endedAt + 1 },
      });
    assert(await ctx.lineageFlush());
    assert.equal(ctx.registry.lineage.archivedCount(), ids.length + 1);
  };
  service = ctx.late.worktrees!.service;
  const exclusive = service.runExclusive.bind(service);
  service.runExclusive = <T>(act: (cooperate?: () => Promise<void>) => Promise<T>): Promise<T> => {
    const probe = tagged;
    return exclusive(async cooperate => {
      if (probe) enteredAt = performance.now();
      if (measuring && !probe && queued === undefined) {
        queueAt = performance.now();
        tagged = true;
        queued = service!
          .create({ sourcePath: world.repository.root, branch: 'during-purge', base: { kind: 'auto' } })
          .then(value => {
            otherFinishedAt = performance.now();
            return value;
          });
        tagged = false;
        console.log('worktree operation queued as the purge enters its lifecycle queue');
      }
      return await act(cooperate);
    });
  };
  return contribution;
};
const native: typeof ferrets = {
  ...ferrets,
  build: ctx => {
    state ??= createStatePort({
      home: path.join(world.parent, 'native-state'),
      pluginId: 'ferrets',
      files: manifest.data.state,
      fs: createNodeHostFs(),
      clock: ctx.kernel.clock,
    });
    const measuredState = new Proxy(state, {
      get: (target, key) => (key === 'read' ? timed('state:read', target.read.bind(target)) : Reflect.get(target, key)),
    });
    return ferrets.build!({
      ...ctx,
      kernel: {
        ...ctx.kernel,
        state: measuredState,
        spawn: world.spawn,
        hostFacts: nodeHostFacts({ platform: process.platform }),
        roots: {
          ...ctx.kernel.roots,
          root: (name, scope) => {
            const root = ['work', 'worktrees', 'imports'].includes(name)
              ? world.roots.root(name, scope)
              : ctx.kernel.roots.root(name, scope);
            const observed = observedRoot(name, root);
            if (name !== 'worktrees') return observed;
            return {
              ...observed,
              remove: async (at, options) =>
                await root.remove(at, {
                  ...options,
                  beforeDelete: timed('delete:veto', async (relative?: string) => {
                    await options?.beforeDelete?.(relative);
                    if (measuring && at.includes('.fy-remove-')) {
                      vetoes++;
                      if (vetoes === 1) firstDeleteAt = performance.now();
                      if (vetoes % 5000 === 0)
                        console.log(
                          JSON.stringify({
                            vetoes,
                            purgeElapsedMs: performance.now() - startedAt,
                            stillQueued: enteredAt === 0,
                          }),
                        );
                    }
                  }),
                }),
            };
          },
        },
      },
    });
  },
};
try {
  await Bun.write(path.join(world.repository.root, '.gitignore'), 'node_modules/\n');
  await setupGit(world.repository.root, 'add', '.gitignore');
  await setupGit(world.repository.root, 'commit', '-qm', 'ignore generated files');
  await tempRemote(world.repository.root, 'origin', 'main');
  host = await testHost({
    everyDirectory: true,
    plugins: [
      native,
      implementDaemon(
        definePlugin({ ...identity('claude-code'), hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] } }),
        {
          build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }),
        },
      ),
      implementDaemon(definePlugin({ ...identity('terminals'), hooks: { takes: [{ hook: Runners, key: 'tmux' }] } }), {
        build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }),
      }),
      implementDaemon(definePlugin({ ...identity('board'), hooks: { takes: [{ hook: ArchiveKeeps }] } }), {
        build: () => ({
          hooks: {
            'session.archive-keeps': () => [{ id: 'board', item: { kind: 'board' as const, cards: async () => [] } }],
          },
        }),
      }),
      implementDaemon(definePlugin({ ...identity('agenda'), hooks: { takes: [{ hook: ArchiveKeeps }] } }), {
        build: () => ({
          hooks: {
            'session.archive-keeps': () => [
              { id: 'agenda', item: { kind: 'agenda' as const, hasOpenItem: async () => false } },
            ],
          },
        }),
      }),
      ...['warden', 'tidy'].map(id =>
        implementDaemon(definePlugin({ ...identity(id), needs: { ferrets: FerretsPort } }), { build: () => ({}) }),
      ),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  let port = host.provided(FerretsPort, 'warden');
  assert((await port.start({ folder: world.repository.root, by: 'owner' }, PERSON_ORIGIN)).ok);
  const reserved = await port.reserve('bench-owner', 'a'.repeat(64));
  assert(reserved.ok);
  const made = await host.request('POST', '/v1/worktrees', {
    body: { sourcePath: world.repository.root, branch: 'finished', sessionId: reserved.value },
  });
  assert.equal(made.status, 200);
  const registry = await state!.read(WorktreesFile);
  assert(registry.ok && registry.value !== undefined);
  const row = registry.value.worktrees[0]!;
  await setupGit(row.path, 'branch', '--set-upstream-to=origin/main');
  assert(
    (
      await port.start({ folder: row.path, by: 'owner', options: { mode: 'auto' } }, AGENT_ORIGIN, {
        requestId: 'bench-owner',
      })
    ).ok,
  );
  await port.stop(reserved.value, 'now', 'finished');
  await host.clock.advance(8 * 86_400_000);
  assert.deepEqual(await host.retention.archive('ferret', reserved.value), { done: true });
  const documents = await state!.read(FerretFiles, reserved.value);
  const details = await state!.read(FerretDetailsFile, reserved.value);
  const wait = await state!.read(FerretWaitFiles, reserved.value);
  assert(documents.ok && documents.value !== undefined && details.ok && wait.ok);
  const recentAt = host.clock.nowMs() + 7 * 86_400_000 - 3_600_000;
  const ids = Array.from({ length: archived }, () => randomUUID() as FerretId);
  const recordTemplate = documents.value,
    detailsTemplate = details.value,
    waitTemplate = wait.value;
  for (let at = 0; at < ids.length; at += 32)
    await Promise.all(
      ids.slice(at, at + 32).map(async id => {
        await state!.write(
          FerretFiles,
          {
            ...recordTemplate,
            id,
            folder: world.repository.root,
            stateAt: new Date(recentAt).toISOString() as typeof recordTemplate.stateAt,
          },
          id,
        );
        if (detailsTemplate !== undefined) await state!.write(FerretDetailsFile, detailsTemplate, id);
        if (waitTemplate !== undefined) await state!.write(FerretWaitFiles, waitTemplate, id);
      }),
    );
  await seedArchived!(ids, reserved.value, recentAt);
  const diskNames = new Set(await state!.list(FerretFiles));
  assert(ids.every(id => diskNames.has(id)) && diskNames.has(reserved.value));
  console.log(JSON.stringify({ beforeRestart: await diagnostics!() }));
  host = await host.restart();
  port = host.provided(FerretsPort, 'warden');
  const firstRestart = (await diagnostics!()) as { complete: boolean; archived: number };
  assert(firstRestart.complete);
  console.log(JSON.stringify({ afterRestart: firstRestart, logs: host.logs.slice(-8) }));
  assert.equal(firstRestart.archived, archived + 1, 'first restart keeps the real archive mirror');
  const candidates = await port.worktreeTrashCandidates!();
  if (candidates.length !== 1) {
    const owner = await port.get(reserved.value);
    console.error(
      JSON.stringify({
        diagnostics: await diagnostics!(),
        owner: owner && {
          id: owner.id,
          state: owner.state,
          folder: owner.folder,
          mode: owner.mode,
          birth: owner.birth,
          machine: owner.machine,
          stateAt: owner.stateAt,
        },
        liveCount: (await port.list()).length,
        logs: host.logs.slice(-8).map(item => item.message),
      }),
    );
  }
  assert.equal(candidates.length, 1);
  const generated = path.join(row.path, 'node_modules');
  await mkdir(generated);
  for (let at = 0; at < files; at += 128)
    await Promise.all(
      Array.from({ length: Math.min(128, files - at) }, (_, i) => Bun.write(path.join(generated, String(at + i)), 'x')),
    );
  const tidy = host.provided(FerretsPort, 'tidy');
  const reviewed = await tidy.checkWorktreeTrash!(row.path);
  assert(reviewed.reviewedIdentity !== undefined && reviewed.head !== undefined);
  await tidy.trashWorktree!(
    {
      path: row.path,
      expectedHead: reviewed.head,
      expectedIdentity: reviewed.reviewedIdentity,
    },
    saying(() => true),
  );
  await host.clock.advance(7 * 86_400_000);
  // Restart immediately before the measurement; do not time a purge whose live roster was warmed by review.
  host = await host.restart();
  port = host.provided(FerretsPort, 'warden');
  const restarted = (await diagnostics!()) as { complete: boolean; archived: number };
  assert(restarted.complete);
  assert.equal(restarted.archived, archived + 1, 'the real restarted roster must contain every seeded archive');
  console.log(JSON.stringify({ restartedRoster: restarted, recentArchived: archived }));
  measuring = true;
  startedAt = performance.now();
  await port.purgeTrashed!(saying(() => true));
  const endedAt = performance.now();
  assert(queued !== undefined);
  await queued;
  assert.equal(await world.io!.fileSystem.type(quarantinePath(row)), 'missing');
  const complete = await state!.read(WorktreesFile);
  assert(
    complete.ok &&
      complete.value?.worktrees.some(
        entry => entry.path === row.path && entry.removedAt !== undefined && entry.trash === undefined,
      ),
  );
  console.log(
    JSON.stringify({
      files,
      archived,
      recentArchived: archived,
      archivedTotal: archived + 1,
      recentAgeMs: host.clock.nowMs() - recentAt,
      vetoes,
      purgeMs: endedAt - startedAt,
      queueWaitMs: enteredAt - queueAt,
      otherCreateMs: otherFinishedAt - queueAt,
      firstDeleteMs: firstDeleteAt - startedAt,
      timings: Object.fromEntries(timings),
    }),
  );
} finally {
  await host?.stop();
  worktreesFeature.register = register;
  if (beforeTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = beforeTmp;
  await cleanupTempDirectories();
}
