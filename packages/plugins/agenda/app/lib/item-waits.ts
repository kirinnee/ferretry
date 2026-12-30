/**
 * LATER UNTIL SOMETHING HAPPENS, the page's half (`contract/waits.ts`): what this item can wait for, which items wait, and why one is back. The machine
 * says all of it in whole words; a machine that does not know it answers nothing, and then nothing of it is offered or drawn.
 */

import {
  type CanWait,
  CanWaitSchema,
  type WaitOffer,
  type Waits,
  type WaitPut,
  WaitsSchema,
} from '../../contract/index.ts';
import { agendaCall, type AgendaCall, requestIdHeaders } from './agenda-call.ts';

const WAITS_READ = 'GET /v1/agenda/waits';
const CAN_WAIT = 'GET /v1/agenda/waits/:ask';
const WAIT_PUT = 'PUT /v1/agenda/waits/:ask';

export const NO_WAITS: Waits = { waits: [], backs: [] };

/** Every item that waits so. A machine without the route, or one out of reach, says nothing: the rows then name their time alone. */
export const readWaits = async (client: AgendaCall): Promise<Waits> => {
  try {
    return WaitsSchema.parse(await agendaCall(client, WAITS_READ, { quiet: true }));
  } catch {
    return NO_WAITS;
  }
};

/** What this item can wait for now; nothing where it cannot be said. */
export const readCanWait = async (
  client: AgendaCall,
  ask: string,
  tasks: readonly string[],
): Promise<CanWait['can']> => {
  try {
    const query = tasks.length === 0 ? {} : { query: { tasks: tasks.join(',') } };
    return CanWaitSchema.parse(await agendaCall(client, CAN_WAIT, { params: { ask }, ...query, quiet: true })).can;
  } catch {
    return [];
  }
};

/** Said BEFORE the Later that puts the item off, with the same last time. A refusal is thrown: then nothing is put off. */
export const putWait = async (
  client: AgendaCall,
  ask: string,
  on: WaitOffer,
  until: string,
  tasks: readonly string[],
): Promise<void> => {
  const body: WaitPut = {
    on: { kind: on.kind as WaitPut['on']['kind'], ref: on.ref },
    until: until as WaitPut['until'],
    tasks: [...tasks],
  };
  await agendaCall(client, WAIT_PUT, { params: { ask }, body, headers: requestIdHeaders() });
};

const LAST_DAYS = 7;
const LAST_HOUR = 9;

/** The last time that stands beside a wait until the person picks another: a week on, 9:00 on the device's own clock. */
export const lastTime = (now: Date): Date =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + LAST_DAYS, LAST_HOUR, 0, 0, 0);
