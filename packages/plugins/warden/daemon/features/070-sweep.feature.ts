import type { FerretId } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
import { boardReader } from '../board.ts';
import { StateMachineMembers, StateOutageStore, StateWardenJevCheckLog } from '../adapters/index.ts';
import { StateStuckWork } from '../adapters/stuck-work.ts';
import { exchangeSends, limitedFerrets, withLiveness, withRateLimited } from '../fleet.ts';
import { conversationIdleAlone } from '../idle-alone-port.ts';
import { onceFiled } from '../lib/filed-reports.ts';
import { tellDriven } from '../lib/driven-sightings.ts';
import { fleetAccountHealth } from '../lib/fleet-account-health.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { conversationStuckInbox, conversationStuckInput, drivenFerrets } from '../stuck-ports.ts';
import { keptJobsSection } from '../lib/focus-task.ts';
import { INBOX_STUCK_REF, StuckInboxList } from '../lib/inbox-stuck-list.ts';
import { INPUT_STUCK_REF, StuckInputList } from '../lib/input-stuck-list.ts';
import { asleepAt } from '../lib/stuck-awake.ts';
import { stuckRowSourcesOf } from '../lib/stuck-work-rows.ts';
import { BlessingTracker, WardenSweepService, type WardenSweepPorts, type WardenSweepSettings } from '../lib/sweep.ts';
import { wardenTriggerEnabled } from '../lib/triggers.ts';
import { hostLoad } from '../host-load.ts';
import { parseWardenConfigPatch } from '../lib/config.ts';
import { isoFromMs } from '../lib/time.ts';
import { type WardenContext, type WardenBindings, BINARY } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({
  host,
  kernel,
  ferrets,
  conversation,
  nowMs,
  agenda,
  machineNotices,
  nowIso,
  reader,
  artifacts,
  configStore,
  naming,
  browsers,
  pulse,
  remedies,
  fleetNow,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  | 'host'
  | 'kernel'
  | 'ferrets'
  | 'conversation'
  | 'nowMs'
  | 'agenda'
  | 'machineNotices'
  | 'nowIso'
  | 'reader'
  | 'artifacts'
  | 'configStore'
  | 'naming'
  | 'browsers'
  | 'pulse'
  | 'remedies'
  | 'fleetNow'
  | 'currentConfig'
> & {
  readonly late: Pick<
    WardenBindings,
    | 'investigationsHeld'
    | 'jevHeld'
    | 'selfWatch'
    | 'loadWait'
    | 'facts'
    | 'stuckPorts'
    | 'waitingForReset'
    | 'strayLogins'
    | 'monitorOn'
    | 'liveness'
    | 'stuckLadder'
    | 'leadTeller'
    | 'spawner'
    | 'agents'
    | 'revive'
    | 'autoMove'
    | 'inboxFix'
    | 'loop'
    | 'outage'
    | 'mcpOutdated'
    | 'driven'
  >;
}) {
  /** The board as the Warden reads it (the sweep and the done check): off, no port. */
  const wardenBoard = () => {
    const board = host.board();
    return board === undefined
      ? undefined
      : boardReader(board, {
          // A helper is a ferret another ferret started: it may not move tasks, so its brief does not say to.
          isHelper: async ferret => (await ferrets.get(ferret as FerretId))?.parent !== undefined,
          jobsSection: async ferret => {
            const kept = await host.jobKeeper?.()?.jobs(ferret);
            return kept === undefined ? undefined : keptJobsSection(kept, nowMs());
          },
        });
  };
  const ports: WardenSweepPorts = {
    investigationsHeld: late.investigationsHeld,
    jevHeld: late.jevHeld,
    orphans: {
      // Every orphaned card nobody can be messaged about is a row of ONE item on the machine board, as v4 listed
      // them (a standing raise): the same item while the list changes, nothing written when it is the same,
      // closed when it is empty, and raised again after the owner closed it only when a card joins. An Agenda that
      // refuses it makes the sweep journal `fleet.warden_orphan_failed` once per reason and try again next sweep:
      // one attempt of one item.
      sync: async (item, announce) => {
        await agenda.standingOrphans(item, announce);
      },
      // The per-card asks an earlier Warden left on ferret boards, closed once (the memory names which boards).
      remove: async resolution => {
        await agenda.resolveSource(resolution.sessionId, 'agent-raised', resolution.sourceRef, resolution.note);
      },
    },
    // THE SEAM THAT KEEPS "NO UNATTENDED SPEND BY SURPRISE": the Jev key is spent only by the kernel
    // (`kernel.secrets.send`, D2 #19), and only once the OWNER wrote `jev.key: ${secret:JEV_API_KEY}` into warden.yaml;
    // until then every call is `not_set` and nothing leaves the machine. The layer and its caps still gate each call.
    // GAP(warden): this one line is untested through a sweep (5.0 Ferrets reports no state a Jev-triaged flag comes
    // from); the guard over `kernelSecretSender` is tested on a host with the Warden's own manifest
    // (tests/unit/jev-kernel-secret.test.ts).
    guard: late.stuckPorts.guard,
    ...(late.stuckPorts.spend === undefined ? {} : { spend: late.stuckPorts.spend }),
    evidence: { evidence: async () => ({ recentTurns: [] }) },
    redactor: late.stuckPorts.redactor,
    remedies,
    // An investigation is priced from its OWN analytics row — one keyed read per investigation, never a read of the
    // whole history per item. Unpriced (or Usage off) is `undefined`, and the sweep asks again for a day.
    costs: { costUsd: async investigator => await host.usage()?.sessionCostUsd?.(investigator) },
    // The zone a device really reported (memory only): a message that names a time says it there. None: UTC, named.
    reportedZone: () => host.usage()?.reportedTimeZone?.(),
    feed: { board: async ferret => await agenda.feed(ferret) },
    // The ferrets the owner drives: seen and told, nothing pressed, started or stopped (`lib/driven-sightings.ts`).
    driven: {
      tell: async sightings => {
        const mask = async (text: string): Promise<string> =>
          await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text));
        await tellDriven(
          {
            standing: async (sessionId, sourceRef) => await agenda.noticeStanding(sessionId, sourceRef),
            raise: async (sessionId, notice) =>
              (await agenda.notice(sessionId, {
                sourceRef: notice.sourceRef,
                subject: await mask(notice.subject),
                why: await mask(notice.why),
                context: await mask(notice.context),
                howToResolve: notice.howToResolve,
              })) !== 'rejected',
            open: async () => (await agenda.openOldNotices()).map(({ id, key }) => ({ id, key })),
            close: async ids => await agenda.closeOldNotices(ids),
            nameOf: async sessionId => (await ferrets.get(sessionId as FerretId).catch(() => undefined))?.name,
            mask,
          },
          sightings,
        );
      },
    },
    fleet: {
      fleet: async () => {
        const fleet = await fleetNow();
        const limited = await limitedFerrets(ferrets, await late.waitingForReset());
        if (!late.monitorOn()) return withRateLimited(fleet, limited);
        const now = isoFromMs(nowMs());
        const leftovers = browsers() !== undefined;
        return withRateLimited(
          fleet.map(session => withLiveness(session, late.liveness, now, leftovers)),
          limited,
        );
      },
      // A monitor that has stopped seeing is ONE fault of this daemon, never one per ferret.
      monitorStalled: () => late.monitorOn() && late.liveness.stalled(),
      // The header's Why line: a login that was not put right outranks the reflex's own step.
      ladderStep: id => {
        const login = late.strayLogins.why(id);
        if (login !== undefined) return { step: login };
        return late.monitorOn() ? late.liveness.ladderStep(id) : undefined;
      },
      hostLoad: host.hostLoad ?? hostLoad,
    },
    ladder: late.stuckLadder,
    lead: async request => await late.leadTeller.tell(request),
    offline: async fresh => await (fresh === true ? late.outage.offlineFresh() : late.outage.offlineNow()),
    offlineKnown: () => late.outage.offlineKnown(),
    outages: new StateOutageStore(kernel.state),
    after: (ms, action) => kernel.clock.after(milliseconds(ms), action),
    spawner: late.spawner,
    artifacts: onceFiled(artifacts),
    state: late.stuckPorts.state,
    config: configStore,
    agents: late.agents,
    // The SAME facts the auto-move reads (050), never a second feed: a login over its limit is seen by failover status and by
    // the demotion reconcile. Facts that cannot be read throw; the sweep reads that as no evidence (every account stays eligible).
    usage: { accounts: async () => fleetAccountHealth(await late.facts.facts()) },
    verdicts: { recent: async scope => await reader.readVerdicts(undefined, scope).catch(() => undefined) },
    attention: agenda,
    journal: late.stuckPorts.journal,
    jevChecks: new StateWardenJevCheckLog(kernel.state, nowMs),
    revive: late.revive,
    autoMove: late.autoMove,
    inboxFix: late.inboxFix,
    // Board off (or not loaded): no port, so no card is reported orphaned and none is cleared.
    board: wardenBoard,
    asleep: async () => {
      const looks = await new StateStuckWork(kernel.state).read();
      return asleepAt(looks?.asleep ?? [], looks?.lastLook, isoFromMs(nowMs()));
    },
    // The send ledgers: an overdue sub-ferret is flagged `report_overdue`, nudged once, its parent told (waiting or done ferrets are skipped).
    exchanges: { sends: async ferret => await exchangeSends(conversation, ferret as FerretId) },
    // A ferret that works alone, whose turn is over, and that never said done: one push, then the way up (`idle-alone.ts`).
    idleAlone: conversationIdleAlone(conversation, agenda, ferrets, late),
    // Our typed-and-unsent message and a queue stuck past due (B187): read from Conversation, acted on only through its verified paths, ONE notice each.
    stuckInput: conversationStuckInput(
      conversation,
      new StuckInputList(new StateMachineMembers(kernel.state, INPUT_STUCK_REF), machineNotices, nowIso),
      { record: (type, data) => kernel.log.info(type, data) },
      drivenFerrets(ferrets, late),
    ),
    stuckInbox: conversationStuckInbox(
      conversation,
      new StuckInboxList(new StateMachineMembers(kernel.state, INBOX_STUCK_REF), machineNotices, nowIso),
      drivenFerrets(ferrets, late),
    ),
    nowMs,
    capabilities: () => `${crypto.randomUUID()}${crypto.randomUUID().replaceAll('-', '')}`,
  };
  const settings: WardenSweepSettings = {
    clientName: BINARY,
    wardenCwd: '',
    supervisesMonitors: true,
    // The investigation holds no credential and cannot move a ferret: its `MOVE (agent)` is only a question the owner approves, marked login or not.
    // If this is ever switched on, its "Move candidates" must list only logins the owner marked (`allowedMove`) THAT day.
    mayAct: false,
    machineName: () => undefined,
  };
  // Every route and every task reads and writes through the plain ports ...
  const blessings = new BlessingTracker();
  const service = new WardenSweepService(ports, settings, blessings);
  // ... and the sweep run by the loop alone goes through ports that report each step as it settles (the watch's progress comes ONLY from
  // `run()`: a status read every few seconds must never hide a hung sweep). Nothing is refused or cancelled.
  const runService = new WardenSweepService(pulse.stepping(ports), settings, blessings);
  // A ferret that stopped without saying done and has no lead is a row of the one "Stuck work" item (the loop's service ran the last look).
  stuckRowSourcesOf(kernel).add({ rows: async () => [...runService.idleAloneRows(), ...service.idleAloneRows()] });
  const port: Partial<WardenApi> = {
    status: async scope => {
      const due = late.loop.nextDueAtMs();
      const status = await service.status(due === undefined ? undefined : isoFromMs(due), scope);
      const view = scope === undefined ? { ...status, mcpOutdated: [...(await late.mcpOutdated())] } : status;
      // The owner's view says whether Warden's own sweep is healthy; a ferret's view is built field by field and never carries it.
      const { armed, state, since, sentence } = await late.selfWatch.read();
      // The Warden's own open notices, read from Asks now; a read that fails says nothing (unknown), never "none".
      const notices = scope === undefined ? await agenda.openMachineNotices().catch(() => undefined) : undefined;
      const ferretNotices = scope === undefined ? await agenda.openFerretNotices().catch(() => undefined) : undefined;
      // Whether a busy computer holds the optional work (owner's view only), and since when, if this daemon knows it.
      const busy = scope === undefined ? late.loadWait() : undefined;
      const seen = {
        ...view,
        ...(busy === undefined
          ? {}
          : {
              loadWait: {
                reason: busy.reason,
                ...(busy.cpuOnly === true ? { cpuOnly: true as const } : {}),
                ...(busy.since === undefined ? {} : { since: instantFromEpochMs(busy.since) }),
              },
            }),
        ...(notices === undefined ? {} : { notices: [...notices] }),
        ...(ferretNotices === undefined ? {} : { ferretNotices: [...ferretNotices] }),
      };
      return armed
        ? {
            ...seen,
            selfWatch: {
              state,
              ...(since === undefined ? {} : { since }),
              ...(sentence === undefined ? {} : { sentence }),
            },
          }
        : seen;
    },

    run: async spawn => await late.loop.run(spawn),

    config: async () => naming(await service.view()),

    // A save that asks to name a key already named names nothing, so the journal does not say it did.
    updateConfig: async (patch, options) =>
      naming(
        await service.updateConfig(
          parseWardenConfigPatch(patch),
          options?.nameJevKey === true && configStore.jevKeyNamed() ? { ...options, nameJevKey: false } : options,
        ),
      ),

    nameJevKey: async () => {
      const held = await configStore.nameJevKey();
      const view = naming(await service.view());
      return held.length === 0 ? view : { ...view, held: [...held] };
    },

    agenda: async scope => await service.agenda(scope),

    // Queued inside the sweep chain, then a sweep right behind it: if a slot is free the investigation starts now.
    investigate: async (ferret, note) => {
      const queued = await late.loop.exclusive(async () => await service.requestInvestigation(ferret, note));
      if (queued.state === 'running') return queued;
      await late.loop.run(false).catch(() => undefined);
      return await service.investigationStatus(ferret);
    },

    leave: async (ferret, duration) =>
      await late.loop.exclusive(async () => await service.leaveAlone(ferret, duration)),

    nudgeSweep: trigger => {
      void currentConfig()
        .then(config => {
          if (config.enabled && wardenTriggerEnabled(trigger, config.events)) late.loop.trigger();
        })
        .catch(() => undefined);
    },
  };
  return { bindings: { wardenBoard, service, runService }, port };
}

export default {
  id: 'sweep',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
