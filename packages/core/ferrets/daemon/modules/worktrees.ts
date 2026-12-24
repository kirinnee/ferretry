import type { MonotonicClockPort } from '../lib/session/health/types.ts';
import { quarantinePath } from '../adapters/worktrees/quarantine.ts';
import { isWithinDirectory } from '../lib/worktrees/policy.ts';
import type { Clock, RouteHandler, StatePort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { type GitByteSpawn, KernelGitRunner } from '../adapters/git/runner.ts';
import {
  GitWorktreeGateway,
  KernelWorktreeClock,
  ManagedWorktreeAdapter,
  StateManagedWorktreeRegistry,
  WorktreeOperationQueue,
} from '../adapters/worktrees/index.ts';
import { type WorktreeRouteKey, type WorktreeSubsystem, worktreeRoutes } from '../lib/runtime/mounts/worktrees.ts';
import {
  type ManagedWorktreeOperations,
  ManagedWorktreeService,
  WorktreeError,
  type WorktreeSessionFact,
} from '../lib/worktrees/index.ts';
import { RepoWorktreeLister } from '../lib/worktrees/repo-list.ts';
import type { WorktreeDirectoryPinner, WorktreeFileSystem } from '../lib/worktrees/ports.ts';
import { GitRepoWorktreeRows } from '../adapters/worktrees/repo-git.ts';
import type {
  CreatedWorktree,
  ProjectRepository,
  RepoWorktreeListResponse,
  RunWorktreeRequestSchema,
} from '../../contract/index.ts';
import path from 'node:path';
import type { z } from 'zod';
import type { RepoCheckoutPin, RepoPathCheck, RepoWorktreeAccess } from '../adapters/worktrees/repo-access.ts';
import { InPlaceWorktrees } from '../adapters/worktrees/in-place.ts';
import { ProjectWorktreeMoves } from '../adapters/worktrees/project-move.ts';
import { RetainedQuarantine } from '../adapters/worktrees/retained-quarantine.ts';
import { WorktreeTrash } from '../lib/worktrees/trash.ts';
import { verifyTrashIntegrity, verifyTrashStatus } from '../adapters/worktrees/trash-status.ts';
import type { ProjectListPaths, RepoListScope } from '../lib/runtime/mounts/repo-list-gate.ts';

/**
 * Managed worktrees: the checkouts this daemon creates and removes (`/v1/worktrees`), and the evidence a removal is
 * refused on. Today's `daemon/bin/modules/worktrees.ts`, built inside Ferrets' `build(ctx)`. The service is inert
 * until a request: no jobs, no releases.
 */

/**
 * The host IO the Git operations need: byte-level Git, the managed root's file system, and the directory pinner.
 * A current host without authority for a managed root supplies no IO; every mutation then refuses `no_managed_root`.
 */
export interface WorktreeHostIo {
  readonly repoAccess: RepoWorktreeAccess;
  readonly git: GitByteSpawn;
  readonly fileSystem: WorktreeFileSystem;
  readonly pinner: WorktreeDirectoryPinner;
  /** Where managed checkouts live (inside the `worktrees` root). */
  readonly managedRoot: string;
}

/** What the worktrees module is built from. */
export interface WorktreesNeeds {
  readonly monotonic?: MonotonicClockPort;
  readonly trashSessions?: (
    owners: readonly string[],
    ownersOnly?: true,
  ) => Promise<readonly WorktreeSessionFact[] | undefined>;
  readonly trashKept?: (path: string, reason: string) => void;
  readonly processInUse?: (folder: string) => Promise<boolean | undefined>;
  readonly stateHomeHolding?: (folder: string) => Promise<string | undefined>;
  readonly state: StatePort;
  /** The SAME clock the Git adapter stamps records with. */
  readonly clock: Clock;
  readonly io?: WorktreeHostIo;
  /**
   * The host IO that may ALSO read these folders (read-only): the ones a registered project's own record names. Only the
   * repository listing asked about a project uses it.
   */
  readonly ioFor?: (folders: readonly string[]) => WorktreeHostIo | undefined;
  /**
   * The repository a REGISTERED project records, looked up by id in the daemon's own project registry (`undefined`: no such
   * project, or Projects is not running). A client names the project; it never names the directory.
   */
  readonly projectRepository?: (project: string, commonDirectory?: string) => Promise<ProjectRepository | undefined>;
  /** The folders of the registered projects, so a repository named by path inside one needs no passkey to list. */
  readonly projectRoots?: () => Promise<readonly string[]>;
  readonly projectPaths?: ProjectListPaths;
  /**
   * Which ferrets are standing in which folders (from Ferrets' registry). `undefined` when unreadable, which the
   * domain turns into an un-forceable refusal.
   */
  readonly sessions: () => Promise<readonly WorktreeSessionFact[] | undefined>;
  /**
   * Which shells are still in a checkout (the terminal runtime). Terminals is a plugin Ferrets cannot read
   * (§2.1), so the feature asks what it contributes to `terminal.roots`; `undefined` is unknown: a read still succeeds and a destructive write
   * still refuses.
   */
  readonly terminalRoots: () => Promise<readonly string[] | undefined>;
  readonly withTerminalRemoval?: <T>(path: string, remove: () => Promise<T>) => Promise<T>;
  readonly withFerretMove?: <T>(path: string, move: () => Promise<T>) => Promise<T>;
  /** Opaque ids for ownership tokens (today: `crypto.randomUUID`). */
  readonly newId: () => string;
}

export interface BuiltWorktrees {
  readonly trash: WorktreeTrash | undefined;
  readonly service: ManagedWorktreeService;
  /** Git's read side over this daemon's host IO (a fork asks whether a folder is a checkout and where its HEAD is); `undefined` while this daemon hosts none. */
  readonly gateway: GitWorktreeGateway | undefined;
  /** Where managed checkouts live; `undefined` while this daemon hosts none. */
  readonly managedRoot: string | undefined;
  /** Every worktree of the repository whose common directory this is (the repository listing). */
  readonly listRepo: (
    commonDirectory: string,
    scope?: RepoListScope,
    only?: string,
  ) => Promise<RepoWorktreeListResponse>;
  /** Every worktree of the repository a registered project records; an unknown project is refused. */
  readonly listProjectRepo: (project: string, commonDirectory?: string) => Promise<RepoWorktreeListResponse>;
  /** A checkout for a task's rounds, from the folder and into the group the registered project's own record names. */
  readonly createForProject: (request: z.output<typeof RunWorktreeRequestSchema>) => Promise<CreatedWorktree>;
  readonly routes: { readonly [K in WorktreeRouteKey]: RouteHandler };
}

/** Operations for a daemon with no managed root: the service refuses before it would ever call one. */
const NO_HOST_OPERATIONS: ManagedWorktreeOperations = new Proxy({} as ManagedWorktreeOperations, {
  get: () => async () => {
    throw new WorktreeError('no_managed_root', 'this daemon hosts no managed worktrees');
  },
});

/** A scoped row never escalates on its own: unauthorized metadata is omitted before host IO. */
const metadataCheck = (scope?: RepoListScope): RepoPathCheck | undefined =>
  scope === undefined || scope.full
    ? undefined
    : async folder => {
        if (!(await scope.contains(folder)))
          throw new WorktreeError('invalid_common_directory', 'repository metadata is outside the authorized projects');
      };

export function buildWorktrees(needs: WorktreesNeeds): BuiltWorktrees {
  const clock = new KernelWorktreeClock(needs.clock);
  const io = needs.io;
  const runner = io === undefined ? undefined : new KernelGitRunner(io.git);
  const gateway =
    io === undefined || runner === undefined ? undefined : new GitWorktreeGateway(runner, io.fileSystem, clock);
  const baseOperations: ManagedWorktreeOperations =
    io === undefined || runner === undefined || gateway === undefined
      ? NO_HOST_OPERATIONS
      : new ManagedWorktreeAdapter(gateway, io.fileSystem, clock, new WorktreeOperationQueue(), io.pinner);
  const inPlace =
    io === undefined || runner === undefined
      ? undefined
      : new InPlaceWorktrees(
          baseOperations,
          new KernelGitRunner(io.git, { killOnOutputLimit: true }),
          io.repoAccess,
          io.fileSystem,
          clock,
          needs.stateHomeHolding ??
            (async () => {
              throw new WorktreeError('verification_failed', 'the state home fence is unavailable');
            }),
        );
  const operations = inPlace?.operations() ?? baseOperations;
  // The evidence is read through the SAME collaborators the rest of the daemon serves from, so a refusal to
  // remove a checkout because a ferret or a shell is still in it cites the very records the client would see if
  // it asked. BOTH READS ANSWER `undefined` RATHER THAN THROWING, and neither swallows the failure: the domain
  // turns an absent answer into an un-forceable refusal, so a read still succeeds and a destructive write still
  // refuses.
  const registry = new StateManagedWorktreeRegistry(needs.state);
  const service = new ManagedWorktreeService(
    registry,
    operations,
    { sessions: async () => await needs.sessions().catch(() => undefined) },
    {
      roots: async () => await needs.terminalRoots().catch(() => undefined),
      ...(needs.withTerminalRemoval === undefined ? {} : { withRemoval: needs.withTerminalRemoval }),
    },
    // The SAME clock the Git adapter stamps records with, so an intent this daemon writes before a mutation and
    // the record it writes after cannot disagree about when.
    clock,
    { next: needs.newId },
    io?.managedRoot,
    inPlace === undefined
      ? undefined
      : async (folder, token, planned) => await inPlace.adoptExisting(folder, token, planned),
  );
  const readTrashSessions = async (owners: readonly string[] = [], ownersOnly?: true) =>
    await (needs.trashSessions === undefined ? needs.sessions() : needs.trashSessions(owners, ownersOnly)).catch(
      () => undefined,
    );
  const trash =
    io === undefined
      ? undefined
      : new WorktreeTrash({
          registry,
          operations,
          clock,
          managedRoot: io.managedRoot,
          sessions: { sessions: readTrashSessions },
          kept: needs.trashKept,
          withFerretMove: needs.withFerretMove,
          terminals: {
            roots: async () => await needs.terminalRoots().catch(() => undefined),
            ...(needs.withTerminalRemoval === undefined ? {} : { withRemoval: needs.withTerminalRemoval }),
          },
          processInUse: needs.processInUse ?? (async () => undefined),
          disk: new RetainedQuarantine(
            io.fileSystem,
            needs.processInUse ?? (async () => undefined),
            entry => verifyTrashStatus(gateway!, io.pinner, entry),
            async entry => {
              const folder = quarantinePath(entry);
              const [sessions, terminals] = await Promise.all([
                readTrashSessions(entry.ownerSessionId === undefined ? [] : [entry.ownerSessionId], true),
                needs.terminalRoots().catch(() => undefined),
              ]);
              if (sessions === undefined || terminals === undefined)
                throw new WorktreeError('unsafe_remove', 'held checkout kept: ferret or terminal list is unreadable');
              if (sessions.some(session => isWithinDirectory(folder, session.cwd)))
                throw new WorktreeError('unsafe_remove', 'a ferret is inside the held checkout; kept');
              if (terminals.some(root => isWithinDirectory(folder, root)))
                throw new WorktreeError('unsafe_remove', 'a live terminal is inside the held checkout; kept');
            },
            needs.monotonic,
            needs.withFerretMove === undefined
              ? undefined
              : async (folder, remove) =>
                  await needs.withFerretMove!(folder, async () =>
                    needs.withTerminalRemoval === undefined
                      ? await remove()
                      : await needs.withTerminalRemoval(folder, remove),
                  ),
            entry => verifyTrashIntegrity(gateway!, io.pinner, entry),
          ),
          exclusive: act => service.runExclusive(act),
        });
  // The repository listing reads the managed list's own inspection, the registry and the fleet, and writes nothing.
  const listFrom = async (
    host: WorktreeHostIo | undefined,
    commonDirectory: string,
    scope?: RepoListScope,
    only?: string,
  ): Promise<RepoWorktreeListResponse> => {
    if (host === undefined || runner === undefined)
      throw new WorktreeError('no_managed_root', 'this daemon hosts no managed worktrees');
    const io = host;
    const reader = new GitRepoWorktreeRows(
      new KernelGitRunner(io.git, { killOnOutputLimit: true }),
      io.repoAccess,
      metadataCheck(scope),
    );
    const lister = new RepoWorktreeLister({
      rows: async (directory, signal) => await reader.rows(directory, signal),
      ...(scope === undefined || scope.full
        ? {}
        : {
            include: async (folder: string) => {
              if (!(await scope.contains(folder))) return false;
              try {
                const checkout = await reader.holdCheckout(folder);
                try {
                  await checkout.verify();
                  return true;
                } finally {
                  await checkout.close();
                }
              } catch {
                return false;
              }
            },
          }),
      examine: async (input, signal) =>
        await reader.inCheckout(
          input.managed.path,
          signal,
          async scoped =>
            await new ManagedWorktreeAdapter(
              new GitWorktreeGateway(scoped, io.fileSystem, clock),
              io.fileSystem,
              clock,
              new WorktreeOperationQueue(),
              io.pinner,
            ).examine(input),
        ),
      records: async () => {
        const state = await registry.read();
        return state.worktrees.map(record => ({ ...record, commonDirectory: record.commonDir }));
      },
      sessions: async () => {
        const sessions = await needs.sessions();
        if (scope === undefined || scope.full || sessions === undefined) return sessions;
        const permitted = await Promise.all(sessions.map(session => scope.contains(session.cwd)));
        return sessions.filter((_session, index) => permitted[index]);
      },
      managedRoot: io.managedRoot,
      clock: {
        nowMs: () => needs.clock.nowMs(),
        sleep: async (ms, signal) => await needs.clock.sleep(milliseconds(ms), signal),
      },
    });
    try {
      return await lister.list(commonDirectory, only);
    } finally {
      await reader.close();
    }
  };
  const listRepo = async (
    commonDirectory: string,
    scope?: RepoListScope,
    only?: string,
  ): Promise<RepoWorktreeListResponse> => {
    await scope?.require(commonDirectory);
    return await listFrom(io, commonDirectory, scope, only);
  };
  const projectHost = async (project: string, commonDirectory?: string, scope?: RepoListScope) => {
    const recorded = await needs.projectRepository?.(project, commonDirectory);
    if (
      recorded === undefined ||
      needs.ioFor === undefined ||
      (commonDirectory !== undefined && commonDirectory !== recorded.commonDirectory)
    )
      throw new WorktreeError('invalid_common_directory', 'no registered project has that id');
    await scope?.require(recorded.folder);
    await scope?.require(recorded.commonDirectory);
    // What the registration recorded, nothing the caller sent: the project's folder, the common directory, and the main
    // checkout beside it (the directory above a `.git` folder).
    const folders = [recorded.folder, recorded.commonDirectory];
    if (path.basename(recorded.commonDirectory) === '.git') folders.push(path.dirname(recorded.commonDirectory));
    const host = needs.ioFor(folders);
    if (host === undefined) throw new WorktreeError('no_managed_root', 'this daemon hosts no managed worktrees');
    // V-B3c: prove the registered folder itself, including a linked checkout whose common directory never moved.
    const authorize = metadataCheck(scope);
    const repository = await host.repoAccess.repository(recorded.commonDirectory, authorize);
    try {
      await authorize?.(recorded.folder);
      const directory = await host.pinner.pin(recorded.folder);
      let checkout: RepoCheckoutPin | undefined;
      try {
        if (directory.rootReal !== path.resolve(recorded.folder)) throw new Error('project folder was replaced');
        if (authorize !== undefined) {
          // Registration can name a subfolder. Prove its nearest checkout, checking every ancestor BEFORE host IO.
          let folder = recorded.folder;
          for (;;) {
            await authorize(folder);
            if ((await host.fileSystem.type(path.join(folder, '.git'))) !== 'missing') break;
            const parent = path.dirname(folder);
            if (parent === folder) throw new Error('project has no authorized checkout');
            folder = parent;
          }
          checkout = await host.repoAccess.checkout(folder, repository, authorize);
          await checkout.verify();
        }
        const proof = await new KernelGitRunner(host.git).run({
          cwd: directory.policyCwd,
          ...(checkout === undefined ? {} : { gitMetadata: checkout.gitMetadata }),
          args: [
            ...(checkout === undefined ? [] : [`--git-dir=${checkout.gitDirectory}`, '--work-tree=.']),
            'rev-parse',
            '--path-format=absolute',
            '--git-common-dir',
          ],
        });
        if (
          proof.exitCode !== 0 ||
          proof.stdoutTruncated ||
          proof.timedOut ||
          new TextDecoder().decode(proof.stdout).trim() !== recorded.commonDirectory
        )
          throw new Error('project repository changed');
        await checkout?.verify();
        await repository.verify();
      } finally {
        await checkout?.close();
        await directory.close();
      }
    } catch {
      throw new WorktreeError('invalid_common_directory', 'the registered project folder identity changed');
    } finally {
      await repository.close();
    }
    return { host, recorded };
  };
  const createForProject = async (request: z.output<typeof RunWorktreeRequestSchema>): Promise<CreatedWorktree> =>
    await service.createLocated(async () => {
      if (io === undefined) throw new WorktreeError('no_managed_root', 'this daemon hosts no managed worktrees');
      const { recorded } = await projectHost(request.project, request.commonDirectory);
      if (recorded.worktreeGroup === undefined)
        throw new WorktreeError('invalid_group', 'the project has no folder for its worktrees');
      // The project's record lets this daemon READ those folders. Making a checkout writes into the repository, which only the
      // folder of a ferret on record allows: said here in words, before anything is declared or made.
      try {
        for (const folder of [recorded.folder, recorded.commonDirectory]) await (await io.pinner.pin(folder)).close();
      } catch {
        throw new WorktreeError(
          'project_unreachable',
          `no ferret on record works in ${path.dirname(recorded.commonDirectory)}, so this daemon may not make a worktree from it`,
        );
      }
      return {
        sourcePath: recorded.folder,
        commonDir: recorded.commonDirectory,
        group: recorded.worktreeGroup,
        branch: request.branch,
        base: request.base,
      };
    });
  const moves = new ProjectWorktreeMoves(needs, registry, projectHost);
  const listProjectRepo = async (
    project: string,
    commonDirectory?: string,
    scope?: RepoListScope,
  ): Promise<RepoWorktreeListResponse> => {
    const { host, recorded } = await projectHost(project, commonDirectory, scope);
    if (scope?.full === true) await service.runExclusive(async () => await moves.reconcile(recorded.commonDirectory));
    const list = await listFrom(host, recorded.commonDirectory, scope);
    return scope?.full === true ? await moves.offers(project, list) : list;
  };
  const subsystem: WorktreeSubsystem = {
    listTrashed: async () => {
      if (trash === undefined) throw new WorktreeError('no_managed_root', 'this daemon hosts no managed worktrees');
      return await trash.list();
    },
    restoreWorktree: async path => {
      if (trash === undefined) throw new WorktreeError('no_managed_root', 'this daemon hosts no managed worktrees');
      await trash.restore(path);
    },
    list: async () => await service.list(),
    checkRemoval: async (path, cwd) => await service.checkRemoval(path, cwd),
    remove: async request => await service.remove(request),
    create: async request => await service.create(request),
    adopt: async request => await service.adopt(request.path),
    listRepo,
    listProjectRepo,
    ...(needs.projectRoots === undefined ? {} : { projectRoots: needs.projectRoots }),
    ...(needs.projectPaths === undefined ? {} : { projectPaths: needs.projectPaths }),
    moveProject: async request => await service.runExclusive(async () => await moves.move(request)),
  };
  return {
    trash,
    service,
    gateway,
    managedRoot: io?.managedRoot,
    listRepo,
    listProjectRepo,
    createForProject,
    routes: worktreeRoutes(subsystem),
  };
}
