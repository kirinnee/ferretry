import { implementDaemon } from '@ferretry/kernel/manifest';
import { instantFromEpochMs } from '@ferretry/std';
import type { ToolsApi } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { ConfigInstallFiles } from './adapters/config-install-files.ts';
import { StatePackageFiles } from './adapters/state-package-files.ts';
import { toolLaunchSource } from './lib/launch-parts.ts';
import { ToolsService } from './lib/service.ts';
import { toolRoutes } from './routes.ts';

/**
 * Tools (daemon half, 4a): the package store, the per-project installs and the `/v1/tools` routes, and the skill of every
 * tool a project has installed handed to that project's ferrets at launch. Nothing here starts a tool, reads a secret or watches
 * an expiry.
 */
export default implementDaemon(manifest, {
  build({ kernel, uses }) {
    const packages = new StatePackageFiles(kernel.state, kernel.roots);
    const service = new ToolsService({
      packages,
      installs: new ConfigInstallFiles(kernel.config),
      projects: async () => await uses.projects.current()?.list(),
      now: () => instantFromEpochMs(kernel.clock.nowMs()),
    });
    const api: ToolsApi = {
      list: async project => await service.list(project),
      signInRows: async () => await service.signInRows(),
    };
    return {
      routes: toolRoutes(service),
      provides: { tools: api },
      hooks: {
        'launch.parts': () => [
          {
            id: 'tools',
            item: toolLaunchSource({
              toolsFor: async folder => await service.toolsForFolder(folder),
              tree: tool => packages.tree(tool),
              warn: sentence => kernel.log.warn(sentence),
            }),
          },
        ],
      },
    };
  },
});
