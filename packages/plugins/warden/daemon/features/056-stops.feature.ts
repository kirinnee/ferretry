import { NOTICE_LINE_LENGTH } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, jsonResponse } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  STOP_ACK_COMMAND,
  WardenAckBodySchema,
  WardenStopAcked,
  WardenStopNeedsOwner,
} from '../../contract/index.ts';
import { StateStops } from '../adapters/index.ts';
import { parseBody } from '../lib/body.ts';
import { contributeRoutes } from '../lib/feature-routes.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { clipAtWord } from '../lib/protocol.ts';
import { StopLadderService } from '../lib/stop-ladder-service.ts';
import { type WardenContext, scalars } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the ladder looks at the open points: a step is ten minutes, so this is finer than anything a person can tell. */
const STOP_LADDER_TICK_SECONDS = 10;

/** The ref of the owner's ONE joint item for stops nobody took over. */
const STOPS_ITEM_REF = 'warden-stops';

/**
 * EVERY STOP NEEDS SOMEBODY WHO TAKES IT OVER (`lib/stop-ladder-service.ts`, contract `contract/stops.ts`): the open points, the
 * questions to the parents, `fy warden ack`, and the owner's one item. The ladder looks every {@link STOP_LADDER_TICK_SECONDS} seconds
 * and never inside the sweep: it has its own lock and never throws at it.
 */
function register({
  host,
  kernel,
  conversation,
  agenda,
  machineNotices,
  fleetNow,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  'host' | 'kernel' | 'conversation' | 'agenda' | 'machineNotices' | 'fleetNow' | 'currentConfig' | 'late'
>) {
  const ladder = new StopLadderService({
    fleet: fleetNow,
    ask: async (parent, message, sendId) => {
      // The same holds as the lead teller: a surface a person holds is theirs, and an unreadable hold is a hold.
      if (host.accounts?.()?.ownerHold?.(parent) !== false) throw new Error('the parent surface is held, or the hold cannot be read');
      if (late.outage?.offlineKnown() === true) throw new Error('offline: nothing was sent');
      // An ordinary Warden message, which starts a turn: not the passive live-lead route. The ladder asks only a ready parent.
      const sent = await conversation.send(parent as FerretId, { kind: 'warden' }, { message, sendId, label: 'action' });
      if (!sent.ok || sent.value.fate !== 'delivered') throw new Error('the question has no confirmed delivery');
    },
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    wardenOn: async () => (await currentConfig()).enabled,
    ownerList: async stops => {
      if (stops.length === 0) {
        await machineNotices.resolve(STOPS_ITEM_REF);
        return;
      }
      const lines = stops.map(stop => `${String(stop.number)}. ${stop.line}`);
      await machineNotices.raiseOrUpdate(
        STOPS_ITEM_REF,
        {
          subject: stops.length === 1 ? 'A stop nobody took over' : `${String(stops.length)} stops nobody took over`,
          why: clipAtWord(`${String(stops.length)} waiting for you`, NOTICE_LINE_LENGTH),
          context: lines.join('\n'),
          howToResolve: `Say what happens now, by its number: ${STOP_ACK_COMMAND} <number> "<what happens now>".`,
          needsOwner: true,
        },
        stops.map(stop => stop.key),
      );
    },
    cardOpen: async key => await agenda.raiseKeyOpen(key),
    plainItem: async (key, stop) => {
      await agenda.raiseOnce(key, {
        subject: 'A stop needs you',
        why: clipAtWord(stop.line, NOTICE_LINE_LENGTH),
        context: stop.line,
        howToResolve: `Say what happens now: ${STOP_ACK_COMMAND} ${String(stop.number)} "<what happens now>".`,
        needsOwner: true,
      });
    },
    emit: {
      acked: async payload => {
        kernel.events.publish(WardenStopAcked, {
          key: payload.key,
          by: payload.by as FerretId | 'owner',
          words: payload.words,
          at: payload.at as never,
          outcome: payload.outcome,
        });
      },
      needsOwner: async payload => {
        kernel.events.publish(WardenStopNeedsOwner, { ...payload, at: payload.at as never });
      },
    },
    memory: new StateStops(kernel.state),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs: () => kernel.clock.nowMs(),
  });
  contributeRoutes(host.routes, {
    // A ferret answers what was asked of it (its login says who it is, never its words); the owner answers any.
    'POST /v1/warden/stops/ack': async call => {
      const body = await parseBody(call.request, WardenAckBodySchema, { maxBytes: 4096 });
      const ferret = ferretOf(call);
      const { numbers, outcome, words, amountUsd } = body;
      return jsonResponse(
        await ladder.ack(
          { numbers, outcome, words, ...(amountUsd === undefined ? {} : { amountUsd }) },
          ferret === undefined ? { kind: 'owner' } : { kind: 'ferret', id: ferret },
        ),
      );
    },
    'GET /v1/warden/stops': async call => {
      if (ferretOf(call) !== undefined) throw new ApiError(403, 'Only the owner reads the open points.', 'owner_only');
      return jsonResponse({ stops: await ladder.list() });
    },
  });
  return {
    bindings: { stopLadder: ladder },
    port: { stops: ladder },
    lifecycleOrder: 3,
    arm: (stopped: () => boolean) => {
      const looking = kernel.clock.every(milliseconds(STOP_LADDER_TICK_SECONDS * 1000), () => {
        if (!stopped()) void ladder.tick();
      });
      return { stopTick: looking };
    },
  };
}

export default {
  id: 'stops',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
