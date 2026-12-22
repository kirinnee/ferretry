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
  FerretFiles,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';
import { composeWorktreeWorld } from '../../../support/daemon/worktree-world.ts';
import { cleanupTempDirectories, setupGit, tempRemote } from '../support/repository.ts';
import { saying } from '../../../support/daemon/trash-authorization.ts';
import type { ManagedWorktree } from '../../../../daemon/lib/worktrees/types.ts';

afterAll(cleanupTempDirectories);
const identity = (id: string) => ({ id, title: id, api: 5 as const, version: '5.0.0', core: false, kinds: [] });
test.each([false, true, 'unreadable-at-purge', 'unreadable-lineage-at-purge'] as const)(
  'an archived owner follows the guarded trash lifecycle; boundary %s',
  async scenario => {
    const race = scenario === true;
    const world = await composeWorktreeWorld('archived-trash');
    let atRename: (() => Promise<void>) | undefined;
    let unreadableLineage = false;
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
            workers: {
              ...ctx.kernel.workers,
              start: (url, options) => {
                if (unreadableLineage && url.pathname.endsWith('/lineage.worker.ts'))
                  throw new Error('the lineage database cannot be opened');
                return ctx.kernel.workers.start(url, options);
              },
            },
            roots: {
              ...ctx.kernel.roots,
              root: (name, scope) => {
                const root = ['work', 'worktrees', 'imports'].includes(name)
                  ? world.roots.root(name, scope)
                  : ctx.kernel.roots.root(name, scope);
                if (name !== 'worktrees') return root;
                return {
                  ...root,
                  quarantineRename: async (...args: Parameters<NonNullable<typeof root.quarantineRename>>) => {
                    await atRename?.();
                    await root.quarantineRename!(...args);
                  },
                };
              },
            },
          },
        }),
    };
    const runner = new FakeRunner();
    let host = await testHost({
      everyDirectory: true,
      plugins: [
        realFerrets,
        implementDaemon(
          definePlugin({ ...identity('claude-code'), hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] } }),
          { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
        ),
        implementDaemon(
          definePlugin({ ...identity('terminals'), hooks: { takes: [{ hook: Runners, key: 'tmux' }] } }),
          {
            build: () => ({ hooks: { 'runners:tmux': runner } }),
          },
        ),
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
      let port = host.provided(FerretsPort, 'warden');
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
      if (race)
        atRename = async () => {
          const started = await port.start({ folder: row.path, by: 'owner' }, PERSON_ORIGIN);
          expect(started.ok).toBe(false);
          if (!started.ok) expect(started.error.reason).toMatch(/mov|relocat/i);
        };
      await tidy.trashWorktree!(
        {
          path: row.path,
          expectedHead: reviewed.head!,
          expectedIdentity: reviewed.reviewedIdentity!,
        },
        saying(() => true),
      );
      expect((await port.list()).some(item => item.id === reserved.value)).toBe(false);
      expect(await host.retention.archive('ferret', reserved.value)).toEqual({ done: true });
      expect(await port.worktreeTrashCandidates?.()).toEqual([]);
      if (scenario === 'unreadable-at-purge' || scenario === 'unreadable-lineage-at-purge') {
        const file = host.state('ferrets');
        const content = JSON.parse(file.raw(WorktreesFile)!);
        content.worktrees[0].trash.trashedAt = new Date(host.clock.nowMs() - 7 * 86400000).toISOString();
        file.plant(WorktreesFile, JSON.stringify(content));
        if (scenario === 'unreadable-at-purge') file.plant(FerretFiles, '{broken', reserved.value);
        else {
          unreadableLineage = true;
          host = await host.restart();
          port = host.provided(FerretsPort, 'warden');
          await port.worktreeTrashCandidates!();
          // The boot can read every document while still knowing nothing of archived/purged membership.
          expect(await port.rosterComplete!()).toBe(true);
        }
        await port.purgeTrashed!(saying(() => true));
        expect(JSON.parse(host.state('ferrets').raw(WorktreesFile)!).worktrees[0].trash?.phase).toBe('held');
        expect((await host.request('POST', '/v1/worktrees/restore', { body: { path: row.path } })).status).toBe(200);
        expect(await world.io!.fileSystem.type(row.path)).toBe('directory');
      }
    } finally {
      await host.stop();
    }
  },
);
