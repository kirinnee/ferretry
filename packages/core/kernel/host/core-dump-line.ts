import type { CoreDumpState } from './adapters/core-dumps.ts';
import { coreDumpsClosed } from './adapters/core-dumps.ts';
import type { DoctorLine } from './host.ts';

const bytes = (value: number | 'unlimited' | undefined): string =>
  value === undefined ? 'unknown' : value === 'unlimited' ? 'unlimited' : `${value} bytes`;

/** The words for the state: what was found, which is also the `fyd --check` line's text. */
export function coreDumpSummary(state: CoreDumpState): string {
  return `core limit ${bytes(state.soft)} (hard ${bytes(state.hard)})`;
}

/**
 * The ONE doctor row for core dumps (docs/secrets.md): ok when the daemon's core limit is 0 (soft and hard), a warning that
 * names the loss otherwise. A platform that cannot say is a warning too: nothing is proven. It runs inside the daemon, so it
 * reports the daemon's own state.
 */
export function coreDumpLine(state: CoreDumpState): DoctorLine {
  const closed = coreDumpsClosed(state);
  return {
    plugin: 'kernel',
    name: 'core dumps',
    requirement: 'capability',
    state: closed ? 'ok' : 'warn',
    detail: closed
      ? `closed: ${coreDumpSummary(state)}`
      : `NOT closed: ${coreDumpSummary(state)}. A crash could write the secrets this daemon holds in memory to a core file.`,
    fix: closed
      ? 'Nothing is affected.'
      : 'Restart the daemon (`fy daemon restart`); if this stays, an operator or a container setting is overriding it, and a crash can leave secrets in a core file.',
  };
}

/**
 * The `fyd --check` line. It reports the state of THIS check process, which has just closed its own dumps, so it says what this
 * binary does at start; whether the running daemon is closed is the doctor row's claim, read inside that daemon.
 */
export function coreDumpCheckLine(state: CoreDumpState): string {
  const closed = coreDumpsClosed(state);
  return `core dumps   ${closed ? '' : '! '}${coreDumpSummary(state)}${closed ? ' (this binary closes core dumps at start)' : ' — a crash could write this daemon’s secrets to a core file'}`;
}
