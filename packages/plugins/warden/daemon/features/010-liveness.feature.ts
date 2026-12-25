import { appendFileSync, readFileSync } from 'node:fs';
import { join as qlJoin } from 'node:path';
const qlG = (): any => ((globalThis as any).__ql ??= { live: 0, digest: 0, model: 0, tree: 0, capture: 0, calls: 0 });
const qlTime = async <T,>(k: string, p: Promise<T>): Promise<T> => {
  const t = performance.now();
  try { return await p; } finally { qlG()[k] += performance.now() - t; }
};
const qlKids = (): number => { const f = readFileSync('/proc/self/stat', 'utf8'); const r = f.slice(f.lastIndexOf(')') + 2).split(' '); return (Number(r[13]) + Number(r[14])) * 10; };
const qlSnap = () => ({ t: performance.now(), c: process.cpuUsage(), k: qlKids(), g: { ...qlG() } });
const qlRecord = (kind: string, b: ReturnType<typeof qlSnap>): void => {
  const c = process.cpuUsage(b.c); const g = qlG();
  appendFileSync(qlJoin(process.env.QL_OUT ?? '/tmp', 'ticks.jsonl'), JSON.stringify({ kind, at: Date.now(), wallMs: +(performance.now() - b.t).toFixed(1), selfCpuMs: +((c.user + c.system) / 1000).toFixed(1), kidsCpuMs: qlKids() - b.k, live: +(g.live - b.g.live).toFixed(1), digest: +(g.digest - b.g.digest).toFixed(1), model: +(g.model - b.g.model).toFixed(1), tree: +(g.tree - b.g.tree).toFixed(1), capture: +(g.capture - b.g.capture).toFixed(1), calls: g.calls - b.g.calls }) + '\n');
};
import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { livenessTargets, modelEvidence, transcriptDigest } from '../fleet.ts';
import type { LivenessSample } from '../lib/liveness.ts';
import { WardenLivenessMonitor } from '../lib/liveness-monitor.ts';
import { type WardenContext, type WardenBindings, stopwatch, WARDEN_LIVENESS_TICK_SECONDS } from './shared.ts';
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
> & { readonly late: Pick<WardenBindings, 'stuckAsker' | 'loop' | 'service' | 'outage'> }) {
  // ── the liveness monitor: what the Warden SEES of each working ferret between sweeps (today's) ────────────────────
  // Each tick takes Terminals' look at the ferret's own pane (masked screen, process tree) and Conversation's digest of
  // its transcript tail; the monitor folds them into the ledger the sus classifiers read and says which ferrets it is
  // watching. It runs only while Terminals is on: off, no ferret is looked at, Ferrets' own account stands in (a
  // running ferret counts as watched) and `dead_monitor`, `sus_*` and `agent_frozen` do not run.
  /** One look at a ferret: its own pane, the transcript's growth, and what the MODEL wrote (by author). Total. */
  const takeSample = async (target: { readonly id: string }): Promise<LivenessSample> => {
    const pane = terminals();
    if (pane === undefined) return {};
    const [sample, transcriptHash, model] = await Promise.all([
      qlTime('live', pane.liveness(target.id as FerretId).catch((): LivenessSample => ({}))),
      qlTime('digest', transcriptDigest(conversation, target.id as FerretId)),
      qlTime('model', modelEvidence(conversation, target.id as FerretId)),
    ]);
    return {
      ...sample,
      ...(transcriptHash === undefined ? {} : { transcriptHash }),
      ...(model === undefined ? {} : { model }),
    };
  };
  const liveness = new WardenLivenessMonitor(
    {
      targets: async () =>
        await Promise.all(
          livenessTargets(await fleetNow()).map(async target => ({ ...target, launch: await launchKey(target.id) })),
        ),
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
    bindings: { takeSample, liveness, monitorOn },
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
          const qlB = qlSnap();
          const events = await liveness.tick({ nudgeAllowed, interrupted: await late.service.interrupted() });
          qlRecord('liveness', qlB);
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
