import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { livenessTargets, modelEvidence, transcriptDigest } from '../fleet.ts';
import { type LivenessSample, wholeLookDue } from '../lib/liveness.ts';
import { leadOf } from '../lib/lead.ts';
import { waitingOnOwner } from '../lib/sus.ts';
import { WardenLivenessMonitor } from '../lib/liveness-monitor.ts';
import { LongProcessService } from '../lib/long-process.ts';
import {
  type WardenContext,
  type WardenBindings,
  stopwatch,
  WARDEN_FULL_LOOK_SECONDS,
  WARDEN_IDLE_LOOK_SECONDS,
  WARDEN_LIVENESS_JUDGING_SECONDS,
  WARDEN_LIVENESS_TICK_SECONDS,
  WARDEN_REST_FULL_LOOK_SECONDS,
} from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  host,
  kernel,
  conversation,
  nowMs,
  terminals,
  fleetNow,
  ladderHeld,
  boundedHold,
  currentConfig,
  launchKey,
  late,
}: Pick<
  WardenContext,
  | 'host'
  | 'kernel'
  | 'conversation'
  | 'nowMs'
  | 'terminals'
  | 'fleetNow'
  | 'ladderHeld'
  | 'boundedHold'
  | 'currentConfig'
  | 'launchKey'
> & { readonly late: Pick<WardenBindings, 'stuckAsker' | 'loop' | 'service' | 'outage' | 'chatLeads' | 'hangsTold'> }) {
  // ── the liveness monitor: what the Warden SEES of each working ferret between sweeps (today's) ────────────────────
  // Each tick takes Terminals' look at the ferret's own pane (masked screen, process tree) and Conversation's digest of
  // its transcript tail; the monitor folds them into the ledger the sus classifiers read and says which ferrets it is
  // watching. It runs only while Terminals is on: off, no ferret is looked at, Ferrets' own account stands in (a
  // running ferret counts as watched) and `dead_monitor`, `sus_*` and `agent_frozen` do not run.
  /** One look at a ferret: its own pane, the transcript's growth, and what the MODEL wrote (by author). Total. */
  // A look every 15 s takes the SCREEN alone (about 2 ms a ferret, the work counters and the footer are on it). The full look — the process
  // tree and the two reads of the transcript, about 60 ms a ferret — comes every 30 s, and every 60 s for a ferret at rest (its turn
  // is over and no program ran at its last full look): where the cost of 100 ferrets is. Facts a screen-only look does not carry are
  // absent, which the monitor reads as "not seen this look", never as "nothing there". The 10 s dialog look sees every question.
  const lastFull = new Map<string, { readonly atMs: number; readonly running: boolean }>();
  // The transcript is read again only when it MOVED: Conversation's stamp of the proved file (its token, size and time of change: one stat,
  // no read) is what the last complete read was made at. A stamp that is the same = the file was not written to or replaced, so the
  // last fingerprint and the model's time still stand (a ferret at rest writes nothing, and its two reads fall away). No stamp (it cannot
  // be statted, no transcript proved, the port is absent) or a read that was not whole = read as today, never "the same as last time".
  const transcriptSeen = new Map<
    string,
    { readonly stamp: string; readonly hash: string; readonly model: { readonly at?: string } | undefined }
  >();
  const transcriptFacts = async (
    ferret: FerretId,
  ): Promise<{ readonly hash: string | undefined; readonly model: { readonly at?: string } | undefined }> => {
    const stamp = await conversation.transcriptStamp?.(ferret).catch(() => undefined);
    const seen = stamp === undefined ? undefined : transcriptSeen.get(ferret);
    if (seen !== undefined && seen.stamp === stamp) return { hash: seen.hash, model: seen.model };
    const [hash, model] = await Promise.all([
      transcriptDigest(conversation, ferret),
      modelEvidence(conversation, ferret),
    ]);
    if (stamp !== undefined && hash !== undefined && model !== undefined)
      transcriptSeen.set(ferret, { stamp, hash, model });
    else transcriptSeen.delete(ferret);
    return { hash, model };
  };
  /** The whole look: the screen, the process tree, the transcript and what the model wrote. The ladder's fresh look before it acts is always this one. */
  const fullSample = async (target: { readonly id: string }): Promise<LivenessSample> => {
    const pane = terminals();
    if (pane === undefined) return {};
    const ferret = target.id as FerretId;
    const [sample, { hash: transcriptHash, model }] = await Promise.all([
      pane.liveness(ferret).catch((): LivenessSample => ({})),
      transcriptFacts(ferret),
    ]);
    return {
      ...sample,
      ...(transcriptHash === undefined ? {} : { transcriptHash }),
      ...(model === undefined ? {} : { model }),
    };
  };
  // A long command two looks agree is a loop or dead is told to its lead, once (`long-process.ts`). A ferret the owner drives, or one with
  // no live lead, is not typed into: the old quiet flag stays the only voice there. Nothing here ends a program.
  const longProcess = new LongProcessService({
    tell: async ({ sessionId, driven, sentence, sendId }) => {
      // Every outcome is one journal line, so a walk that sees no word can see why.
      const said = (outcome: 'sent' | 'driven ferret' | 'no live lead' | 'not delivered' | 'told as a hang'): void =>
        kernel.log.info('warden: long-process word', { ferret: sessionId, outcome });
      if (driven) {
        said('driven ferret');
        return true;
      }
      // Its lead has this very command already, as the reason why the ferret hangs.
      if (await late.hangsTold.told(sessionId)) {
        said('told as a hang');
        return true;
      }
      const fleet = await fleetNow();
      const lead = leadOf(sessionId, new Map(fleet.map(session => [session.config.id, session])));
      if (lead === undefined) {
        said('no live lead');
        return true;
      }
      if (await late.chatLeads.take({ lead, message: `${sessionId}: ${sentence}`, id: sendId, leadOnly: true })) {
        said('sent');
        return true;
      }
      const sent = await conversation.send(
        lead as FerretId,
        { kind: 'warden', delivery: 'live-lead' },
        { message: `${sessionId}: ${sentence}`, sendId, label: 'action' },
      );
      const delivered = sent.ok && sent.value.fate === 'delivered';
      said(delivered ? 'sent' : 'not delivered');
      return delivered;
    },
    note: (what, detail) => kernel.log.info(what, detail),
    noteState: (what, detail) => kernel.log.info(what, detail),
    warn: (what, detail) => kernel.log.warn(what, detail),
  });
  const takeSample = async (
    target: { readonly id: string; readonly turnState?: string },
    options?: { readonly whole?: boolean },
  ): Promise<LivenessSample> => {
    const pane = terminals();
    if (pane === undefined) return {};
    const ferret = target.id as FerretId;
    const now = nowMs();
    const last = lastFull.get(target.id);
    const atRest = waitingOnOwner(target.turnState as never, false) && last?.running !== true;
    const everyMs = (atRest ? WARDEN_REST_FULL_LOOK_SECONDS : WARDEN_FULL_LOOK_SECONDS) * 1000;
    if (
      options?.whole !== true &&
      last !== undefined &&
      !wholeLookDue(last.atMs, now, everyMs, WARDEN_LIVENESS_TICK_SECONDS * 1000)
    )
      return await pane.liveness(ferret, { screenOnly: true }).catch((): LivenessSample => ({}));
    const sample = await fullSample(target);
    // A whole look whose process list could not be read does not count as one: the next look tries again.
    if (sample.subprocessAlive !== undefined)
      lastFull.set(target.id, { atMs: now, running: sample.subprocessAlive === true });
    return sample;
  };
  const liveness = new WardenLivenessMonitor(
    {
      longProcess: async (target, sample, now, declared) => await longProcess.look(target, sample, now, declared),
      targets: async () => {
        const targets = await Promise.all(
          livenessTargets(await fleetNow()).map(async target => ({ ...target, launch: await launchKey(target.id) })),
        );
        const present = new Set(targets.map(target => target.id));
        for (const id of lastFull.keys()) if (!present.has(id)) lastFull.delete(id);
        for (const id of transcriptSeen.keys()) if (!present.has(id)) transcriptSeen.delete(id);
        return targets;
      },
      sample: takeSample,
      // A nudge Mailbox only queued has landed when its send says `delivered`; anything else is not a receipt.
      receipt: async (ferret, sendId) =>
        (await conversation.sendRecord(ferret as FerretId, sendId).catch(() => undefined))?.fate === 'delivered',
      monotonicMs: () => (host.monotonicMs ?? stopwatch.monotonicMs)(),
      // Time the owner holds a ferret (any surface) is never counted as its silence after an interrupt.
      ownerHold: async ferret => await boundedHold(ladderHeld(ferret)),
      // The model step (Surfaces S2): one question about a quiet ferret whose signals are mixed, before it is nudged.
      // The call is made outside the sweep's exclusive section; only counting it in is done inside.
      judge: async (target, look) => {
        const asked = await late.stuckAsker.ask({
          sessionId: target.id,
          assessment: look.assessment,
          ledger: look.ledger,
          nowMs: look.nowMs,
          ...(look.sample.pane === undefined ? {} : { pane: look.sample.pane }),
        });
        if (asked.judgement !== undefined) {
          const { judgement } = asked;
          await late.loop.exclusive(async () => await late.stuckAsker.note(judgement));
        }
        return asked.verdict;
      },
      // No ferret's silence, and no countdown after an Escape, starts before the last outage ended.
      silenceFloor: async () => await late.outage.silenceFloor(),
      nowMs,
    },
    WARDEN_LIVENESS_TICK_SECONDS,
    WARDEN_LIVENESS_JUDGING_SECONDS,
    WARDEN_IDLE_LOOK_SECONDS,
  );
  // Armed while Terminals is on and the sweep is armed; a monitor that is not armed is never read.
  let livenessArmed = false;
  const monitorOn = (): boolean => livenessArmed && terminals() !== undefined;
  const syncLiveness = (): boolean => {
    const on = terminals() !== undefined;
    if (on && !livenessArmed) liveness.arm();
    if (!on && livenessArmed) liveness.disarm();
    livenessArmed = on;
    return on;
  };

  return {
    bindings: {
      takeSample: fullSample,
      liveness,
      monitorOn,
      modelWroteAt: async (ferret: string) => (await transcriptFacts(ferret as FerretId)).model?.at,
    },
    lifecycleOrder: 1,
    arm: (stopped: () => boolean) => {
      // The liveness monitor's own tick (today's): one at a time — a slow tick is skipped over, never stacked. A quiet
      // ferret is nudged only while the Warden is on and the owner lets it nudge alone, inside the sweep chain; a ferret
      // that froze brings the next sweep forward. Terminals off: the tick looks at nothing.
      syncLiveness();
      let looking = false;
      const look = async (): Promise<void> => {
        if (looking || stopped()) return;
        looking = true;
        try {
          if (!syncLiveness()) return;
          // While the internet is down the tick looks at nothing and settles nothing; what is pending runs on the first tick after.
          if (await late.outage.offlineNow()) {
            liveness.rest();
            return;
          }
          const config = await currentConfig();
          // Not allowed to nudge: a frozen verdict does not wait for a nudge that will never come (`reflexAssess`).
          const nudgeAllowed = config.enabled && config.mayActAlone.nudge;
          const events = await liveness.tick({ nudgeAllowed, interrupted: await late.service.interrupted() });
          // Asked again INSIDE the serialized section, right before anything is typed, pressed or stopped.
          const result = await late.loop.exclusive(async () =>
            (await late.outage.offlineNow()) ? { nudges: [], frozen: false } : await late.service.reflex(events),
          );
          // What Mailbox said of each nudge: step 3 may follow only one that was delivered to this launch.
          for (const nudge of result.nudges) liveness.nudgeSent(nudge.sessionId, nudge.sendId, nudge.delivered);
          if (result.frozen) late.loop.trigger();
        } catch (error) {
          kernel.log.warn('warden: a liveness tick failed', { error: String(error) });
        } finally {
          looking = false;
        }
      };
      const stopLooking = kernel.clock.every(milliseconds(WARDEN_LIVENESS_TICK_SECONDS * 1000), () => void look());

      return {
        stopTick: stopLooking,
        stop: () => {
          if (livenessArmed) liveness.disarm();
          livenessArmed = false;
        },
      };
    },
  };
}

export default {
  id: 'liveness',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
