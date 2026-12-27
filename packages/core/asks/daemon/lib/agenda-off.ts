import { NoEffectError } from '@ferretry/kernel/contract';

/** Whether agenda mode is on for a ferret (`agenda.modes`); absent while the Agenda plugin is off. */
export type AgendaOn = (ferret: string) => Promise<boolean>;

/** What a ferret reads when it raises an item while its agenda is off: the words must reach the owner in the chat, whole. */
export const AGENDA_OFF_REFUSAL =
  'Agenda is off for you, so no item was made. Say all of it in this chat now, the answer first: the owner reads it here. They turn it on again under Options, Agenda. Your open items stay: you may still rewrite and finish them.';

/** Refuses a ferret's own new item while its agenda is off. A switch that cannot be read counts as on: nothing is lost by an item too many. */
export async function refuseWhileOff(on: AgendaOn | undefined, ferret: string): Promise<void> {
  if (on === undefined || (await on(ferret).catch(() => true))) return;
  throw new NoEffectError(409, AGENDA_OFF_REFUSAL, 'agenda_off');
}
