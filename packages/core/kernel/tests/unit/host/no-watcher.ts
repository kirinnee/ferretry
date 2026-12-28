import type { HostAdapters } from '../../../host/host.ts';

/**
 * The adapters with the real settings files and nobody who watches their folder. A watcher arms its real 300 ms wait after each
 * save, and on a busy computer that wait ends inside a row, which `unit-real-guard` refuses. For rows that ask and write through
 * the host; the watcher has rows of its own (`host-config/watcher.test.ts`, `integration/host/file-events.test.ts`).
 */
export const unwatched = (real: HostAdapters): HostAdapters => ({
  ...real,
  config: (...declared) => {
    const { startWatching: _never, ...config } = real.config(...declared);
    return config;
  },
});
