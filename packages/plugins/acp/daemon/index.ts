import { implementDaemon } from '@ferretry/kernel/manifest';
import { ok } from '@ferretry/std';
import manifest from '../manifest.ts';
import { ChildLedger } from './adapters/children.ts';
import { hostProcessGroups } from './adapters/process-groups.ts';
import { PendingTurns, TranscriptFiles } from './adapters/transcripts.ts';
import { plainServers } from './lib/mcp.ts';
import { AcpRunner } from './runner.ts';

export default implementDaemon(manifest, {
  build({ kernel, uses }) {
    const runner = new AcpRunner({
      spawn: kernel.spawn,
      clock: kernel.clock,
      redaction: kernel.redaction,
      log: kernel.log.child('acp'),
      transcripts: new TranscriptFiles(kernel.state, kernel.redaction),
      pending: new PendingTurns(kernel.state),
      children: new ChildLedger(kernel.state, hostProcessGroups()),
      // This build has no way to open a `${secret:NAME}` for an agent (use, never read): a server that names one is refused.
      mcp: async (_ferret, servers) => plainServers(servers),
      // Terminals owns the ferret limits: every agent child is put in its ferret's own slice through its Placement port. Without
      // Terminals (a build that leaves it out) the command runs as it is given.
      place: async (ferret, command) => (await uses.placement.current()?.place(ferret, command)) ?? ok(command),
    });
    // Every agent child leads its own process group, so none dies with the daemon by itself: a stop ends them all, here. A daemon
    // killed outright runs no stop; what it left (each child was written down at spawn) is ended by the first question the boot asks
    // the runner (`gone`, `interruption`) or the first start, whichever comes first (`AcpRunner.reap`).
    kernel.lifecycle.onStop(() => runner.shutdown());
    return { hooks: { 'runners:acp': runner }, provides: { acp: runner } };
  },
});
