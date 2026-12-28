import type { FerretId } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { instantFromEpochMs } from '@ferretry/std';
import type { ToolsApi, ToolPackage } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { AsksNeeds, AsksOpenNeeds } from './adapters/asks-needs.ts';
import { RootBuildFolders, StateApprovals, StateKeptBuilds } from './adapters/kept-files.ts';
import { KeptBuilds } from './lib/update/kept.ts';
import { ConfigInstallFiles } from './adapters/config-install-files.ts';
import { NixFacts } from './adapters/nix-facts.ts';
import { NixPrograms } from './adapters/nix-programs.ts';
import { RootShimFolders } from './adapters/root-shims.ts';
import { StatePackageFiles } from './adapters/state-package-files.ts';
import { ChannelPackageList } from './adapters/channel-package-list.ts';
import { StatePackageList } from './adapters/state-package-list.ts';
import { NeedApply } from './lib/need-apply.ts';
import { ToolNeedService } from './lib/need-service.ts';
import { openNeeds } from './lib/need-list.ts';
import { buildAhead } from './lib/build-ahead.ts';
import { toolLaunchSource } from './lib/launch-parts.ts';
import { PackageSearch } from './lib/package-search.ts';
import { ToolsRefused } from './lib/ports.ts';
import { ProgramReach } from './lib/program-reach.ts';
import { toolRenewalSource } from './lib/renewal-source.ts';
import { runToolCommand } from './lib/run-command.ts';
import type { ToolActsCheck } from './lib/tool-acts/check.ts';
import { toolActsWiring } from './lib/tool-acts/wiring.ts';
import { ToolRunService } from './lib/run-service.ts';
import { ToolsService } from './lib/service.ts';
import { ToolUpdates } from './lib/update/updates.ts';
import { toolRoutes } from './routes.ts';
import { createToolBundleProvider } from './features/bundle/index.ts';
import { toolAuthoringSource } from './features/bundle/authoring.ts';

/**
 * Tools (daemon half): the package store, the per-project installs and the `/v1/tools` routes (4a); the skill and the wrappers of
 * every tool a project has installed handed to that project's ferrets at launch, and `runCommand`, which starts a tool with
 * one install's secrets in that child alone (4b). Nothing here watches an expiry (4c).
 */
/** The channel's revision moves a few times a day; asking more often than hourly would only spend the network. */
const PIN_TTL_MS = 60 * 60 * 1000;

export default implementDaemon(manifest, {
  build({ kernel, uses, needs }) {
    const installs = new ConfigInstallFiles(kernel.config);
    const packages = new StatePackageFiles(kernel.state, kernel.roots, installs);
    const projects = async () => await uses.projects.current()?.list();
    const projectOf = async (folder: string) => (await uses.projects.current()?.ownershipOfFolder(folder))?.project;
    const service = new ToolsService({
      packages,
      installs,
      projects,
      projectOf,
      now: () => instantFromEpochMs(kernel.clock.nowMs()),
      lease: async () => await kept.lease(),
      // Late-bound: update and undo are written below, and only ever run after this build.
      moves: {
        apply: async (project, entry, step) => await updates.apply(project, entry, step),
        back: async (project, tool, entry) => await updates.back(project, tool, entry),
      },
    });
    const reach = new ProgramReach();
    const facts = new NixFacts(kernel.spawn);
    // The built programs are kept (a GC root each) and recorded, so a restart or an undo needs no build and no network.
    const kept = new KeptBuilds({
      store: new StateKeptBuilds(kernel.state),
      folders: new RootBuildFolders(kernel.roots),
      facts,
      programs: () => programs,
      warn: line => kernel.log.warn(line),
      resweep: () => ahead(),
      retained: async () => {
        const registered = await projects();
        return (
          registered === undefined ||
          [...new Set([...registered.map(project => project.id), ...installs.all().keys()])].some(project =>
            installs.held(project),
          )
        );
      },
    });
    // One instance: it remembers what it built, so a tool is built once (in the background) however many runs follow.
    const programs = new NixPrograms(kernel.spawn, kept);
    // What was built before is usable at once: nothing is built, run or answered about before this has been read.
    const ready = kept.restore().catch(() => kernel.log.warn('Tools: could not read what was built before'));
    // Build ahead (design): the flakes of the installs that exist at boot, and of every install added or changed after.
    // One pass at a time, so a pass never lets go of what a later change asked for.
    let passes: Promise<unknown> = ready;
    const ahead = (): void => {
      passes = passes.then(async () => {
        try {
          await buildAhead({
            installs,
            packages,
            programs,
            sweep: async wanted => await kept.sweep(wanted),
            warn: line => kernel.log.warn(line),
          });
        } catch {
          kernel.log.warn('Tools: could not start building the installed tools ahead');
        }
      });
    };
    ahead();
    kernel.lifecycle.onStop(installs.onChange(ahead));
    let acts: ToolActsCheck | undefined;
    const runCommand = async (command: Parameters<ToolsApi['runCommand']>[0], expectedPackage?: ToolPackage) => {
      await ready;
      return await runToolCommand(
        {
          clock: kernel.clock,
          packages,
          installs,
          programs,
          // The Vault takes the pointers and hands back a handle the kernel opens as the child starts: no value passes through here.
          environment: async env => {
            const sealed = await needs.vault.childEnvironment('tools' as FerretId, env);
            return sealed.ok
              ? { ok: true, env: sealed.value }
              : { ok: false, unknown: sealed.error.unknown.map(String) };
          },
          spawn: kernel.spawn,
          permit: program => reach.permit(program),
          mask: async text =>
            await kernel.redaction.read(scope =>
              scope.textAsync === undefined ? scope.text(text) : scope.textAsync(text),
            ),
          log: line => kernel.log.info(line),
          ...(acts === undefined ? {} : { acts }),
        },
        command,
        expectedPackage,
      );
    };
    const search = new PackageSearch({
      source: new ChannelPackageList(kernel.fetch, kernel.clock),
      store: new StatePackageList(kernel.state),
      clock: kernel.clock,
      pinTtlMs: PIN_TTL_MS,
    });
    const api: ToolsApi = {
      list: async project => await service.list(project),
      runCommand,
      // read-scoped: none — public Nix package names and descriptions; no secret value is ever read or shown
      search: async query => await search.search(query),
    };
    const updates = new ToolUpdates({
      packages,
      installs,
      projects,
      list: async attribute => await search.entry(attribute),
      facts,
      programs,
      kept: { ready, version: flake => kept.version(flake) },
      change: async (project, work) => await service.change(project, work),
    });
    const shims = new RootShimFolders(kernel.roots);
    const workFolder = async (ferret: string) => (await needs.ferrets.workFolder(ferret as FerretId))?.folder;
    const runs = new ToolRunService({
      projects,
      projectOf,
      packages,
      installs,
      workFolder,
      fence: (ferret, folder, cwd) => {
        const at = kernel.roots
          .root('work', { ferret: ferret as FerretId })
          .resolve(cwd.slice(folder.length).replace(/^\//u, '') || '.');
        return at.ok ? at.value : undefined;
      },
      run: runCommand,
    });
    const approvals = new StateApprovals(kernel.state);
    const needService = new ToolNeedService({
      projects,
      projectOf,
      packages,
      installs,
      workFolder,
      nameOf: async ferret => (await needs.ferrets.get(ferret as FerretId))?.name,
      asks: new AsksNeeds(needs.asks, approvals),
      offer: async (project, tool) => await updates.offer(project, tool),
    });
    const waiting = new AsksOpenNeeds(needs.asks, manifest.id);
    // The owner's answer to a tool request reaches this plugin BEFORE Asks marks it answered; a refusal leaves the ask open.
    const applying = new NeedApply({
      packages,
      installs,
      add: async (request, approval) => await service.add(request, { approve: approval }),
      asked: async key => await approvals.get(key),
      update: async (id, tool, approval) => {
        const project = (await projects())?.find(candidate => candidate.id === id);
        if (project === undefined) throw new ToolsRefused(404, 'that project is no longer registered');
        return await updates.move(project, tool, approval);
      },
    });
    // Asks takes ONE answer check per plugin: this one hands each answer to the questions of a command or to a tool request.
    const guard = toolActsWiring(
      {
        kernel,
        asks: () => needs.asks,
        installs: () => installs.all(),
        files: installs,
        projects,
        packages,
        runCommand,
        ferrets: needs.ferrets,
      },
      { apply: async answer => await applying.apply(answer) },
    );
    acts = guard.check;
    needs.asks.registerSource(guard.source);
    guard.attach();
    return {
      routes: toolRoutes(
        service,
        runs,
        needService,
        search,
        async () => await openNeeds({ projects, asks: waiting }),
        updates,
        guard.page,
      ),
      resolvers: { 'tool-programs': (): readonly string[] => reach.programs() },
      provides: { tools: api },
      hooks: {
        // Logins' refresher: the installed tools and ONE time-left run through the shared runner; plain data comes back.
        'logins.tool-renewals:tools': toolRenewalSource({
          list: async () => await service.list(),
          run: runCommand,
          nowMs: () => kernel.clock.nowMs(),
        }),
        'registry.parts:tool': createToolBundleProvider({
          lease: async () => await kept.lease(),
          change: async (project, work) => await service.change(project, work),
          projects,
          packages,
          installs,
          programs,
        }),
        'launch.parts': () => [
          { id: 'tool-authoring', item: toolAuthoringSource(kernel) },
          {
            id: 'tools',
            item: toolLaunchSource({
              launchFor: async folder => await service.launchFor(folder),
              publish: async (project, wrappers) => await shims.publish(project, wrappers),
              warn: sentence => kernel.log.warn(sentence),
            }),
          },
        ],
      },
    };
  },
});
