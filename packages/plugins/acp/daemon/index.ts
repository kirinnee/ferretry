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
import { ACP_RUN_SECRETS } from '../contract/index.ts';
import { StateRunJournals } from './adapters/run-journal.ts';
import { RunSecrets } from './adapters/run-secrets.ts';
import { LazyJournals } from './held-runs.ts';
import { auditKind } from '@ferretry/core-gate/contract';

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
    const transcripts = new TranscriptFiles(kernel.clock, kernel.state, kernel.redaction, {
      after: (ms, run) => kernel.clock.after(milliseconds(ms), run),
    });
    // The runs of held agents: kept only where the Vault can seal their MCP values (else every agent is a child of the daemon, as before).
    let journals: StateRunJournals | undefined;
    const journalsOnceSealed = (): StateRunJournals | undefined => {
      const sealed = uses.sealed.current();
      if (journals === undefined && sealed !== undefined)
        journals = new StateRunJournals({
          state: kernel.state,
          transcripts,
          secrets: new RunSecrets(sealed.open(kernel.state, ACP_RUN_SECRETS)),
          redaction: kernel.redaction,
          clock: kernel.clock,
        });
      return journals;
    };
    const runner: AcpRunner = new AcpRunner({
      held: { pipes: () => uses.heldPipes.current(), journals: new LazyJournals(journalsOnceSealed) },
      // An agent that went on without our yes: one line in the security log, names and ids only (docs/audit.md, "A yes nobody gave").
      audit: ({ ferret, requestId }) => {
        void uses.gate
          .current()
          ?.audit({
            event: auditKind('agent.went-on-without-yes'),
            actor: { kind: 'host' },
            subject: ferret,
            outcome: 'refused',
            detail: { requestId },
          })
          .catch(() => undefined);
      },
      // Every wish gets its task (docs/board.md): whoever keeps a ferret's work says it, and without them nothing is said and nothing held.
      rule: {
        note: async ferret => await uses.ferrets.current()?.workRule?.(ferret, 'prompt'),
        handOver: async (ferret, acts) => await uses.ferrets.current()?.mayHandOver?.(ferret, acts),
      },
      harnesses: () => directory,
      spawn: kernel.spawn,
      clock: kernel.clock,
      redaction: kernel.redaction,
      log: kernel.log.child('acp'),
      transcripts,
      pending: new PendingTurns(kernel.state),
      children: new ChildLedger(kernel.state, hostProcessGroups()),
      // This build has no way to open a `${secret:NAME}` for an agent (use, never read): a server that names one is refused.
      mcp: async (_ferret, servers) => plainServers(servers),
      // Terminals owns the ferret limits: every agent child is put in its ferret's own slice through its Placement port. Without
      // Terminals (a build that leaves it out) the command runs as it is given.
      place: async (ferret, command) => (await uses.placement.current()?.place(ferret, command)) ?? ok(command),
      ends: {
        began: async (ferret, agent) => await uses.placement.current()?.began(ferret, agent),
        end: async (ferret, endAgent) => {
          const placement = uses.placement.current();
          if (placement === undefined) await endAgent();
          else await placement.end(ferret, endAgent);
        },
        noteStarted: async ferret => await uses.placement.current()?.noteStarted(ferret),
      },
    });
    // Every agent child leads its own process group, so none dies with the daemon by itself: a stop ends them all, here. A daemon
    // killed outright runs no stop; what it left (each child was written down at spawn) is ended by the first question the boot asks
    // the runner (`gone`, `interruption`) or the first start, whichever comes first (`AcpRunner.reap`).
    kernel.lifecycle.onStop(() => runner.shutdown());
    return {
      beforeListen: async () => {
        // Every held agent is joined again from here; each door of the runner waits for its own ferret's join.
        runner.boot();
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
