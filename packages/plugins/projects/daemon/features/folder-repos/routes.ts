import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { FolderReposRequestSchema } from '../../../contract/index.ts';
import { secretsUse } from '../../../contract/policy.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { outsideHomeGate } from '../folders/outside-gate.ts';
import { PLAIN_SCAN_MS } from '../repos/routes.ts';
import { type ScanDeps, scanRepos } from '../repos/scan.ts';
import { folderRepos, type ReachOf } from './service.ts';

/**
 * `POST /v1/projects/folder-repos` `{path}`: what git repositories lie in one chosen folder that is not a project yet, and who may use each.
 * A person's call (`filesystem.use`, the folder explorer's outside-home gate through the scan): a folder outside the home is looked at only for
 * a caller with `filesystem.configure`; private folders are refused by the scan's own policy, and it never follows a link out. It reads the folder
 * and asks GitHub (through Git accounts' port) about the repositories its OWN scan found; it stores and registers nothing.
 */
export const folderReposRoute =
  (
    registry: ProjectRegistry,
    scan: ScanDeps,
    home: () => Promise<string>,
    reach: () => ReachOf,
    now: () => number = () => performance.now(),
  ): RouteHandler =>
  async call => {
    const { path: sent } = await parseBody(call.request, FolderReposRequestSchema);
    // THE REAL FOLDER, once: projects are stored by their real path and the scan resolves for itself, so the answer and both comparisons use it
    // (a link higher up, a slash at the end). A folder that is not there keeps the spelling it was sent in; the scan then sees nothing.
    const path = await realFolder(scan.browser, sent);
    // Bounded like the plain `GET .../repos`: a person picks "Documents" too, so the walk stops at the same time and says so (`truncated`).
    // The folder part is `filesystem.use`; the accounts (logins, what each may do) need the right to SEE them too, else none is asked.
    const seeing = call.governance?.decide(secretsUse);
    const mayReach = seeing?.allowed === true;
    // A step-up the machine wants asked every time is spent at the decision (as the outside-home gate does).
    if (seeing?.allowed === true && seeing.steppedUp === true) call.spendStepUp?.();
    const hidden = mayReach
      ? undefined
      : seeing?.refusal === 'step-up-required'
        ? ('step-up' as const)
        : ('no-right' as const);
    const started = now();
    const result = await scanRepos(path, {
      ...scan,
      outsideHome: outsideHomeGate(call),
      expired: () => now() - started >= PLAIN_SCAN_MS,
    });
    const answer = await folderRepos({
      folder: path,
      rows: result.repos,
      truncated: result.truncated,
      projects: await registry.list(),
      home: await home(),
      reach: mayReach ? pairs => reach()(pairs) : async () => undefined,
    });
    return jsonResponse(hidden === undefined ? answer : { ...answer, accountsHidden: hidden });
  };

/** The folder with its links resolved and no slash at the end; the spelling it was sent in when it cannot be resolved. */
export const realFolder = async (browser: Pick<ScanDeps['browser'], 'realPaths'>, sent: string): Promise<string> => {
  const [real] = await browser.realPaths([sent]);
  return (real ?? sent).replace(/\/+$/u, '') || '/';
};
