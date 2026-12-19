/**
 * The agenda half of `fy tool need` (REG-W4b-2): ONE open ask per project and tool. A ferret's repeat is the open ask; once an ask is
 * closed (allowed, declined, withdrawn) the next need is a new ask, so a decline is not for life. The ask approves nothing by being
 * raised: the owner's answer reaches {@link import('../lib/need-apply.ts').NeedApply} before Asks marks it answered.
 */
import { AskRefusedError, type AsksApiV2, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import { needKey } from '../lib/need-key.ts';
import type { NeedAsks, NeedRaised, NeedRequest } from '../lib/ports.ts';

const ALL_STATES = ['open', 'answered', 'dismissed', 'archived'] as const;

export class AsksNeeds implements NeedAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raise' | 'find'>) {}

  async raise(request: NeedRequest): Promise<NeedRaised> {
    // A closed ask keeps its key for good, so the next free round is found by walking past the closed ones: only OPEN asks are
    // limited (by Asks, per ferret), never how many a tool and project have had in all.
    for (let round = 1; ; round += 1) {
      const key = RaiseKeySchema.parse(needKey(request.project.id, request.tool, round));
      const held = await this.asks.find({ key, state: [...ALL_STATES], limit: 1 });
      const found = held.rows[0];
      if (found?.state === 'open') return { ask: found.id, repeat: true };
      if (found !== undefined) continue;
      try {
        return { ask: await this.#raise(request, key), repeat: false };
      } catch (error) {
        if (error instanceof AskRefusedError) return { refused: error.message };
        throw error;
      }
    }
  }

  async #raise(request: NeedRequest, key: string): Promise<string> {
    const { project, tool, ferret, why } = request;
    return await this.asks.raise(
      {
        kind: 'permission',
        title: `${ferret} wants the tool ${tool} in ${project.name}`,
        why: `${ferret} says: ${why}`,
        context: ['Tool', ...request.about.map(line => `- ${line}`), '', `Project: ${project.name}`].join('\n'),
        howToResolve: `Allow installs ${tool} in ${project.name}; ${ferret} can then use it with fy tool run ${tool} -- … (once any sign-in it needs is done) and has it on its path from its next start. Not now installs nothing.`,
        about: { kind: 'ferret', ref: ferret },
        from: ferret,
        raisedBy: 'daemon',
      },
      { requestId: `tools.need:${crypto.randomUUID()}`, raiseKey: key },
    );
  }
}
