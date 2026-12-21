import { implementDaemon } from '@ferretry/kernel/manifest';
import { milliseconds, ok } from '@ferretry/std';
import manifest from '../manifest.ts';
import { AcpHarnessQuirks } from '../contract/harness-quirks.ts';
import { HarnessEntries } from './adapters/harness-entries.ts';
import { AcpEntryDirectory } from './lib/harness-directory.ts';
import { AcpEntryInstaller } from './lib/harness-install.ts';
import { registryHarnessApproved } from './lib/harness-approval.ts';
import { AcpRegistryApprovals } from './lib/registry-approvals.ts';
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
    const approvals = new AcpRegistryApprovals(kernel.clock);
    let booting = false;
    let loading: Promise<void> | undefined;
    const load = (): Promise<void> => {
      booting = true;
      if (loading !== undefined) return loading;
      loading = (async () => {
        const approved = await approvals.read();
        await entries.hydrate(row => registryHarnessApproved(row, approved));
      })().finally(() => {
        loading = undefined;
      });
      return loading;
    };
    const directory: AcpEntryDirectory = new AcpEntryDirectory(
      {
        entries: () => entries.entries(),
        read: async key => {
          const row = await entries.read(key);
          return row !== undefined && registryHarnessApproved(row, await approvals.read()) ? row : undefined;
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
      transcripts: new TranscriptFiles(kernel.clock, kernel.state, kernel.redaction, {
        after: (ms, run) => kernel.clock.after(milliseconds(ms), run),
      }),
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
        booting = true;
        if (approvals.isBound()) await load();
        else {
          // Receipts let a pending start wait for wiring; they never approve a launch by themselves.
          await entries.hydrate();
          if (approvals.isBound()) await load();
        }
      },
      hooks: {
        'runners:acp': runner,
        'harnesses.acp:acp': directory,
        'registry.parts:harness': harnessPartProvider(new AcpEntryInstaller(entries), read => {
          approvals.bind(read);
          if (booting) void load().catch(() => undefined);
        }),
        'acp.harness.quirks:standard': {},
      },
      provides: { acp: runner },
    };
  },
});
