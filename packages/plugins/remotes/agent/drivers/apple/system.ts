import { execFile } from 'node:child_process';
import type { ApplePorts } from './driver.ts';

/**
 * The real port of the Apple driver: run `xcrun` and `idb` with an argv array and no shell, looked up on PATH. On a machine without
 * them (any Linux worker) the answer is `missing`, which the driver turns into "offers nothing".
 */
export function appleSystem(): ApplePorts {
  return {
    run: (tool, args, limits) =>
      new Promise(resolve => {
        execFile(
          tool,
          [...args],
          { encoding: 'buffer', timeout: limits.timeoutMs, maxBuffer: limits.maxBytes, windowsHide: true },
          (error, stdout, stderr) => {
            const failure = error as (NodeJS.ErrnoException & { killed?: boolean }) | null;
            const base = { stdout: new Uint8Array(stdout), stderr: stderr.toString('utf8').slice(0, 2_000) };
            if (failure === null) return resolve({ code: 0, ...base });
            if (failure.code === 'ENOENT') return resolve({ code: undefined, ...base, missing: true });
            if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
              return resolve({ code: 0, ...base, truncated: true });
            if (failure.killed === true) return resolve({ code: undefined, ...base, timedOut: true });
            resolve({ code: typeof failure.code === 'number' ? failure.code : 1, ...base });
          },
        );
      }),
  };
}
