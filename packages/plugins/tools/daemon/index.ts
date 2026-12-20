import type { FerretId } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { instantFromEpochMs } from '@ferretry/std';
import type { ToolsApi } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { ConfigInstallFiles } from './adapters/config-install-files.ts';
import { NixPrograms } from './adapters/nix-programs.ts';
import { RootShimFolders } from './adapters/root-shims.ts';
import { StatePackageFiles } from './adapters/state-package-files.ts';
import { buildAhead } from './lib/build-ahead.ts';
import { toolLaunchSource } from './lib/launch-parts.ts';
import { ProgramReach } from './lib/program-reach.ts';
import { runToolCommand } from './lib/run-command.ts';
import { ToolRunService } from './lib/run-service.ts';
import { ToolsService } from './lib/service.ts';
import { toolRoutes } from './routes.ts';

/**
 * Tools (daemon half): the package store, the per-project installs and the `/v1/tools` routes (4a); the skill and the wrappers of
 * every tool a project has installed handed to that project's ferrets at launch, and `runCommand`, which starts a tool with
 * one install's secrets in that child alone (4b). Nothing here watches an expiry (4c).
 */
export default implementDaemon(manifest, {
  build({ kernel, uses, needs }) {
    const packages = new StatePackageFiles(kernel.state, kernel.roots);
    const installs = new ConfigInstallFiles(kernel.config);
    const projects = async () => await uses.projects.current()?.list();
    const service = new ToolsService({
      packages,
      installs,
      projects,
      now: () => instantFromEpochMs(kernel.clock.nowMs()),
    });
    const reach = new ProgramReach();
    // One instance: it remembers what it built, so a tool is built once (in the background) however many runs follow.
    const programs = new NixPrograms(kernel.spawn);
    // Build ahead (design): the flakes of the installs that exist at boot, and of every install added or changed after.
    const ahead = (): void =>
      void buildAhead({ installs, packages, programs, warn: line => kernel.log.warn(line) }).catch(() =>
        kernel.log.warn('Tools: could not start building the installed tools ahead'),
      );
    ahead();
    kernel.lifecycle.onStop(installs.onChange(ahead));
    const runCommand: ToolsApi['runCommand'] = async command =>
      await runToolCommand(
        {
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
        },
        command,
      );
    const api: ToolsApi = {
      list: async project => await service.list(project),
      signInRows: async () => await service.signInRows(),
      runCommand,
    };
    const shims = new RootShimFolders(kernel.roots);
    const runs = new ToolRunService({
      projects,
      packages,
      workFolder: async ferret => (await needs.ferrets.workFolder(ferret as FerretId))?.folder,
      fence: (ferret, folder, cwd) => {
        const at = kernel.roots
          .root('work', { ferret: ferret as FerretId })
          .resolve(cwd.slice(folder.length).replace(/^\//u, '') || '.');
        return at.ok ? at.value : undefined;
      },
      run: runCommand,
    });
    return {
      routes: toolRoutes(service, runs),
      resolvers: { 'tool-programs': (): readonly string[] => reach.programs() },
      provides: { tools: api },
      hooks: {
        'launch.parts': () => [
          {
            id: 'tools',
            item: toolLaunchSource({
              toolsFor: async folder => await service.toolsForFolder(folder),
              tree: tool => packages.tree(tool),
              wrappersFor: async folder => await service.wrappersForFolder(folder),
              publish: async (project, wrappers) => await shims.publish(project, wrappers),
              warn: sentence => kernel.log.warn(sentence),
            }),
          },
        ],
      },
    };
  },
});
