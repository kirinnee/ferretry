import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordCommittedDeclines } from '../lib/lead-answer-feed.ts';
import { StateLeadAnswerCursor } from '../adapters/state-store.ts';
import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { WardenFlagged } from '../../contract/index.ts';
import { WardenSweepLoop } from '../lib/runtime.ts';
import type { WardenRunView } from '../lib/protocol.ts';
import type { WardenContext, WardenBindings } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  asks,
  nowMs,
  pulse,
  late,
}: Pick<WardenContext, 'kernel' | 'asks' | 'nowMs' | 'pulse'> & {
  readonly late: Pick<WardenBindings, 'autoMove' | 'leadTeller' | 'service' | 'facts' | 'runService' | 'syncMachineReading'>;
}) {
  // A flag is announced when it first appears (not on every sweep that still sees it).
  let flagged = new Set<string>();
  const announce = (view: WardenRunView): void => {
    const now = new Set<string>();
    for (const anomaly of view.anomalies) {
      const key = `${anomaly.sessionId}|${anomaly.kind}`;
      now.add(key);
      if (!flagged.has(key))
        kernel.events.publish(WardenFlagged, { ferret: anomaly.sessionId as FerretId, kind: anomaly.kind });
    }
    flagged = now;
  };

  const leadAnswers = new StateLeadAnswerCursor(kernel.state);
  let drainingLeadReports = false;
  const drainLeadReports = async (): Promise<void> => {
    if (drainingLeadReports) return;
    drainingLeadReports = true;
    try {
      await recordCommittedDeclines(asks, leadAnswers, proposal => late.autoMove.declined(proposal));
      await late.leadTeller.reconcile();
    } catch {
      // Outbox and answer cursor are durable; the next sweep retries without holding up any remedy.
    } finally {
      drainingLeadReports = false;
    }
  };

  // The loop drives the service through its own wrapper so a timer tick and a manual run share one chain.
  const loop = new WardenSweepLoop(
    {
      run: async options => {
        pulse.begin();
        try {
          await late.syncMachineReading();
          const view = await late.runService.run(options);
          void drainLeadReports();
          announce(view);
          pulse.end(true);
          return view;
        } catch (error) {
          pulse.end(false);
          throw error;
        }
      },
      intervalMs: async () => {
        const intervalMs = await late.service.intervalMs();
        pulse.armedWith(intervalMs);
        return intervalMs;
      },
    },
    {
      every: (intervalMs, tick) => kernel.clock.every(milliseconds(intervalMs), tick),
      after: (delayMs, action) => kernel.clock.after(milliseconds(delayMs), action),
      nowMs,
    },
  );

  return {
    bindings: { loop },
    lifecycleOrder: 6,
    arm: (stopped: () => boolean) => {
      let disarm: (() => void) | undefined;
      // The silence watch counts from here, so a slow boot or an arm that rejects below is counted too.
      pulse.armed();
      void loop.arm().then(
        off => {
          if (stopped()) off();
          else disarm = off;
        },
        error => kernel.log.error('warden: the sweep timer did not start', { error: String(error) }),
      );

      // THROWAWAY (quick look B): the small look every 15 s while QL_SMALL_LOOK=1, one at a time, no model, nothing acted on.
      let offLook: (() => void) | undefined;
      if (process.env.QL_SMALL_LOOK === "1") {
        let looking = false;
        const out = join(process.env.QL_OUT ?? "/tmp", "looks.jsonl");
        offLook = kernel.clock.every(milliseconds(15_000), () => {
          if (looking || stopped()) return;
          looking = true;
          void late.service
            .smallLook(() => late.facts.facts())
            .then(r => appendFileSync(out, JSON.stringify(r) + "\n"))
            .catch(e => appendFileSync(out, JSON.stringify({ error: String(e) }) + "\n"))
            .finally(() => {
              looking = false;
            });
        });
      }
      return {
        stop: () => {
          disarm?.();
          offLook?.();
        },
      };
    },
  };
}

export default {
  id: 'sweep-loop',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
