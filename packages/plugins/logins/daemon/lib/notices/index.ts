import type { LoginsDaemonContext } from '../health/index.ts';

/**
 * The "a login ended" notice's registration seam (P5 fills this file; `daemon/index.ts` calls it once). Today it
 * registers nothing: no agenda item is raised.
 */
export function registerNotices(_context: LoginsDaemonContext): void {}
