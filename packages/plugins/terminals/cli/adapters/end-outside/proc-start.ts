import { readFile } from 'node:fs/promises';
import { startTicksOf } from '../../lib/end-outside/start.ts';
import type { IProcStart } from '../../lib/end-outside/ports.ts';

/** The real `/proc`. A process that is not there is `undefined`; a computer without `/proc` throws, with the reason in words. */
export class RealProcStart implements IProcStart {
  async startOf(pid: number): Promise<string | undefined> {
    let text: string;
    try {
      text = await readFile(`/proc/${String(pid)}/stat`, 'utf8');
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ENOENT' || code === 'ESRCH') {
        // No such process, or no /proc at all: tell them apart by the folder itself.
        const proc = await readFile('/proc/self/stat', 'utf8').then(
          () => true,
          () => false,
        );
        if (proc) return undefined;
        throw new Error(
          'this computer has no /proc, so no ferret has a group of its own here and nothing outside one can be ended',
        );
      }
      throw error;
    }
    const start = startTicksOf(text);
    if (start === undefined) throw new Error(`process ${String(pid)} could not be read`);
    return start;
  }
}
