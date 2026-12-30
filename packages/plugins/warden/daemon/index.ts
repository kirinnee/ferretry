import { implementDaemon } from '@ferretry/kernel/manifest';
import type { RouteHandler } from '@ferretry/kernel/contract';
import { HARNESS_DIALOG_RULES_KEY, WardenDialogRulesClaude, WardenDialogRulesCodex } from '../contract/dialog-rules.ts';
import { WARDEN_CONFIG } from '../contract/state.ts';
import { type WardenFile, wardenNamesJevKey } from '../contract/wire.ts';
import manifest from '../manifest.ts';
import { isLaunchChange } from './lib/launch-change.ts';
import { wardenSignalTrigger } from './lib/triggers.ts';
import { toWireBlessing, toWireFlag, toWireLeave, toWireRun } from './lib/wire-map.ts';
import { wardenRoutes } from './routes.ts';
import { mergeWardenRoutes } from './lib/feature-routes.ts';
import { ConfigWardenConfigStore } from './adapters/config-store.ts';
import { kernelSecretSender } from './adapters/index.ts';
import { jobsCanBeStopped } from './lib/auto-move-ports.ts';
import { toEach, wardenListeners } from './lib/event-listeners.ts';
import { CallBudget, WardenDecisions } from './lib/decisions.ts';
import { maskedRedactor } from './lib/masked-redactor.ts';
import { createWardenSubsystem, stopwatch } from './subsystem.ts';
import { selfWatchFinding } from './lib/self-watch-finding.ts';

/**
 * Warden (§2.3): the sweep that watches ferrets, flags trouble and applies the remedies the owner allowed.
 *
 * DECLARED GAPS, each with its reason in `ports-pending.json` `pendingReasons.warden`.
 * The sweep sees only what Ferrets, Conversation and Asks tell it, so:
 * - Pane-level liveness (frozen frames, token counters, tool processes) is today's liveness monitor, fed by Terminals'
 *   `liveness` look at each ferret's own pane and Conversation's transcript tail every 30 s while Terminals (an
 *   optional use) is on; off, `dead_monitor`, `sus_*` and `agent_frozen` do not run. A browser left under a pane is
 *   closed through Browsers' `closeLeftoverBrowsers` (an optional use) behind today's `mayActAlone.closeLeftovers`;
 *   off, that check does not run. A quiet ferret is chosen for a reflex nudge once, never one that declared a wait,
 *   each timed by its own nudge and frozen times (`FerretSummary.waiting`, `nudgeAfterSeconds`, `killAfterSeconds`).
 * - A sub-ferret overdue on a report is chosen for a nudge and its parent for a tell, skipping one that declared a
 *   wait or said `signal done` (`FerretSummary.waiting` / `finishedAt`). BUT NO NUDGE IS TYPED YET: both go
 *   through `ConversationApi.send`, which refuses until Conversation's terminal seam lands, so every reflex nudge
 *   is recorded as a failed act, and an overdue nudge or tell is tried once per unanswered message (not on every
 *   sweep) and recorded as failed. The revive notice is the same send: it is journalled apart, and the resume it
 *   follows stands (`daemon/remedies.ts`), so the revive limits count it.
 * - Auto-revive resumes a ferret Ferrets reports as having died (`FerretSummary.cause`) through `FerretsApi.resume`
 *   (automatic), only while the machine's auto-resume switch (Runtimes' `autoResume()`; there is no per-ferret one) reads
 *   on, and at most 3 times per ferret per rolling hour. A failover act is a move through `FerretsApi.move`, and so is every automatic one: the sweep routes both
 *   through the auto-move service (`subsystem.ts`), which reads the fleet facts from Runtimes, Logins and Usage and asks
 *   Accounts ONE yes or no for the owner hold (an input card, a sign-in waiting on their phone, a plan card, a copied
 *   secret: a ferret with any is never moved, and a hold that cannot be checked is a hold). GAP: Ferrets publishes no
 *   read of a ferret's background jobs, so the mover sees none and a move is never forced: the move's own safety check
 *   refuses a ferret with jobs, the owner is told once, and the ask-to-stop and force-stop paths wait for that read;
 *   and a terminal or browser the ferret handed to the owner is not on any port, so it is not part of the hold.
 * - An investigator is a ferret the Warden starts through Ferrets (`daemon/spawner.ts`), as the Warden and under an agent
 *   origin, in a folder of its own that the kernel's scratch port made outside the Ferretry home. It hands its report
 *   back as the message of its last `signal done`; Ferrets keeps that as its summary and the first read after it
 *   finished files it, masked, as the report (`FileWardenArtifacts.readReport`).
 * - The Jev guard is the real one, and the KERNEL places its key (`kernel.secrets.send`): the Warden never holds it.
 *   It is spent only once the owner wrote `jev.key: ${secret:JEV_API_KEY}` into warden.yaml (an agent's write that
 *   adds it is held) and the Vault holds the key; until then it answers `not_set` and no request leaves the machine.
 *   The layer switch, the caps, pacing and per-day rules still gate every call in the sweep.
 * - A nudge is typed through Conversation as its `warden` caller (never as the owner or a ferret); a standing machine notice is re-worded in
 *   place by a standing raise (a per-ferret notice is left as it is while open); unattended is the ferret's own start mode, as today.
 * - Board is an optional use: on, a card Board calls orphaned is flagged `orphaned_card` (read through Board's
 *   contract, every page of them, with each lane named from Board's lane sets); off, that flag does not run. A
 *   resumed auto ferret is told its focus card from Board's `focusOf` (`daemon/board.ts`).
 * - The stuck-input/inbox acts are absent, so their flags do not occur; the machine lists and the declared-wait
 *   watcher of today are not part of this port (an orphaned card is told by a notice on one ferret's board instead).
 */
export default implementDaemon(manifest, {
  build(ctx) {
    const { kernel } = ctx;
    const { ferrets, conversation, asks } = ctx.needs;
    // One decision API for the Warden's own command prompts and for the plugins that ask through the `decisions` port.
    const decisions = new WardenDecisions({
      config: () => ((kernel.config.file(WARDEN_CONFIG) ?? {}) as WardenFile).decisionApi,
      jevKeyNamed: () => wardenNamesJevKey((kernel.config.file(WARDEN_CONFIG) ?? {}) as WardenFile),
      authorizer: kernelSecretSender(kernel.secrets),
      stopwatch,
      redactor: maskedRedactor(kernel.redaction),
      budget: new CallBudget(() => kernel.clock.nowMs()),
      warn: (what, detail) => kernel.log.warn(`warden: ${what}`, detail),
    });
    const featureRoutes: Record<string, RouteHandler> = {};
    const launchListeners: ((ferret: string, left: boolean) => void)[] = [];
    const { behind: behindListeners, cap: capListeners } = wardenListeners();
    const subsystem = createWardenSubsystem({
      routes: featureRoutes,
      launchListeners,
      behindListeners,
      capListeners,
      kernel,
      decisions,
      ferrets,
      conversation,
      asks,
      usage: () => ctx.uses.usage.current(),
      logins: () => ctx.uses.logins.current(),
      accounts: () => ctx.uses.accounts.current(),
      runtimes: () => ctx.uses.runtimes.current(),
      board: () => ctx.uses.board.current(),
      tidy: () => ctx.uses.tidy?.current(),
      projects: () => ctx.uses.projects.current(),
      pulls: () => ctx.uses.pulls.current(),
      terminals: () => ctx.uses.terminals.current(),
      mcp: () => ctx.uses.mcp.current(),
      browsers: () => ctx.uses.browsers.current(),
      // The built-in dialog rules live in the harness plugins; read live, so one that starts late is heard from the next look.
      dialogRules: () => [
        { harness: 'claude', provided: ctx.hooks.provider(WardenDialogRulesClaude, HARNESS_DIALOG_RULES_KEY) },
        { harness: 'codex', provided: ctx.hooks.provider(WardenDialogRulesCodex, HARNESS_DIALOG_RULES_KEY) },
      ],
    });

    // Arming reads the interval from `warden.yaml` and starts the timer: after `build`, in a job (§7.6 step 4).
    let disarm: (() => void | Promise<void>) | undefined;
    kernel.lifecycle.onStop(() => disarm?.());
    kernel.jobs.add({
      id: 'warden-arm',
      schedule: { onceAfterStart: true },
      lane: 'main',
      run: async () => {
        disarm = subsystem.arm();
        // Logins says once that ferrets move by themselves now, and what becomes of their background jobs; what the file says of those is asked of here.
        // Where no job can be stopped there is nothing to say of them: they hold a move whatever the file says.
        ctx.uses.logins
          .current()
          ?.jobsUnderMoves?.(async () =>
            jobsCanBeStopped(kernel.selfCounters.platform)
              ? new ConfigWardenConfigStore(kernel.config).jobsUnderMoves()
              : undefined,
          );
      },
    });

    return {
      doctor: {
        // Warden watching its own sweep: nothing before the sweep loop is armed, then one row.
        'warden-self-watch': async () => selfWatchFinding(await subsystem.selfWatch()),
      },
      routes: mergeWardenRoutes(wardenRoutes(subsystem, ferrets, subsystem.dialogs, ctx), featureRoutes, [
        'GET /v1/warden/command-refusals',
        'POST /v1/warden/command-overrule',
        'POST /v1/warden/stops/ack',
        'GET /v1/warden/stops',
        'GET /v1/warden/setup-answer',
        'PUT /v1/warden/setup-answer',
      ]),
      provides: {
        decisions,
        openStops: {
          report: async stop => await subsystem.stops.report(stop),
          settle: async (key, why) => await subsystem.stops.settle(key, why),
          read: async keys => await subsystem.stops.read(keys),
        },
        warden: {
          flags: async () => (await subsystem.status()).anomalies.map(toWireFlag),
          config: async () => (await subsystem.config()).config,
          configure: async patch => (await subsystem.updateConfig(patch)).config,
          sweep: async options => toWireRun(await subsystem.run(options.spawn)),
          investigate: async request => {
            const view = await subsystem.investigate(request.ferret, request.note);
            return { state: view.state, message: view.message };
          },
          leave: async request => toWireLeave(await subsystem.leave(request.ferret, request.duration)).blessing,
          blessed: async ferret => {
            const blessing = (await subsystem.status()).blessings.find(entry => entry.sessionId === ferret);
            return blessing === undefined ? undefined : toWireBlessing(blessing);
          },
        },
      },
      subscribers: {
        'mcp.ferrets-behind': toEach(behindListeners),
        'usage.budget-reached': toEach(capListeners),
      },
      hooks: {
        'auto-resume.decide': input => subsystem.takeBootRecovery(input),
        // A stop of a ferret was attempted (anyone's, a whole tree's one by one): the stop check looks again after its grace. It reads
        // the intent, so a move's or a restart's release (which can fail with the old ferret still live) is never taken for a stop.
        'ferret.stop_intent': payload => subsystem.stopping(payload.ferret, payload.intent, payload.launch),
        'ferret.changed': payload => {
          if (payload.state === 'stopped') subsystem.nudgeSweep('paneDied');
          // A launch writes the ferret `starting` (a fresh start says `started`, an attach comes back `working` from
          // `stopped`): the quiet clock starts there.
          if (isLaunchChange(payload)) {
            subsystem.launched(payload.ferret);
            for (const listener of launchListeners) listener(payload.ferret, false);
          }
          // Left the live roster: what is held for it, and its launch count, go.
          if (payload.change === 'archived' || payload.change === 'removed')
            for (const listener of launchListeners) listener(payload.ferret, true);
        },
        // A harness's own hook said so (docs/launch-settings.md): sweep now, not at the next minute.
        'ferret.signal': payload => {
          if (payload.kind === 'compaction-start' || payload.kind === 'compaction-done')
            subsystem.compacted(payload.ferret, payload.kind === 'compaction-start' ? 'start' : 'done');
          subsystem.nudgeSweep(wardenSignalTrigger(payload.kind));
        },
        'turn.ended': () => subsystem.nudgeSweep('turnEnd'),
      },
    };
  },
});
