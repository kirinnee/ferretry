import type { KernelPorts } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import { err, ok } from '@ferretry/std';
import type { FolderGate, ProjectId, ProjectInfo, ProjectRefusal, ProjectsApi } from '../../../contract/index.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import type { ProjectFolders } from '../../lib/ports.ts';
import { machineScan } from '../repos/index.ts';
import { folderPolicy } from '../folders/policy.ts';
import { keepScan } from '../repos/routes.ts';
import type { ScanDeps } from '../repos/scan.ts';

/**
 * What Git accounts' copy asks of Projects (`ProjectsApi.folderGate` and `adoptCopy`), kept in one folder: the explorer's own gate for
 * one request, and one scan that makes a copied repository a row of its project.
 */
export function copyPort(
  kernel: Pick<KernelPorts, 'roots' | 'paths' | 'spawn'>,
  registry: ProjectRegistry,
  folders: ProjectFolders,
  repoScan: ScanDeps | undefined,
  listChanged: (id: ProjectId) => void,
): Required<Pick<ProjectsApi, 'folderGate' | 'adoptCopy'>> {
  const scan = repoScan ?? machineScan(kernel, folders);
  const browser = scan.browser;
  return {
    folderGate: async (outsideHome): Promise<FolderGate> => {
      const policy = await folderPolicy(browser, await browser.home(), outsideHome);
      return {
        verdict: policy.verdict,
        open: async path => {
          const opened = await browser.open(path, policy.verdict);
          return opened.ok ? { ok: true, folder: opened.folder } : opened;
        },
      };
    },
    adoptCopy: async (id, copied, outsideHome): Promise<Result<ProjectInfo, ProjectRefusal>> => {
      // No gate handed = refused: a place outside the home is never read on a guess.
      if (typeof outsideHome !== 'function')
        return err({
          code: 'not_found',
          message: 'The copy could not be added to the project: no folder gate was given.',
        });
      const project = await registry.find(id);
      if (project === undefined) return err({ code: 'not_found', message: `no project ${id}` });
      let kept: Awaited<ReturnType<typeof keepScan>>;
      try {
        kept = await keepScan(registry, scan, listChanged, project, outsideHome);
      } catch {
        return err({ code: 'not_found', message: 'The copy is there, but the project folder could not be read.' });
      }
      const row = kept.repos.find(repo => repo.path === copied.path);
      if (row === undefined)
        return err({
          code: 'not_found',
          message: 'The copy is there, but it is not listed as a repository of the project yet.',
        });
      const now = await registry.find(id);
      if (copied.account === undefined)
        return now === undefined ? err({ code: 'not_found', message: `no project ${id}` }) : ok(now);
      return await registry.pinRepoAccount(id, copied.path, copied.account);
    },
  };
}
