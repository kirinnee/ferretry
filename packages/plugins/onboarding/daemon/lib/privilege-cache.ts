/**
 * WHAT THE COMPUTER SAYS ABOUT SUDO, ASKED AS SELDOM AS POSSIBLE. Every `sudo -n -k true` writes a line in the computer's own security
 * log, and for an account that is not allowed to sudo the system mails root each time. So the answer is kept for ten minutes, asked anew
 * only at a press (`fresh`), and never asked while an install job runs (the page reads once a second and the job reads after every tool).
 */
import { epochMs, type Instant, type Duration, minutes } from '@ferretry/std';
import type { Privilege } from './tools-read.ts';

export const PRIVILEGE_KEPT: Duration = minutes(10);

export interface PrivilegeCacheDeps {
  /** The real question (`id -u`, `sudo -n -k true`). */
  readonly ask: () => Promise<Privilege>;
  readonly now: () => Instant;
  /** An install job is running: nothing is asked then. */
  readonly busy: () => boolean;
}

export interface PrivilegeCache {
  /** For a read: the kept answer while it is young, or while a job runs (`unknown` when none is kept); else asks once. */
  readonly get: () => Promise<Privilege>;
  /** For a press: asks anew and keeps the answer. */
  readonly fresh: () => Promise<Privilege>;
}

export function privilegeCache(deps: PrivilegeCacheDeps): PrivilegeCache {
  let kept: { readonly value: Privilege; readonly at: number } | undefined;
  let asking: Promise<Privilege> | undefined;
  const ask = (): Promise<Privilege> => {
    if (asking !== undefined) return asking;
    const started = deps.ask().then(
      value => {
        kept = { value, at: epochMs(deps.now()) };
        return value;
      },
      (): Privilege => 'unknown',
    );
    asking = started.finally(() => {
      asking = undefined;
    });
    return asking;
  };
  return {
    get: async () => {
      if (deps.busy()) return kept?.value ?? 'unknown';
      if (kept !== undefined && epochMs(deps.now()) - kept.at < PRIVILEGE_KEPT) return kept.value;
      return await ask();
    },
    fresh: async () => await ask(),
  };
}
