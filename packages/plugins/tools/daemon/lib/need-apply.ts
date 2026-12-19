import type { ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import { isToolHeld, type ToolAddAnswer, type ToolAddRequest, type ToolHeldAnswer } from '../../contract/index.ts';
import { parseNeedKey } from './need-key.ts';
import { type InstallFiles, type PackageFiles, ToolsRefused } from './ports.ts';

export interface NeedApplyDeps {
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly installs: Pick<InstallFiles, 'all'>;
  /** The same add `fy tool add <tool>` makes. */
  readonly add: (request: ToolAddRequest) => Promise<ToolAddAnswer | ToolHeldAnswer>;
}

type Applied = 'applied' | { readonly refused: string };

const isOwner = (by: string): boolean => by === 'host' || by.startsWith('device:');

/**
 * The owner's answer to a tool request, applied BEFORE Asks marks it answered (so a refusal leaves the ask open and is the sentence
 * the owner reads). Only the owner allows a tool (not a lead ferret that Asks lets answer its sub-ferret's ask); Asks has already
 * held a remote device to the passkey. Allow installs the tool into the ferret's project through `fy tool add`'s own path, under the
 * tool's own name; Not now installs nothing. What the ask is about is read from its raise key, which only this plugin can write.
 */
export class NeedApply {
  constructor(private readonly deps: NeedApplyDeps) {}

  async apply(answer: ApplyingAnswer): Promise<Applied> {
    if (!isOwner(answer.by)) return { refused: 'only you can allow a tool' };
    const about = parseNeedKey(answer.raiseKey);
    if (about === undefined) return { refused: 'this ask is not a request for a tool' };
    const { effect } = answer.answer;
    if (effect === 'reject' || effect === 'dismiss') return 'applied';
    if (effect !== 'approve') return { refused: 'answer Allow or Not now' };
    if (Object.keys(this.deps.installs.all().get(about.project)?.tools[about.tool]?.installs ?? {}).length > 0)
      return 'applied';
    if ((await this.deps.packages.read(about.tool)) === undefined)
      return { refused: `${about.tool} is no longer a tool on this machine, so nothing can be installed` };
    try {
      const added = await this.deps.add({ project: about.project, as: about.tool, tool: about.tool });
      return isToolHeld(added) ? { refused: added.sentence } : 'applied';
    } catch (error) {
      if (error instanceof ToolsRefused) return { refused: error.message };
      throw error;
    }
  }
}
