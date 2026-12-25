import { randomUUID } from 'node:crypto';
import { gitAdvice, PACKAGE_MANAGER_PROGRAMS } from '@ferretry/std';
import type { FerretId } from '@ferretry/kernel/contract';
import { createKernelWorktreeHostIo } from '../adapters/worktrees/kernel-host-io.ts';
import { liveTerminalRoots, withTerminalRemoval } from '../lib/worktrees/terminal-roots.ts';
import { refuse } from '../lib/runtime/mounts/worktrees.ts';
import { buildWorktrees } from '../modules/worktrees.ts';
import { WORKTREE_TRASH_KEEP_MS } from '../lib/worktrees/trash-policy.ts';
import type { WorktreeSessionFact } from '../lib/worktrees/service.ts';
import type { FerretSummary } from '../../contract/index.ts';
import { worktreeProcessInUse } from '../adapters/worktrees/process-use.ts';
import { TrashWorktreeRequestSchema } from '../../contract/worktree-trash.ts';
import {
  hasLocalFolder,
  GuardedWorktreeRemovalRequestSchema,
  ProjectWorktreeRemovalRequestSchema,
  LAUNCH_ROOTS_KEY,
  LaunchRoots,
  TerminalRoots,
  type FerretsApi,
} from '../../contract/index.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

const sessionFact = (ferret: FerretSummary & { readonly folder: string }): WorktreeSessionFact => ({
  id: ferret.id,
  cwd: ferret.folder,
  status: ferret.state === 'stopped' ? 'stopped' : 'running',
  mode: ferret.mode,
  birth: ferret.birth,
  machine: ferret.machine,
  ...(ferret.state === 'stopped' ? { finishedAt: ferret.stateAt } : { activity: ferret.state }),
});

function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, hooks, registry, ready, late } = f;
  // Managed worktrees (today's worktrees module). Its Git and disk IO is the kernel's roots and spawn: the `worktrees` root
  // (`<home>-worktrees`) is the managed folder, and a repository a checkout is made from is reached through the `work`
  // root of the ferret standing in it. A host whose `worktrees` root names no folder hosts none, and every route says so.
  const hostInputs = {
    worktrees: kernel.roots.root('worktrees'),
    work: (ferret: FerretId) => kernel.roots.root('work', { ferret }),
    ferrets: () =>
      registry
        .list()
        .filter(hasLocalFolder)
        .map(ferret => ({ id: ferret.id, folder: ferret.folder })),
    spawn: kernel.spawn,
    // Git is missing: name the line of the package manager that IS here (looked up by name, never run).
    gitAdvice: async () => {
      const there = new Set<string>();
      for (const program of PACKAGE_MANAGER_PROGRAMS)
        if ((await kernel.paths.which(program).catch(() => undefined)) !== undefined) there.add(program);
      const platform = kernel.hostFacts.platform;
      return gitAdvice(
        program => there.has(program),
        platform === 'linux' || platform === 'darwin' ? platform : 'other',
      );
    },
  };
  const worktreeIo = createKernelWorktreeHostIo(hostInputs);
  const worktrees = buildWorktrees({
    ...(worktreeIo === undefined ? {} : { io: worktreeIo }),
    // A listing asked about a registered project may also read the folders its record names (read-only, `imports`).
    ioFor: folders =>
      createKernelWorktreeHostIo({
        ...hostInputs,
        registered: { folders, root: folder => kernel.roots.root('imports', { subfolder: folder }) },
      }),
    // The project registry is Projects'; Ferrets asks it by id through `launch.roots` and never reads a path from the caller.
    projectRepository: async (project, commonDirectory) => {
      const found = hooks.provider(LaunchRoots, LAUNCH_ROOTS_KEY);
      return found === 'unavailable' ? undefined : await found.repository?.(project, commonDirectory);
    },
    projectRoots: async () => {
      const found = hooks.provider(LaunchRoots, LAUNCH_ROOTS_KEY);
      return found === 'unavailable' ? [] : await found.roots();
    },
    projectPaths: {
      home: kernel.paths.home(),
      realPath: async folder => {
        const root = kernel.roots.root('imports', { subfolder: folder });
        const own = root.resolve('.');
        if (!own.ok) throw new Error('the project folder cannot be resolved');
        return await root.realPath(own.value);
      },
    },
    state: kernel.state,
    processInUse: folder => worktreeProcessInUse(kernel.hostFacts, folder),
    trashKept: (path, reason) => kernel.log.info('worktree.trash_kept', { path, reason }),
    trashSessions: async (owners, ownersOnly) => {
      await ready();
      if (!(await f.service.rosterComplete()) || !(await f.lineageFlush())) return undefined;
      const all = registry.list().filter(row => !registry.lineage.isPurged(row.id));
      for (const row of registry.lineage.archivedRows()) {
        const ended = row.state === 'stopped' && Number.isFinite(row.endedAtMs);
        const old = ended && kernel.clock.nowMs() - row.endedAtMs! > WORKTREE_TRASH_KEEP_MS;
        // Purge holds launch admission and reads current live rows plus its recorded owner. A known archived
        // non-owner cannot launch; a non-terminal or incomplete archive still has to be read and proved.
        if ((old || (ownersOnly && ended)) && !owners.includes(row.id)) continue;
        const summary = await f.archivedSummary(row.id);
        if (summary === undefined) {
          if (!old || owners.includes(row.id)) return undefined;
          continue;
        }
        all.push(summary);
      }
      return all.filter(hasLocalFolder).map(sessionFact);
    },
    clock: kernel.clock,
    stateHomeHolding: async folder => await kernel.paths.stateHomeHolding(folder),
    sessions: async () => {
      await ready();
      // A ferret standing in a folder, as today's session directory reported it: stopped ferrets are finished.
      return registry.list().filter(hasLocalFolder).map(sessionFact);
    },
    terminalRoots: async () => await liveTerminalRoots(hooks.contributions(TerminalRoots).map(entry => entry.item)),
    withFerretMove: async (path, move) => {
      f.relocations.assertFolder(path, true);
      return await f.service.withWorktreeMove(path, move);
    },
    withTerminalRemoval: async (path, remove) => {
      f.relocations.assertFolder(path, true);
      return await withTerminalRemoval(
        hooks.contributions(TerminalRoots).map(entry => entry.item),
        path,
        remove,
      );
    },
    newId: () => randomUUID(),
  });
  late.worktrees = worktrees;

  // The repository listing is also a read other plugins make (Projects' worktrees section): the same refusals, as ApiErrors.
  return {
    routes: worktrees.routes,
    port: {
      checkWorktreeTrash: async path => await worktrees.service.checkRemoval(path, undefined, true, true).catch(refuse),
      ...(worktrees.trash === undefined
        ? {}
        : {
            worktreeTrashCandidates: async () => await worktrees.trash!.candidates().catch(refuse),
            trashWorktree: async (request, authorization) =>
              await worktrees.trash!.trash(TrashWorktreeRequestSchema.parse(request), authorization).catch(refuse),
            listTrashed: async () => await worktrees.trash!.list().catch(refuse),
            restoreWorktree: async path => await worktrees.trash!.restore(path).catch(refuse),
            purgeTrashed: async authorization => await worktrees.trash!.purge(authorization).catch(refuse),
          }),
      repoWorktrees: async (commonDir, only) => await worktrees.listRepo(commonDir, undefined, only).catch(refuse),
      checkWorktreeRemoval: async (path, cwd) => await worktrees.service.checkRemoval(path, cwd, true).catch(refuse),
      removeWorktree: async request =>
        await worktrees.service
          .remove({
            ...GuardedWorktreeRemovalRequestSchema.parse(request),
            overrides: [],
            deleteBranch: true,
            confirmations: ['delete_preexisting_branch', 'delete_unmerged_branch'],
          })
          .catch(refuse),
      // Projects deleting a project: the checkout goes with the losses the person accepted; the branch stays in the repository.
      removeProjectWorktree: async request =>
        await worktrees.service
          .remove({
            ...ProjectWorktreeRemovalRequestSchema.parse(request),
            deleteBranch: false,
            confirmations: [],
          })
          .catch(refuse),
    },
  };
}

/** Only Tidy may apply its configure-gated, exact-head merged-worktree decision; only Projects may remove a deleted project's worktrees. */
export function worktreePortFor(needer: string, port: Partial<FerretsApi>): Partial<FerretsApi> {
  const {
    removeWorktree,
    removeProjectWorktree,
    trashWorktree,
    listTrashed,
    restoreWorktree,
    purgeTrashed,
    worktreeTrashCandidates,
    ...reads
  } = port;
  return {
    ...reads,
    ...(needer === 'tidy' && removeWorktree !== undefined ? { removeWorktree } : {}),
    ...(needer === 'tidy' && trashWorktree !== undefined ? { trashWorktree } : {}),
    ...(needer === 'warden' && worktreeTrashCandidates !== undefined ? { worktreeTrashCandidates } : {}),
    ...(needer === 'warden' && purgeTrashed !== undefined ? { purgeTrashed } : {}),
    ...(needer === 'projects' && removeProjectWorktree !== undefined ? { removeProjectWorktree } : {}),
  };
}

export default { id: 'worktrees', register } satisfies FerretsFeature;
