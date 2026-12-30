/** A plan or a design nobody showed the owner: how the rule (`lib/work/not-shown.ts`) meets the board's ports. `wiring.ts` calls this once and looks on its clock. */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { NotShownAsks } from './adapters/not-shown-asks.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import { type LeadStands, NotShown, type NotShownPorts } from './lib/work/not-shown.ts';

export interface NotShownNeeds extends Pick<NotShownPorts, 'get' | 'note' | 'tell' | 'nowMs' | 'warn'> {
  readonly asks: ConstructorParameters<typeof NotShownAsks>[0] & Pick<AsksApiV2, 'find'>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>;
}

export const notShownWiring = ({ asks, ferrets, ...ports }: NotShownNeeds): Pick<NotShown, 'look'> => {
  const lead = async (ferret: string): Promise<LeadStands | undefined> => {
    try {
      const live = (await ferrets.list({ live: true })).find(each => (each.id as string) === ferret);
      if (live !== undefined)
        return live.state === 'idle' ? { is: 'resting', since: Date.parse(live.stateAt) } : { is: 'working' };
      const stands = await stoppedLead(ferrets, ferret);
      if (stands === 'running') return { is: 'working' };
      if (stands.ended === 'completed' || stands.ended === 'gone') return { is: 'over' };
      return { is: 'stopped', since: Date.parse(stands.endedAt ?? '') || 0 };
    } catch {
      return undefined;
    }
  };
  return new NotShown({ ...ports, ...new NotShownAsks(asks), lead });
};
