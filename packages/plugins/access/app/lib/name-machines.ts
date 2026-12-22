import { stepUpAct } from './grants.ts';

/** A daemon id as the daemon writes it: `fy_daemon_` and its base64url fingerprint. */
const DAEMON_ID = /fy_daemon_[A-Za-z0-9_-]+/gu;

/**
 * The words of a prompt with each machine this device lists, found by its EXACT id, said as `Name (full id)`. The record
 * is chosen by the id alone; the name is what THAT MACHINE calls itself (free text it reported when it was paired), so it is
 * never trusted to stand for the machine: the full id always stands beside it, because it is the one thing the person can
 * compare with the id the copy panel shows. An id the list does not hold stays as it is, nothing is guessed from a prefix,
 * and the pass is a single one: an id written inside a name is not replaced again and cannot hide the real id. Only words
 * change: what a passkey signs is built on the daemon.
 */
export function nameKnownMachines(text: string, known: ReadonlyMap<string, string>): string {
  return text.replace(DAEMON_ID, id => {
    const name = known.get(id);
    return name === undefined ? id : `${name} (${id})`;
  });
}

/**
 * The line-by-line version the prompt uses: only the line of the import act (which says where the accounts came from)
 * names its source (name and full id). The first sheet of a copy keeps the bare id on purpose, to compare with the fingerprint the
 * other machine shows.
 */
export function machineNamedLine(known: ReadonlyMap<string, string>): (line: string) => string {
  const importAct = stepUpAct({ capability: 'secrets', axis: 'configure', act: 'import-accounts' });
  return line => (line.startsWith(importAct) ? nameKnownMachines(line, known) : line);
}
