import { afterAll, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  AGENT_ORIGIN,
  PERSON_ORIGIN,
  ArchiveKeeps,
  FerretsPort,
  Harnesses,
  Runners,
  WorktreesFile,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';
import { composeWorktreeWorld } from '../../../support/daemon/worktree-world.ts';
import { cleanupTempDirectories, setupGit, tempRemote } from '../support/repository.ts';
import type { ManagedWorktree } from '../../../../daemon/lib/worktrees/types.ts';

afterAll(cleanupTempDirectories);
const identity = (id: string) => ({ id, title: id, api: 5 as const, version: '5.0.0', core: false, kinds: [] });
test('an owner ended eight days ago leaves through the real archive pass; its managed folder trashes without reviving it', async () => {
  const world = await composeWorktreeWorld('archived-trash');
  await tempRemote(world.repository.root, 'origin', 'main');
  const realFerrets: typeof ferrets = {
    ...ferrets,
    build: ctx =>
      ferrets.build!({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          hostFacts: { ...ctx.kernel.hostFacts, platform: 'darwin' },
          spawn: world.spawn,
          roots: {
            ...ctx.kernel.roots,
            root: (name, scope) =>
              ['work', 'worktrees', 'imports'].includes(name)
                ? world.roots.root(name, scope)
                : ctx.kernel.roots.root(name, scope),
          },
        },
      }),
  };
  const runner = new FakeRunner();
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      realFerrets,
      implementDaemon(
        definePlugin({ ...identity('claude-code'), hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] } }),
        { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
      ),
      implementDaemon(definePlugin({ ...identity('terminals'), hooks: { takes: [{ hook: Runners, key: 'tmux' }] } }), {
        build: () => ({ hooks: { 'runners:tmux': runner } }),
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
    fakes: { gate: new FakeGate(), asks: new StubAsksV2(), vault: new FakeVault() },
  });
  try {
    const port = host.provided(FerretsPort, 'warden');
    expect((await port.start({ folder: world.repository.root, by: 'owner' }, PERSON_ORIGIN)).ok).toBe(true);
    const reserved = await port.reserve('archive-owner', 'a'.repeat(64));
    if (!reserved.ok) throw new Error('reservation failed');
    const made = await host.request('POST', '/v1/worktrees', {
      body: { sourcePath: world.repository.root, branch: 'finished', sessionId: reserved.value },
    });
    expect(made.status).toBe(200);
    const row = (JSON.parse(host.state('ferrets').raw(WorktreesFile)!).worktrees as ManagedWorktree[])[0]!;
    await setupGit(row.path, 'branch', '--set-upstream-to=origin/main');
    const started = await port.start({ folder: row.path, by: 'owner', options: { mode: 'auto' } }, AGENT_ORIGIN, {
      requestId: 'archive-owner',
    });
    expect(started).toEqual({ ok: true, value: reserved.value });
    await port.stop(reserved.value, 'now', 'finished');
    await host.clock.advance(8 * 86400000);
    expect(await host.retention.archive('ferret', reserved.value)).toEqual({ done: true });
    expect((await port.list()).some(item => item.id === reserved.value)).toBe(false);
    expect(await port.worktreeTrashCandidates?.()).toEqual([
      { path: row.path, owner: reserved.value, endedAt: (await port.get(reserved.value))!.stateAt },
    ]);
    const tidy = host.provided(FerretsPort, 'tidy');
    const reviewed = await tidy.checkWorktreeTrash!(row.path);
    expect(reviewed.reviewedIdentity).toBeDefined();
    await tidy.trashWorktree!({
      path: row.path,
      expectedHead: reviewed.head!,
      expectedIdentity: reviewed.reviewedIdentity!,
    });
    expect((await port.list()).some(item => item.id === reserved.value)).toBe(false);
    expect(await host.retention.archive('ferret', reserved.value)).toEqual({ done: true });
    expect(await port.worktreeTrashCandidates?.()).toEqual([]);
  } finally {
    await host.stop();
  }
});
