/**
 * The daemon's side of the end order (`END_ORDER` in `@ferretry/std`; docs/ferret-limits.md, "Who is ended first"): it
 * lowers its OWN number when it starts and raises the number of each child it starts. Linux only; no sudo and no systemd
 * needed, so it also holds in a container and for a daemon started by hand.
 *
 * NOTHING HERE CAN FAIL A START. A number that cannot be read or written (another system, a sandbox, a child that is gone
 * already) leaves things as they were: the order is a help, never a condition.
 */
import { END_ORDER } from '@ferretry/std';
import { readFileSync, writeFileSync } from 'node:fs';

/** What is asked of the computer; a test hands another. */
export interface EndOrderHost {
  readonly platform: string;
  readonly read: (path: string) => string;
  readonly write: (path: string, text: string) => void;
}

export const THIS_END_ORDER_HOST: EndOrderHost = {
  platform: process.platform,
  read: path => readFileSync(path, 'utf8'),
  write: (path, text) => writeFileSync(path, text),
};

/** Writes `wanted` for `who` when `when` agrees with the number it has now. */
function setNumber(host: EndOrderHost, who: 'self' | number, wanted: number, when: (now: number) => boolean): void {
  if (host.platform !== 'linux') return;
  const path = `/proc/${String(who)}/oom_score_adj`;
  try {
    const now = Number(host.read(path).trim());
    if (Number.isInteger(now) && when(now)) host.write(path, String(wanted));
  } catch {
    // Not readable or not allowed: as it was.
  }
}

/**
 * The daemon asks to be ended last. Only ever DOWN: one started by hand from a shell stands at 0 already, and writing 100
 * there would make it worse. A process may lower itself no further than its session began with, which under systemd's user
 * manager is 100.
 */
export function daemonEndsLast(host: EndOrderHost = THIS_END_ORDER_HOST): void {
  setNumber(host, 'self', END_ORDER.daemon, now => now > END_ORDER.daemon);
}

/** A child of the daemon is ended before it. Only ever UP: a program that already volunteered further stays where it is. */
export function childEndsBefore(pid: number, number: number, host: EndOrderHost = THIS_END_ORDER_HOST): void {
  setNumber(host, pid, number, now => now < number);
}
