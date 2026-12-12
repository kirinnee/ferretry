/**
 * "Agenda mode for new ferrets" AS THE FILE THAT HOLDS IT SAYS IT: `agendaMode` in `agenda.yaml` (docs/agenda.md § The
 * machine default; the Agenda plugin reads it at every ferret start, ON when the file says nothing). Runtimes holds no
 * copy, so a `machine.settings` change never carries it: the Agents tab and `machine set agenda-mode` read and write
 * that file through the kernel's config routes. The file is edited as TEXT so the owner's comments and key order stay.
 * These two functions are the one reading and the one edit of it.
 */

import { readConfigText, setConfigKey } from '@ferretry/std/yaml';

export const AGENDA_FILE = 'agenda.yaml';
/** The plugin that declares `agenda.yaml`, as the kernel's config-changed frame names it. */
export const AGENDA_PLUGIN = 'agenda';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether agenda mode is on: ON unless the file says `false`; `null` when the file does not parse or says something else. */
export function agendaModeOf(text: string): boolean | null {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const { value } = read.read;
  if (value === null || value === undefined) return true;
  if (!isRecord(value)) return null;
  const said = value.agendaMode;
  if (said === undefined) return true;
  return typeof said === 'boolean' ? said : null;
}

/**
 * The file with ONLY `agendaMode` set so it reads as `on`, or `null` when it cannot be edited. A switch put back ON is
 * written as `true` (never by removing the key, which would leave a file of only comments an empty `{}`).
 */
export function withAgendaMode(text: string, on: boolean): string | null {
  const now = agendaModeOf(text);
  if (now === null) return null;
  if (now === on) return text;
  try {
    return setConfigKey(text, 'agendaMode', on);
  } catch {
    return null;
  }
}
