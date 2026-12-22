import { stepUpAct } from './grants.ts';

/** A daemon id as the daemon writes it: `fy_daemon_` and its base64url fingerprint. */
const DAEMON_ID = /fy_daemon_[A-Za-z0-9_-]+/gu;

/**
 * The words of a prompt with each machine this device lists, by its EXACT id, said by the name this device gave it. The
 * name is looked up in this device's own list and never read from either machine; an id that is not in the list stays
 * as it is, so nothing is guessed from a prefix. Only words change: what a passkey signs is built on the daemon.
 */
export function nameKnownMachines(text: string, known: ReadonlyMap<string, string>): string {
  return text.replace(DAEMON_ID, id => known.get(id) ?? id);
}

/**
 * The line-by-line version the prompt uses: only the line of the import act (which says where the accounts came from)
 * names its source. The first sheet of a copy keeps its id on purpose, so it can be compared with the fingerprint the
 * other machine shows.
 */
export function machineNamedLine(known: ReadonlyMap<string, string>): (line: string) => string {
  const importAct = stepUpAct({ capability: 'secrets', axis: 'configure', act: 'import-accounts' });
  return line => (line.startsWith(importAct) ? nameKnownMachines(line, known) : line);
}
