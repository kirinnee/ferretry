import { type FerretId, projectGroup } from '@ferretry/core-ferrets/contract';
import path from 'node:path';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import {
  mergeConsentOf,
  PROJECT_SETTINGS_CONFIG,
  ProjectAccountsChanged,
  ProjectChanged,
  type ProjectId,
  ProjectRegistered,
  ProjectRemoved,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { kernelFolders } from './adapters/folders.ts';
import { kernelStore } from './adapters/store.ts';
import { type FileIndexDeps, filesRoutes } from './features/files/index.ts';
import type { FerretChange } from './features/files/refresh.ts';
import { absentWhileUnbound } from './features/files/unbound.ts';
import { foldersRoutes } from './features/folders/index.ts';
import { ProjectJobs } from './features/jobs/index.ts';
import { jobRoute } from './features/jobs/routes.ts';
import { reposRoutes } from './features/repos/index.ts';
import { repoOrderRoute } from './features/repos/order.ts';
import { SUGGESTIONS_SCAN_JOB, suggestionsFeature, type SuggestionsWalk } from './features/suggestions/index.ts';
import type { ScanDeps } from './features/repos/scan.ts';
import type { ProjectFolders } from './lib/ports.ts';
import { noteStartedFolder } from './lib/discover.ts';
import { ProjectRegistry } from './lib/registry.ts';
import { archivedStartDecision } from './features/archive/start.ts';
import { archiveRoute, folderRoute, goneRoutes, listRoute, registerRoute, renameRoute } from './lib/routes.ts';
import { removalPreviewRoute, removeRoute } from './features/removal/routes.ts';
import { ProjectRemoval } from './features/removal/service.ts';
import { proposalClearRoute, proposalPutRoute, proposalReadRoute } from './features/settings-copy/routes.ts';
import { SettingsProposals } from './features/settings-copy/service.ts';

/**
 * Projects' daemon half: the registry of folders Ferretry knows by name (`state/projects/projects.json`), the three
 * routes over it, and the `ProjectsPort` Board and the project pickers read. It grants nothing: the folder a ferret may
 * open is checked by the core (`WorkFolders`).
 *
 * `folders`, `repoScan` and `fileIndex` are what a test replaces (a map of folders instead of a machine).
 */
export const implementProjects = (
  folders?: ProjectFolders,
  repoScan?: ScanDeps,
  fileIndex?: FileIndexDeps,
  suggestionWalk?: SuggestionsWalk,
) =>
  implementDaemon(manifest, {
    build: ({ kernel, uses }) => {
      const machine = folders ?? kernelFolders(kernel);
      const registry = new ProjectRegistry({
        store: kernelStore(kernel.state),
        folders: machine,
        clock: kernel.clock,
        newId: () => crypto.randomUUID(),
        registered: id => kernel.events.publish(ProjectRegistered, { id }),
        accountsChanged: id => kernel.events.publish(ProjectAccountsChanged, { id }),
        changed: id => kernel.events.publish(ProjectChanged, { id }),
        removed: async id => {
          kernel.events.publish(ProjectRemoved, { id });
          // The project's settings file goes with it. An absent file is already removed, and a file that cannot be removed now
          // (a held write, a changed disk) must not undo the removal the owner asked for: it is left for them to see.
          await kernel.config.remove(PROJECT_SETTINGS_CONFIG, id).catch(() => undefined);
        },
        // A repeat registration announces nothing new (idempotent) but the folder was named again: its held index is stale.
        reregistered: id => files.refresh.registered(id),
        // A moved project: the held index points at the old folder, and the folder a suggestion names is registered (or not) now.
        moved: id => {
          files.refresh.registered(id);
          kernel.jobs.kick(SUGGESTIONS_SCAN_JOB);
        },
      });
      // A project's settings file moved (an edit, a removal): a copy of it follows. A file that goes with its project says so once, by `projects.removed`.
      kernel.config.watch(PROJECT_SETTINGS_CONFIG, () => {
        for (const name of kernel.config.collection(PROJECT_SETTINGS_CONFIG).keys())
          kernel.events.publish(ProjectChanged, { id: name as ProjectId });
      });
      const ferretsPort = absentWhileUnbound(() => uses.ferrets.current());
      // The folders ferrets ran in come from the ferret list HERE, so the one suggestion predicate judges them like every other source.
      const suggested = suggestionsFeature(kernel, registry, machine, suggestionWalk, repoScan?.browser, async () =>
        ((await ferretsPort()?.list()) ?? [])
          .map(ferret => ({ folder: ferret.folder, lastActivity: ferret.stateAt }))
          .toSorted((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity)),
      );
      // Deleting a project takes its worktrees first and the record last, so the pair of routes share one service.
      const removal = new ProjectRemoval({ registry, ferrets: () => ferretsPort() });
      // Settings another machine proposed for a project are held here until the owner applies or discards them.
      const proposals = new SettingsProposals({ state: kernel.state, now: () => kernel.clock.now() });
      const jobs = new ProjectJobs({ clock: kernel.clock, newId: () => crypto.randomUUID() });
      const files = filesRoutes(kernel, registry, fileIndex, async ferret => {
        // Read through `absentWhileUnbound`: a `ferrets.changed` announced as the daemon comes up lands while the kernel
        // is still building, when `current()` throws instead of answering `undefined` (see ./features/files/unbound.ts).
        const summary = await ferretsPort()?.get(ferret as FerretId);
        return summary?.folder;
      });
      const audited = {
        record: () => {
          const gate = uses.gate.current();
          return gate === undefined ? undefined : async (draft: AuditDraft) => await gate.audit(draft);
        },
        log: kernel.log,
      };
      return {
        // One answer for every route about a project: a deleted one is "gone" (410), not "not found" (404).
        routes: goneRoutes(registry, {
          'GET /v1/projects': listRoute(registry),
          'POST /v1/projects': registerRoute(registry, jobs, {
            home: () => machine.home(),
            record: () => {
              const gate = uses.gate.current();
              return gate === undefined ? undefined : async draft => await gate.audit(draft);
            },
            log: kernel.log,
          }),
          'GET /v1/projects/jobs/:id': jobRoute(jobs),
          'PATCH /v1/projects/:id': renameRoute(registry),
          'POST /v1/projects/:id/archive': archiveRoute(registry, audited, true),
          'POST /v1/projects/:id/unarchive': archiveRoute(registry, audited, false),
          'GET /v1/projects/:id/folder': folderRoute(registry, machine),
          'GET /v1/projects/:id/removal': removalPreviewRoute(removal),
          'DELETE /v1/projects/:id': removeRoute(removal, {
            record: () => {
              const gate = uses.gate.current();
              return gate === undefined ? undefined : async draft => await gate.audit(draft);
            },
            log: kernel.log,
          }),
          ...foldersRoutes(kernel, machine),
          ...reposRoutes(kernel, registry, machine, repoScan, id => files.refresh.registered(id), jobs),
          'PUT /v1/projects/:id/repo-order': repoOrderRoute(registry, (id, repos) =>
            kernel.config.write(PROJECT_SETTINGS_CONFIG, id, { patch: { repos } }),
          ),
          'GET /v1/projects/:id/settings-proposal': proposalReadRoute(registry, proposals),
          'PUT /v1/projects/:id/settings-proposal': proposalPutRoute(registry, proposals, audited),
          'DELETE /v1/projects/:id/settings-proposal': proposalClearRoute(registry, proposals, audited),
          ...suggested.routes,
          ...files.routes,
        }),
        // No watcher (D5): a ferret that stops working in a project, a project registered again or removed refreshes its index.
        subscribers: {
          'ferrets.changed': async change => await files.refresh.ferretChanged(change as FerretChange),
          'projects.registered': payload => {
            kernel.jobs.kick(SUGGESTIONS_SCAN_JOB);
            files.refresh.registered((payload as { id: string }).id);
          },
          'projects.removed': async payload => {
            kernel.jobs.kick(SUGGESTIONS_SCAN_JOB);
            files.refresh.removed((payload as { id: string }).id);
            // Settings waiting for a project that is gone have nobody to confirm them.
            await proposals.clear((payload as { id: string }).id as ProjectId).catch(() => undefined);
          },
        },
        // The folders a governed device may start a ferret in as an ordinary act (Ferrets reads this, never the registry).
        hooks: {
          // A new ferret in an archived project is refused with the way to unarchive it; a resume is not a new ferret.
          'start.decide': async input => archivedStartDecision(await registry.list(), input),
          'launch.roots:projects': {
            roots: async () =>
              (await registry.list()).flatMap(project => [
                project.path,
                ...(project.extraRepos ?? []).map(extra => extra.path),
              ]),
            // The repository list is asked by project id; the directory is the one registration recorded, never a caller's.
            repository: async (project, commonDirectory) => {
              const found = await registry.find(project as ProjectId);
              if (found === undefined) return undefined;
              if (commonDirectory !== undefined && commonDirectory !== found.git?.commonDirectory) {
                const extra = found.extraRepos?.find(extra => path.join(extra.path, '.git') === commonDirectory);
                if (extra !== undefined)
                  return { folder: extra.path, commonDirectory, worktreeGroup: projectGroup(found) };
                const repo = found.repos?.find(repo => path.join(found.path, repo.path, '.git') === commonDirectory);
                return repo === undefined
                  ? undefined
                  : { folder: path.join(found.path, repo.path), commonDirectory, worktreeGroup: projectGroup(found) };
              }
              return found.git === undefined
                ? undefined
                : {
                    folder: found.path,
                    commonDirectory: found.git.commonDirectory,
                    worktreeGroup: projectGroup(found),
                  };
            },
          },
          // A ferret started in a repository nobody registered: the folder is suggested, never registered.
          'ferret.started': async started => await noteStartedFolder(started, machine, registry, suggested.suggestions),
        },
        provides: {
          projects: {
            list: () => registry.list(),
            find: id => registry.find(id),
            register: request => registry.register(request),
            remove: id => registry.remove(id),
            mergeConsent: async id => mergeConsentOf(kernel.config.collection(PROJECT_SETTINGS_CONFIG).get(id)),
            settings: async id => kernel.config.collection(PROJECT_SETTINGS_CONFIG).get(id),
            setAccounts: (id, accounts) => registry.setAccounts(id, accounts),
          },
        },
      };
    },
  });

export default implementProjects();
