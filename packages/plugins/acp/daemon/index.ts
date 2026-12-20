import { implementDaemon } from '@ferretry/kernel/manifest';
import { ok } from '@ferretry/std';
import manifest from '../manifest.ts';
import { AcpHarnessQuirks } from '../contract/harness-quirks.ts';
import { HarnessEntries } from './adapters/harness-entries.ts';
import { AcpEntryDirectory } from './lib/harness-directory.ts';
import { AcpEntryInstaller } from './lib/harness-install.ts';
import { registryHarnessApproved } from './lib/harness-approval.ts';
import { createAcpHarness } from './harness.ts';
import { harnessPartProvider } from './registry.ts';
import { ChildLedger } from './adapters/children.ts';
import { hostProcessGroups } from './adapters/process-groups.ts';
import { PendingTurns, TranscriptFiles } from './adapters/transcripts.ts';
import { plainServers } from './lib/mcp.ts';
import { AcpRunner } from './runner.ts';

export default implementDaemon(manifest, {
  build({ kernel, uses, hooks }) {
    const entries = new HarnessEntries(kernel.state);
    const approvals = async () => (await uses.catalogs.current()?.approvedParts('harness')) ?? [];
    const directory: AcpEntryDirectory = new AcpEntryDirectory(
      {
        entries: () => entries.entries(),
        read: async key => {
          const row = await entries.read(key);
          return row !== undefined && registryHarnessApproved(row, await approvals()) ? row : undefined;
        },
      },
      (entry, approved) =>
        createAcpHarness(entry, kernel, () => runner, runner, approved, hooks.providers(AcpHarnessQuirks)),
    );
    const runner: AcpRunner = new AcpRunner({
      harnesses: () => directory,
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
    return {
      beforeListen: async () => {
        const approved = await approvals();
        await entries.hydrate(row => registryHarnessApproved(row, approved));
      },
      hooks: {
        'runners:acp': runner,
        'harnesses.acp:acp': directory,
        'catalog.parts:harness': harnessPartProvider(new AcpEntryInstaller(entries)),
        'acp.harness.quirks:standard': {},
      },
      provides: { acp: runner },
    };
  },
});
