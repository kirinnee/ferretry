import { type ApplyingAnswer, isOwner } from '@ferretry/core-asks/contract/v2';
import {
  CHANGED_SINCE,
  isToolHeld,
  type ToolAddAnswer,
  type ToolAddRequest,
  type ToolApproval,
  type ToolHeldAnswer,
  type ToolInstallApproval,
  type ToolRequestApproval,
  type ToolMovedAnswer,
} from '../../contract/index.ts';
import { installApproval } from './need-install.ts';
import { parseNeedKey } from './need-key.ts';
import { type InstallFiles, type PackageFiles, ToolsRefused } from './ports.ts';

export interface NeedApplyDeps {
  readonly packages: Pick<PackageFiles, 'read' | 'skill'>;
  readonly installs: Pick<InstallFiles, 'all'>;
  /** The same add `fy tool add <tool>` makes. */
  readonly add: (request: ToolAddRequest, approval: ToolInstallApproval) => Promise<ToolAddAnswer | ToolHeldAnswer>;
  /** What the ask recorded it was asking to change. */
  readonly asked: (raiseKey: string) => Promise<ToolRequestApproval | undefined>;
  /** The same move `fy tool update` makes, of exactly what the ask recorded. */
  readonly update: (project: string, tool: string, approval: ToolApproval) => Promise<ToolMovedAnswer | ToolHeldAnswer>;
}

type Applied = 'applied' | { readonly refused: string };

/**
 * The owner's answer to a tool request, applied BEFORE Asks marks it answered (so a refusal leaves the ask open and is the sentence
 * the owner reads). Only the owner allows a tool (not a lead ferret that Asks lets answer its sub-ferret's ask); Asks has already
 * held a remote device to the passkey. Approve installs the tool into the ferret's project through `fy tool add`'s own path, under the
 * tool's own name; Reject installs nothing. A request for a newer version moves the project to the revision it named, through
 * `fy tool update`'s own path. What the ask is about is read from its raise key, which only this plugin can write.
 */
export class NeedApply {
  constructor(private readonly deps: NeedApplyDeps) {}

  async apply(answer: ApplyingAnswer): Promise<Applied> {
    if (!isOwner(answer.by)) return { refused: 'only you can allow a tool' };
    const about = parseNeedKey(answer.raiseKey);
    if (about === undefined) return { refused: 'this ask is not a request for a tool' };
    const { effect } = answer.answer;
    if (effect === 'reject' || effect === 'dismiss') return 'applied';
    if (effect !== 'approve') return { refused: 'answer Approve or Reject' };
    const installed =
      Object.keys(this.deps.installs.all().get(about.project)?.tools[about.tool]?.installs ?? {}).length > 0;
    if (about.rev !== undefined && !installed)
      return { refused: `${about.tool} is no longer installed in that project, so nothing can be updated` };
    const current = this.deps.installs.all().get(about.project)?.tools[about.tool];
    const found = await this.deps.packages.read(about.tool, current?.packageRevision);
    if (found === undefined)
      return { refused: `${about.tool} is no longer a tool on this machine, so nothing can be installed` };
    const approval = await this.deps.asked(answer.raiseKey ?? '');
    const stale = `${CHANGED_SINCE}. Choose Reject; the ferret can ask again.`;
    if (approval === undefined || (about.rev === undefined ? !('packageHash' in approval) : !('to' in approval)))
      return { refused: stale };
    if ('packageHash' in approval) {
      const entry = this.deps.installs.all().get(about.project)?.tools[about.tool];
      if (
        approval.packageHash !==
          installApproval(found.package, await this.deps.packages.skill(about.tool, current?.packageRevision))
            .packageHash ||
        entry?.pin !== undefined ||
        entry?.previous !== undefined
      )
        return { refused: stale };
      if (installed) return 'applied';
    }
    try {
      const done =
        'packageHash' in approval
          ? await this.deps.add({ project: about.project, as: about.tool, tool: about.tool }, approval)
          : await this.deps.update(about.project, about.tool, approval);
      return isToolHeld(done) ? { refused: done.sentence } : 'applied';
    } catch (error) {
      if (!(error instanceof ToolsRefused)) throw error;
      return { refused: error.message.startsWith(CHANGED_SINCE) ? stale : error.message };
    }
  }
}
