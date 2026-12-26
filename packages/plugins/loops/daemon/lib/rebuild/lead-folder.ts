/**
 * The one thing the loop reads of the lead's own folder beside its commit: how many files there are not committed. A build starts from
 * the commit, so those are not in it, and the lead is told instead of finding out after the pass.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { HostDeps } from '../rounds/adapters.ts';
import type { LeadFolder } from './ports.ts';

export const leadFolder = (host: Pick<HostDeps, 'spawn' | 'work'>): LeadFolder => ({
  uncommitted: async (lead, folder) => {
    const root = host.work(lead as FerretId).resolve('');
    if (!root.ok || (folder !== root.value && !folder.startsWith(`${root.value}/`))) return 0;
    // `--no-optional-locks`: reading the state must not write the index of a folder that is not ours.
    const read = await host.spawn.run(
      'git',
      ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'],
      {
        cwd: folder as never,
        sealed: true,
      },
    );
    return read.exitCode === 0 ? read.stdout.split('\n').filter(line => line !== '').length : 0;
  },
});
