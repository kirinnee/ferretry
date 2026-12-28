import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgendaItem } from '@ferretry/core-asks/contract';
import type { WholeAgenda } from '../../daemon/lib/mcp/agenda-whole.ts';
import { FleetGateway } from '../../daemon/lib/mcp/gateway.ts';

/**
 * A test's seam in the daemon process (`bun --preload`): while the file {@link PAST_THE_LOOK} stands in the home, the tools are told what stands
 * in it about an item (that it is listed, and may be answered in a chat) in place of what the daemon says. So an answer goes past the
 * connector's own look, straight to the daemon's route, with a real grant through the real Gate: what refuses it then is the daemon alone.
 */
export const PAST_THE_LOOK = 'past-the-look.json';
export interface PastTheLook {
  readonly sessionId: string;
  readonly item: AgendaItem;
  readonly whole: WholeAgenda;
}

const told = (): PastTheLook | undefined => {
  try {
    return JSON.parse(readFileSync(join(process.env.FY_HOME ?? '', PAST_THE_LOOK), 'utf8')) as PastTheLook;
  } catch {
    return undefined;
  }
};

const { openAgenda, wholeAgenda } = FleetGateway.prototype;
FleetGateway.prototype.openAgenda = async function (this: FleetGateway) {
  const look = told();
  return look === undefined ? await openAgenda.call(this) : [{ sessionId: look.sessionId, item: look.item }];
};
FleetGateway.prototype.wholeAgenda = async function (this: FleetGateway, id: string) {
  return told()?.whole ?? (await wholeAgenda.call(this, id));
};
