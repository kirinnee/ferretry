import type { CoreDumpState } from './adapters/core-dumps.ts';
import { coreDumpsClosed } from './adapters/core-dumps.ts';
import type { DoctorLine } from './host.ts';

const bytes = (value: number | 'unlimited' | undefined): string =>
  value === undefined ? 'unknown' : value === 'unlimited' ? 'unlimited' : `${value} bytes`;

/** The words for the state: what was found, which is also the `fyd --check` line's text. */
export function coreDumpSummary(state: CoreDumpState): string {
  const flag =
    state.platform !== 'linux'
      ? ''
      : state.dumpable === undefined
        ? ', dumpable flag unknown'
        : state.dumpable
          ? ', still dumpable'
          : ', not dumpable';
  return `core limit ${bytes(state.soft)} (hard ${bytes(state.hard)})${flag}`;
}

/**
 * The ONE doctor row for core dumps (docs/secrets.md): ok when the daemon is closed (limit 0, not dumpable on Linux),
 * a warning that names the loss otherwise. A platform that cannot say is a warning too: nothing is proven.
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

/** The `fyd --check` line: `core dumps   closed …`, or a `!` failure naming what is open (the check's own column layout). */
export function coreDumpCheckLine(state: CoreDumpState): string {
  return `core dumps   ${coreDumpsClosed(state) ? '' : '! '}${coreDumpSummary(state)}${coreDumpsClosed(state) ? ' (closed at every start)' : ' — a crash could write this daemon’s secrets to a core file'}`;
}
