import {
  AGENDA_NOTES,
  type ModeFacts,
  ModeSwitchError,
  type ModeSwitchOutcome,
  type ModeSwitchPorts,
  type ModeSwitchReading,
  ModeSwitchService,
  modeSwitchNote,
} from '@ferretry/plugin-conversation/contract';

/**
 * AGENDA MODE, PER FERRET: whether a ferret keeps an agenda of what only the owner can do or decide (docs/agenda.md).
 * `GET` and `PATCH /v1/ferrets/:ferretId/agenda-mode`. ON for a new ferret unless the machine default is off.
 *
 * The switch holds AT ONCE. A running ferret hears it with its next message, in one line that starts no turn (`modeLine`); from the press on its
 * new items are refused with the way out (Asks reads the switch through `agenda.modes`). One that is started with it off is told so at the end of
 * its instructions. What stands open stays, and a password, a code or an approval is never part of it.
 */

/** The switch is the one every part shares (`ModeSwitchService`); Agenda only names itself and its two sentences. */
export type AgendaModeFacts = ModeFacts;
export type AgendaModePorts = ModeSwitchPorts;
export type AgendaModeOutcome = ModeSwitchOutcome;
export type AgendaModeReading = ModeSwitchReading;
export { ModeSwitchError as AgendaModeError };

/** What a ferret reads of its switch: under its next message, and at the end of its instructions when it starts with the agenda off. */
export const modeLine = (enabled: boolean): string => (enabled ? AGENDA_NOTES.on : AGENDA_NOTES.off);

/** The answer's sentence, said as what the ferret will be told and when. */
export const agendaModeNote = (enabled: boolean, changed: boolean, running: boolean, told = true): string =>
  modeSwitchNote('Agenda mode', enabled, changed, running, told);

export class AgendaModeService extends ModeSwitchService {
  constructor(ports: AgendaModePorts) {
    super(ports, AGENDA_NOTES, 'Agenda mode');
  }
}

/**
 * THE MACHINE'S DEFAULT FOR AGENDA MODE (docs/agenda.md § The machine default): `agenda.yaml` `agendaMode`, on unless the
 * owner turned it off. It decides only for a ferret that is NEW and recorded no switch of its own, and it is recorded as
 * that ferret's own switch the moment it exists, so a ferret that already exists is never touched by a later change of
 * the default and a stored per-ferret value always wins.
 */
export interface AgendaDefaultPorts {
  /** The machine's switch as saved now; read per start so a saved change applies to the next one. */
  machineDefault(): boolean;
  /** The switch the ferret recorded, or `undefined` when it recorded none. */
  recorded(ferret: string): Promise<boolean | undefined>;
  /** Records agenda mode ON on the ferret. */
  enable(ferret: string): Promise<void>;
}

/**
 * Records agenda mode ON for a new ferret when the machine's default is on, the ferret is an ordinary one and it recorded
 * no value. Returns whether it did. A ferret the daemon runs for itself keeps none, like Pack mode and lessons.
 */
export async function adoptAgendaDefault(
  ports: AgendaDefaultPorts,
  ferret: string,
  eligible: boolean,
): Promise<boolean> {
  if (!eligible) return false;
  if ((await ports.recorded(ferret)) !== undefined) return false;
  if (!ports.machineDefault()) return false;
  await ports.enable(ferret);
  return true;
}
