import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { FolderReposRequestSchema } from '../../../contract/index.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { outsideHomeGate } from '../folders/outside-gate.ts';
import { type ScanDeps, scanRepos } from '../repos/scan.ts';
import { folderRepos, type ReachOf } from './service.ts';

/**
 * `POST /v1/projects/folder-repos` `{path}`: what git repositories lie in one chosen folder that is not a project yet, and who may use each.
 * A person's call (`filesystem.use`, the folder explorer's outside-home gate through the scan): a folder outside the home is looked at only for
 * a caller with `filesystem.configure`; private folders are refused by the scan's own policy, and it never follows a link out. It reads the folder
 * and asks GitHub (through Git accounts' port) about the repositories its OWN scan found; it stores and registers nothing.
 */
export const folderReposRoute =
  (registry: ProjectRegistry, scan: ScanDeps, home: () => Promise<string>, reach: () => ReachOf): RouteHandler =>
  async call => {
    const { path } = await parseBody(call.request, FolderReposRequestSchema);
    const result = await scanRepos(path, { ...scan, outsideHome: outsideHomeGate(call) });
    return jsonResponse(
      await folderRepos({
        folder: path,
        rows: result.repos,
        truncated: result.truncated,
        projects: await registry.list(),
        home: await home(),
        reach: pairs => reach()(pairs),
      }),
    );
  };
