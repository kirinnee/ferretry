import type { DaemonContext } from '@ferretry/kernel/manifest';
import type manifest from '../../../manifest.ts';

/** What Logins' `build` hands a module: its needs, uses, kernel ports and hooks. */
export type LoginsDaemonContext = DaemonContext<typeof manifest>;

/**
 * The login health job's registration seam (P1 fills this file; `daemon/index.ts` calls it once). Today it registers
 * nothing: no job runs, no login is read, nothing changes.
 */
export function registerHealth(_context: LoginsDaemonContext): void {}
