import { V4_DAEMON_DOCUMENT } from './config/disk.ts';
import type { ConfigStatus } from './config/service.ts';

/** A setting left in v4's `config/daemon.json` that 5.0 ignores: a standing doctor line while it is there. Never its value. */
export function v4LeftoverNotes(status: ConfigStatus | undefined) {
  return (status?.issues ?? [])
    .filter(issue => issue.path === V4_DAEMON_DOCUMENT)
    .map(({ message, fix }) => ({
      plugin: 'kernel',
      state: 'warn' as const,
      detail: `config/${V4_DAEMON_DOCUMENT} ${message}`,
      fix,
    }));
}
