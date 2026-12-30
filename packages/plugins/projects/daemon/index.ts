import { hasLocalFolder } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import {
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
import { afterMove, MoveConfirmations } from './features/folders/moved.ts';
import { absentWhileUnbound } from './features/files/unbound.ts';
import { foldersRoutes } from './features/folders/index.ts';
import { ProjectJobs } from './features/jobs/index.ts';
import { jobRoute } from './features/jobs/routes.ts';
import { copyPort } from './features/copy-port/index.ts';
import { reposRoutes } from './features/repos/index.ts';
import { sshHostOf } from './features/repos/ssh-alias.ts';
import { repoOrderRoute } from './features/repos/order.ts';
import { SUGGESTIONS_SCAN_JOB, suggestionsFeature, type SuggestionsWalk } from './features/suggestions/index.ts';
import type { ScanDeps } from './features/repos/scan.ts';
import type { ProjectFolders } from './lib/ports.ts';
import { noteStartedFolder } from './lib/discover.ts';
import { ProjectRegistry } from './lib/registry.ts';
import { startDecision } from './features/archive/start.ts';
import { launchRoots } from './features/launch-roots.ts';
import { askTitle } from './features/ask-title.ts';
import { folderToolsParts } from './features/folder-tools.ts';
import { kernelDirenvPresent, kernelLinkedWorktree } from './adapters/folder-tools.ts';
import { archiveRoute, folderRoute, goneRoutes, listRoute, registerRoute, renameRoute } from './lib/routes.ts';
import { removalPreviewRoute, removeRoute } from './features/removal/routes.ts';
import { ProjectRemoval } from './features/removal/service.ts';
import { settingsCopyFeature } from './features/settings-copy/index.ts';
import { projectsPort } from './projects-port.ts';
import { projectReferenceProvider } from './lib/reference-catalog.ts';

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
      const confirmations = new MoveConfirmations();
      const registry = new ProjectRegistry({
        store: kernelStore(kernel.state),
        folders: machine,
        clock: kernel.clock,
        hostOf: sshHostOf(kernel.spawn),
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
        // A moved project: the held index and the suggestion scan are refreshed, and Ferrets' worktree records follow the folder.
        moved: afterMove({
          confirmations,
          refresh: () => files.refresh,
          kernel,
          ferrets: () => uses.ferrets.current(),
          isFolder: folder => machine.isDirectory(folder),
        }),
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
          .filter(hasLocalFolder)
          .map(ferret => ({ folder: ferret.folder, lastActivity: ferret.stateAt }))
          .toSorted((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity)),
      );
      // Deleting a project takes its worktrees first and the record last, so the pair of routes share one service.
      const removal = new ProjectRemoval({ registry, ferrets: () => ferretsPort() });
      const jobs = new ProjectJobs({ clock: kernel.clock, newId: () => crypto.randomUUID() });
      const files = filesRoutes(
        kernel,
        registry,
        fileIndex,
        async ferret => {
          // Read through `absentWhileUnbound`: a `ferrets.changed` announced as the daemon comes up lands while the kernel
          // is still building, when `current()` throws instead of answering `undefined` (see ./features/files/unbound.ts).
          const summary = await ferretsPort()?.get(ferret as FerretId);
          return summary?.folder;
        },
        () => ferretsPort(),
      );
      const audited = {
        record: () => {
          const gate = uses.gate.current();
          return gate === undefined ? undefined : async (draft: AuditDraft) => await gate.audit(draft);
        },
        log: kernel.log,
      };
      const settingsCopy = settingsCopyFeature(kernel, registry, audited);
      return {
        // One answer for every route about a project: a deleted one is "gone" (410), not "not found" (404).
        routes: goneRoutes(registry, {
          'GET /v1/projects': listRoute(registry),
          'POST /v1/projects': registerRoute(registry, jobs, { home: () => machine.home(), ...audited }),
          'GET /v1/projects/jobs/:id': jobRoute(jobs),
          'PATCH /v1/projects/:id': renameRoute(registry),
          'POST /v1/projects/:id/archive': archiveRoute(registry, audited, true),
          'POST /v1/projects/:id/unarchive': archiveRoute(registry, audited, false),
          'GET /v1/projects/:id/folder': folderRoute(registry, machine),
          'GET /v1/projects/:id/removal': removalPreviewRoute(removal),
          'DELETE /v1/projects/:id': removeRoute(removal, audited),
          ...foldersRoutes(kernel, machine),
          ...reposRoutes(kernel, registry, machine, repoScan, id => files.refresh.registered(id), jobs, confirmations),
          'PUT /v1/projects/:id/repo-order': repoOrderRoute(registry, (id, repos) =>
            kernel.config.write(PROJECT_SETTINGS_CONFIG, id, { patch: { repos } }),
          ),
          ...settingsCopy.routes,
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
            await settingsCopy.onRemoved((payload as { id: string }).id as ProjectId);
          },
        },
        // The folders a governed device may start a ferret in as an ordinary act (Ferrets reads this, never the registry).
        hooks: {
          // A new ferret in an archived project is refused with the way to unarchive it; a resume is not a new ferret.
          // A damaged projects file refuses the start with a sentence that names the file and the fix.
          'start.decide': async input =>
            await startDecision(
              () => registry.list(),
              input,
              folder => machine.gitCommonDirectory(folder),
              () => machine.home(),
            ),
          'config.ask-title:projects': askTitle(registry),
          'launch.roots:projects': launchRoots(
            registry,
            id => kernel.config.collection(PROJECT_SETTINGS_CONFIG).get(id),
            folder => machine.gitCommonDirectory(folder),
            () => machine.home(),
          ),
          // ONE instruction for a ferret in a project folder with no repository of its own, or in a linked worktree (never required).
          'launch.parts': () => [
            {
              id: 'projects-folder-tools',
              item: folderToolsParts({
                projects: () => registry.list(),
                commonDirectoryOf: folder => machine.gitCommonDirectory(folder),
                linkedWorktree: kernelLinkedWorktree(kernel),
                home: () => machine.home(),
                direnvPresent: kernelDirenvPresent(kernel),
              }),
            },
          ],
          // The `+` menu of a ferret's composer (reference.catalog): the machine's projects, by handle.
          'reference.catalog:+': projectReferenceProvider(() => registry.list()),
          // A ferret started in a repository nobody registered: the folder is suggested, never registered.
          'ferret.started': async started => await noteStartedFolder(started, machine, registry, suggested.suggestions),
        },
        provides: {
          projects: projectsPort(
            registry,
            kernel.config,
            folder => machine.gitCommonDirectory(folder),
            () => machine.home(),
            copyPort(kernel, registry, machine, repoScan, id => files.refresh.registered(id)),
          ),
        },
      };
    },
  });

export default implementProjects();
