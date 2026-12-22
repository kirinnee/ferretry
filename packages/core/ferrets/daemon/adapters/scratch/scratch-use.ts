import type { HostFactsPort } from '@ferretry/kernel/contract';

const within = (folder: string, target: string): boolean => target === folder || target.startsWith(`${folder}/`);
const codeOf = (error: unknown): string | undefined => (error as { code?: string }).code;
const GONE = new Set(['ENOENT', 'ESRCH']);

/**
 * Whether any process has the folder as its working folder or holds a file under it open. `true` and `undefined` both keep
 * the folder: a same-user process this daemon cannot read, or a host that cannot look (macOS), is "cannot tell", never "no".
 * A process of ANOTHER user that cannot be read is skipped (its files are not ours to protect from a daemon that cannot
 * remove them). Reads only `/proc`; nothing is launched.
 */
export async function scratchInUse(facts: HostFactsPort, folder: string): Promise<boolean | undefined> {
  if (facts.platform !== 'linux') return undefined;
  try {
    const own = /^Uid:\s+(\d+)/mu.exec(await facts.procFile('self', 'status'))?.[1];
    if (own === undefined) return undefined;
    for (const pid of await facts.pids()) {
      const cwd = await facts.procWorkingDirectory(pid).catch(() => undefined);
      if (cwd !== undefined && within(folder, cwd)) return true;
      let fds: readonly string[];
      try {
        fds = await facts.procFds(pid);
      } catch (error) {
        if (GONE.has(codeOf(error) ?? '')) continue;
        const status = await facts.procFile(pid, 'status').then(
          text => ({ text }),
          (failure: unknown) => ({ gone: GONE.has(codeOf(failure) ?? '') }),
        );
        // Gone while looked at: no opinion. Someone else's: not ours. Ours and unreadable: cannot tell.
        if ('gone' in status && status.gone) continue;
        if ('text' in status && (/^Uid:\s+(\d+)/mu.exec(status.text)?.[1] ?? own) !== own) continue;
        return undefined;
      }
      for (const fd of fds) {
        const link = await facts.procFdLink(pid, fd).catch(() => undefined);
        if (link !== undefined && within(folder, link.replace(/ \(deleted\)$/u, ''))) return true;
      }
    }
    return false;
  } catch {
    return undefined;
  }
}
