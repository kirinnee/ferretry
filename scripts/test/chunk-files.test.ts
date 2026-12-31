import { describe, expect, it } from 'bun:test';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const script = resolve(import.meta.dir, 'chunk-files.ts');

const chunk = (max: string, files: string[]) => {
  const result = Bun.spawnSync([process.execPath, script, max, ...files]);
  const lines = result.stdout.toString().trim().split('\n').filter(Boolean);
  const chunks: string[][] = [];
  for (const line of lines) {
    const [index, file] = line.split(' ') as [string, string];
    (chunks[Number(index)] ??= []).push(file);
  }
  return { code: result.exitCode, chunks, stderr: result.stderr.toString() };
};

const many = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}/t${String(index).padStart(2, '0')}.test.ts`);

describe('chunk-files: fresh processes of at most N files, packages kept whole', () => {
  it('packs packages in path order and starts a new chunk before one would pass N', () => {
    const files = [
      ...many('./packages/plugins/aa/tests/integration', 3),
      ...many('./packages/plugins/bb/tests/integration', 2),
      ...many('./packages/plugins/cc/tests/integration', 2),
    ];
    const { code, chunks } = chunk('5', files);
    expect(code).toBe(0);
    expect(chunks.map(files => files.length)).toEqual([5, 2]);
    expect(chunks[1]?.every(file => file.includes('/cc/'))).toBe(true);
  });

  it('never splits one package, even one bigger than N', () => {
    const { chunks } = chunk('4', [
      ...many('./packages/core/kernel/tests/integration', 9),
      ...many('./packages/core/mailbox/tests/integration', 2),
    ]);
    expect(chunks.map(files => files.length)).toEqual([9, 2]);
    expect(chunks[0]?.every(file => file.includes('/kernel/'))).toBe(true);
  });

  it('splits packages/app file by file: it has no adapters for the ledger to judge', () => {
    const { chunks } = chunk('3', many('./packages/app/tests/integration', 7));
    expect(chunks.map(files => files.length)).toEqual([3, 3, 1]);
  });

  it('splits packages/core/ferrets into units the ledger can still judge, never cutting the session unit', () => {
    const t = './packages/core/ferrets/tests/integration';
    const session = [...many(`${t}/daemon/session`, 30), ...many(`${t}/daemon`, 12)];
    const adapters = [...many(`${t}/daemon/worktrees`, 5), ...many(`${t}/daemon/moves`, 3)];
    const rest = [...many(`${t}/tail`, 2), ...many(`${t}/cli`, 2), ...many(t, 2)];
    const free = [...many(`${t}/app`, 6), ...many(`${t}/daemon/ferrets`, 6)];
    const { chunks } = chunk('20', [...session, ...adapters, ...rest, ...free]);
    const chunkOf = (file: string) => chunks.findIndex(files => files.includes(file));
    // The session unit (and the files straight under daemon/) shares one chunk: 42 files, past N.
    expect(new Set(session.map(chunkOf)).size).toBe(1);
    expect(chunks[chunkOf(session[0] as string)]).toHaveLength(42);
    // The other daemon folders, and cli + tail + root, are one unit each.
    expect(new Set(adapters.map(chunkOf)).size).toBe(1);
    expect(new Set(rest.map(chunkOf)).size).toBe(1);
    // app/ and daemon/ferrets/ cover no adapter alone, so they fill chunks file by file and may be cut anywhere.
    expect(chunks.flat()).toHaveLength(session.length + adapters.length + rest.length + free.length);
    expect(Math.max(...chunks.map(files => files.length))).toBe(42);
  });

  it('counts each daemon/ferrets/ file as 5, because each keeps a daemon in the heap: a chunk holds N/5 of them', () => {
    const { chunks } = chunk('20', many('./packages/core/ferrets/tests/integration/daemon/ferrets', 10));
    expect(chunks.map(files => files.length)).toEqual([4, 4, 2]);
  });

  it('keeps board/ of the board with the daemon/ files its adapters need, and cuts the heavy rest of daemon/ in portions of 8', () => {
    const t = './packages/plugins/board/tests/integration';
    // The real folder, so that a named file which moved or got another name is red here and not only in the ledger.
    const daemon = readdirSync(resolve(import.meta.dir, '../..', t, 'daemon'))
      .filter(name => name.endsWith('.test.ts'))
      .map(name => `${t}/daemon/${name}`);
    const board = many(`${t}/board`, 45);
    const rest = [...many(`${t}/cli`, 8), ...many(`${t}/projects`, 2), `${t}/notices/a.test.ts`, `${t}/a.test.ts`];
    const { chunks } = chunk('40', [...daemon, ...board, ...rest]);
    expect(chunks.flat().toSorted()).toEqual([...daemon, ...board, ...rest].toSorted());
    const whole = chunks.filter(files => files.some(file => file.includes('/board/tests/integration/board/')));
    expect(whole).toHaveLength(1);
    expect(whole[0]?.filter(file => file.startsWith(`${t}/daemon/`))).toHaveLength(19);
    expect(whole[0]).toHaveLength(board.length + 19);
    for (const files of chunks.filter(files => files !== whole[0]))
      expect(files.filter(file => file.startsWith(`${t}/daemon/`)).length).toBeLessThanOrEqual(8);
    expect(new Set(rest.map(file => chunks.findIndex(files => files.includes(file)))).size).toBe(1);
  });

  it('gives every file exactly one chunk, the same on every run', () => {
    const files = [...many('./packages/app/tests/integration', 5), ...many('./packages/cli/tests/integration', 4)];
    const first = chunk('4', files.toReversed());
    const second = chunk('4', files);
    expect(first.chunks).toEqual(second.chunks);
    expect(first.chunks.flat().toSorted()).toEqual(files.toSorted());
  });

  it('refuses a size that is not a positive whole number', () => {
    expect(chunk('0', ['a.test.ts']).code).toBe(2);
    expect(chunk('many', ['a.test.ts']).code).toBe(2);
  });
});

/**
 * The 216 files group `shard-3` really runs (`scripts/ci/group-files.sh int shard-3` at 2f23f51f92), as the reviewer of
 * PR 4088 reproduced it: 8 `packages/app` visual tests, 167 `packages/core/ferrets` files and 41 plugin files.
 */
const shard3 = [
  'packages/app/tests/integration/badge-picker.visual.test.ts',
  'packages/app/tests/integration/bottom-inset.visual.test.ts',
  'packages/app/tests/integration/button-system.visual.test.ts',
  'packages/app/tests/integration/home-hooks-app.visual.test.ts',
  'packages/app/tests/integration/home-hooks.visual.test.ts',
  'packages/app/tests/integration/hud-specimen.visual.test.ts',
  'packages/app/tests/integration/swiss-exaggerated-kit.visual.test.ts',
  'packages/app/tests/integration/zod-first-entry.visual.test.ts',
  'packages/core/ferrets/tests/integration/acp-harnesses.test.ts',
  'packages/core/ferrets/tests/integration/app/action-toast-bottom-bar.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/device-settings-previews.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/drawer-list-default.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/ferret-header-title-fit.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/ferret-plugin-menu.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/ferret-titles.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/file-address-revisit.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/file-tree-retry.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/list-sync.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/move-window-unknown.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/needs-you.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/new-ferret-notice.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/offered-rows.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/restart-buttons.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/row-marks.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/shell-gaps.visual.test.ts',
  'packages/core/ferrets/tests/integration/app/start-here.visual.test.ts',
  'packages/core/ferrets/tests/integration/cli/events-stream-daemon.test.ts',
  'packages/core/ferrets/tests/integration/cli/history/history-claim-verb.test.ts',
  'packages/core/ferrets/tests/integration/cli/history/state-lease-disk.test.ts',
  'packages/core/ferrets/tests/integration/contract/history-pool-home.test.ts',
  'packages/core/ferrets/tests/integration/daemon/agent-pins/file-agent-pin-repository.test.ts',
  'packages/core/ferrets/tests/integration/daemon/archived-ferret-revive.test.ts',
  'packages/core/ferrets/tests/integration/daemon/boot-budget.test.ts',
  'packages/core/ferrets/tests/integration/daemon/causes/checked-state-cause-store.test.ts',
  'packages/core/ferrets/tests/integration/daemon/causes/host-boot-id.test.ts',
  'packages/core/ferrets/tests/integration/daemon/causes/state-cause-store.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferret-auth/ferret-auth.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/cause-routes.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/environment-removal.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/first-turn-delivery.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/hook-signal.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/last-screen-route.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/launch-login-credential.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/launch-login-env.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/lineage-failed-read.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/live-read-route.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/observed-model-route.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/reattach-after-restart.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/routes.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/session-document-restart.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/state-home-start.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/sync-rows-match-list.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferrets/turn-watch-sweep.test.ts',
  'packages/core/ferrets/tests/integration/daemon/forks/fork-service-journey.test.ts',
  'packages/core/ferrets/tests/integration/daemon/git/kernel-git-runner-failures.test.ts',
  'packages/core/ferrets/tests/integration/daemon/git/result.test.ts',
  'packages/core/ferrets/tests/integration/daemon/git/runner-working-directory.test.ts',
  'packages/core/ferrets/tests/integration/daemon/git/runner.test.ts',
  'packages/core/ferrets/tests/integration/daemon/index-format-bump.test.ts',
  'packages/core/ferrets/tests/integration/daemon/journal-lines-at.test.ts',
  'packages/core/ferrets/tests/integration/daemon/journal-read-edges.test.ts',
  'packages/core/ferrets/tests/integration/daemon/lineage-page.test.ts',
  'packages/core/ferrets/tests/integration/daemon/listed-session-index.test.ts',
  'packages/core/ferrets/tests/integration/daemon/live-events-history.test.ts',
  'packages/core/ferrets/tests/integration/daemon/machine-start-hold.test.ts',
  'packages/core/ferrets/tests/integration/daemon/moves/job-move-integration.test.ts',
  'packages/core/ferrets/tests/integration/daemon/moves/process-inventory.test.ts',
  'packages/core/ferrets/tests/integration/daemon/moves/real-ps-inventory.test.ts',
  'packages/core/ferrets/tests/integration/daemon/moves/state-move-report.test.ts',
  'packages/core/ferrets/tests/integration/daemon/names/state-callsign-counters.test.ts',
  'packages/core/ferrets/tests/integration/daemon/pins/file-pin-repository.test.ts',
  'packages/core/ferrets/tests/integration/daemon/safe-trash.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-append-ghost.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-archive-registry.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-archive-storage.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-boot-reconcile.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-document-writes.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-documents.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-index-rebuild.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-index.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-journal-position.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-journal-stream.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-purge-window.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-state-listeners.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-storage-edges.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session-storage-gaps.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/archive/commit-contract.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/archive/keep-publications.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/archive/lineage-pass.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/archive/session-archive.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/archive/storage-archive-sessions.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/auto-resume/auto-resume-adapters.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/auto-resume/boot-exits-and-roster.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/auto-resume/interrupted-launches.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/effects/file-session-effect-ledger.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/filesystem/attachments-private-chain.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/filesystem/confinement.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/filesystem/files-mask-live.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/filesystem/global-excludes.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/filesystem/kernel-root-pinner.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/filesystem/runner-session-git.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/health/health-job-runner.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/health/health-job.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/health/state-health-adapters.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/health/storage-consistency-pass.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/launch/launch-switches.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/lifecycle/conversation-lease-disk.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/lifecycle/file-session-environment-store.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/lifecycle/file-session-task-store.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/lifecycle/process-incarnation.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/lifecycle/storage-and-tmux.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/lifecycle/storage-session-capability-hash-store.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/live/file-transcript-changes.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/live/harness-transcript-records.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/live/harness-transcript.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/live/provided-reply-drafts.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/live/storage-live-activity.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/monitor/ferret-monitor-send.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/monitor/mailbox-monitor-send.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/monitor/monitor-adapters.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/monitor/monitor-files.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/monitor/monitor-shutdown.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/observer/inline-observer-host.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/observer/parity.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/observer/runner-look.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/observer/served-model-tail.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/observer/session-observation-applier.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/provenance/start-envelope-stamp.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/provenance/storage-session-ancestry.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/provenance/storage-session-provenance-store.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/resume/file-resume-turn-store.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/resume/in-memory-launch-gate.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/resume/resume-store-adapters.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/runtime-control-stop-fence.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/signal/ferret-signal.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/snapshot/file-last-snapshot-store-faults.test.ts',
  'packages/core/ferrets/tests/integration/daemon/session/snapshot/file-last-snapshot-store.test.ts',
  'packages/core/ferrets/tests/integration/daemon/storage/keyed-serial-executor.test.ts',
  'packages/core/ferrets/tests/integration/daemon/trash-collection.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/adopt.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/filesystem.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/git-gateway.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/kernel-host-io.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/project-move.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/project-repo.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/quarantine.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/queue.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/repo-access.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/repo-list-limits.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/repo-list-safety.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/repo-list.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/service-group.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/service.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/state-registry.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/terminal-roots.test.ts',
  'packages/core/ferrets/tests/integration/daemon/worktrees/tidy-safety.test.ts',
  'packages/core/ferrets/tests/integration/pinned-archive-real.test.ts',
  'packages/core/ferrets/tests/integration/purge-real-roots.test.ts',
  'packages/core/ferrets/tests/integration/relocation-session-listing.test.ts',
  'packages/core/ferrets/tests/integration/tail/hosted.test.ts',
  'packages/core/ferrets/tests/integration/tail/launch-ledger.test.ts',
  'packages/core/ferrets/tests/integration/tail/linked-host-roots.test.ts',
  'packages/core/ferrets/tests/integration/tail/send-channels.test.ts',
  'packages/core/ferrets/tests/integration/tail/transcript-files.test.ts',
  'packages/core/ferrets/tests/integration/transcript-bytes-disk.test.ts',
  'packages/plugins/codex/tests/integration/adapters.test.ts',
  'packages/plugins/codex/tests/integration/app-server-catalog.test.ts',
  'packages/plugins/codex/tests/integration/app-server-link-real-proxy.test.ts',
  'packages/plugins/codex/tests/integration/app-server-link.test.ts',
  'packages/plugins/codex/tests/integration/app/onboarding.visual.test.ts',
  'packages/plugins/codex/tests/integration/codex-harness-pool.test.ts',
  'packages/plugins/codex/tests/integration/daemon.test.ts',
  'packages/plugins/codex/tests/integration/facts-in-nix-store.test.ts',
  'packages/plugins/codex/tests/integration/fork-rollouts.test.ts',
  'packages/plugins/codex/tests/integration/fork-source.test.ts',
  'packages/plugins/codex/tests/integration/harness-faults.test.ts',
  'packages/plugins/codex/tests/integration/harness-home.test.ts',
  'packages/plugins/codex/tests/integration/harness.test.ts',
  'packages/plugins/codex/tests/integration/held-catalog-unreadable.test.ts',
  'packages/plugins/codex/tests/integration/held-catalog.test.ts',
  'packages/plugins/codex/tests/integration/host-history-wiring.test.ts',
  'packages/plugins/codex/tests/integration/host-history.test.ts',
  'packages/plugins/codex/tests/integration/host-import-ownership.test.ts',
  'packages/plugins/codex/tests/integration/launch-probe.test.ts',
  'packages/plugins/codex/tests/integration/launch-settings.test.ts',
  'packages/plugins/codex/tests/integration/parity/storage.test.ts',
  'packages/plugins/codex/tests/integration/pinned-install-real.test.ts',
  'packages/plugins/codex/tests/integration/protocol-reply-draft.test.ts',
  'packages/plugins/codex/tests/integration/protocol-send.test.ts',
  'packages/plugins/codex/tests/integration/protocol-threads.test.ts',
  'packages/plugins/codex/tests/integration/protocol-turns.test.ts',
  'packages/plugins/codex/tests/integration/registered-harness.test.ts',
  'packages/plugins/codex/tests/integration/relocation.test.ts',
  'packages/plugins/codex/tests/integration/rollout-links.test.ts',
  'packages/plugins/codex/tests/integration/rollout-proof-completeness.test.ts',
  'packages/plugins/codex/tests/integration/rollouts-masking-arrays.test.ts',
  'packages/plugins/codex/tests/integration/rollouts-masking-follow.test.ts',
  'packages/plugins/codex/tests/integration/rollouts-on-disk.test.ts',
  'packages/plugins/codex/tests/integration/rollouts-pooled.test.ts',
  'packages/plugins/codex/tests/integration/runtimes-kit-permission-mode.test.ts',
  'packages/plugins/codex/tests/integration/signal-hook.test.ts',
  'packages/plugins/streaming/tests/integration/daemon/live-reply-drafts-real-redaction.test.ts',
  'packages/plugins/streaming/tests/integration/daemon/live-reply-drafts.test.ts',
];

describe('chunk-files: the real shard-3 list at the CI default of 40', () => {
  const { code, chunks } = chunk('40', shard3);
  const packageOf = (file: string) => /^packages\/(?:core\/|plugins\/)?[^/]+/u.exec(file)?.[0] ?? file;
  const ferretsChunks = chunks.filter(files => files.some(file => packageOf(file) === 'packages/core/ferrets'));

  it('places every file exactly once', () => {
    expect(code).toBe(0);
    expect(chunks.flat().toSorted()).toEqual(shard3.toSorted());
  });

  it('keeps the packages/app visual process what it was: the same 8 files and nothing else', () => {
    const appFiles = shard3.filter(file => file.startsWith('packages/app/'));
    expect(appFiles).toHaveLength(8);
    const appChunk = chunks.find(files => files.some(file => file.startsWith('packages/app/')));
    expect(appChunk?.toSorted()).toEqual(appFiles.toSorted());
  });

  it('puts ferrets files only in chunks of ferrets files, with every one of them placed', () => {
    for (const files of ferretsChunks)
      expect(files.every(file => packageOf(file) === 'packages/core/ferrets')).toBe(true);
    expect(ferretsChunks.flat()).toHaveLength(157);
    expect(ferretsChunks).toHaveLength(5);
  });

  it('cuts the ferrets chunks the same as when the ferrets files stand alone, the shape the per-adapter ledger proof measured', () => {
    const alone = chunk(
      '40',
      shard3.filter(file => file.startsWith('packages/core/ferrets/')),
    ).chunks;
    expect(ferretsChunks).toEqual(alone);
    expect(alone.map(files => files.length)).toEqual([31, 34, 76, 8, 8]);
  });

  it('packs the other packages as before: the two plugins left share one chunk, each package whole', () => {
    const others = chunks.filter(
      files => !ferretsChunks.includes(files) && !files.some(file => file.startsWith('packages/app/')),
    );
    expect(others.map(files => files.length)).toEqual([38]);
    expect(others.map(files => [...new Set(files.map(packageOf))])).toEqual([
      ['packages/plugins/codex', 'packages/plugins/streaming'],
    ]);
  });
});
