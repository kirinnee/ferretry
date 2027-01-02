import { NOTICE_LINE_LENGTH } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { STOP_ACK_COMMAND, WardenStopAcked, WardenStopNeedsOwner } from '../../contract/index.ts';
import { StateStops, stopRoutes } from '../adapters/index.ts';
import { limitedFerrets, withRateLimited } from '../fleet.ts';
import { contributeRoutes } from '../lib/feature-routes.ts';
import { keptNothing } from '../lib/kept-nothing.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { clipAtWord } from '../lib/protocol.ts';
import { StopLadderService, StopQuestionKept } from '../lib/stop-ladder-service.ts';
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
  ferrets,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  'host' | 'kernel' | 'conversation' | 'agenda' | 'machineNotices' | 'fleetNow' | 'ferrets' | 'currentConfig' | 'late'
>) {
  const ladder = new StopLadderService({
    // The same fleet the sweep reads: a ferret parked on a usage limit reads `rate_limited` (Ferrets' own summary has no such state),
    // so a limited parent is passed over, and a limited ferret is SEEN stopped and its limit ending is its going on again.
    fleet: async () =>
      withRateLimited(await fleetNow(), await limitedFerrets(ferrets, await late.waitingForReset(), true)),
    ask: async (parent, message, sendId) => {
      // The same holds as the lead teller: a surface a person holds is theirs, and an unreadable hold is a hold.
      if (host.accounts?.()?.ownerHold?.(parent) !== false)
        throw new Error('the parent surface is held, or the hold cannot be read');
      if (late.outage?.offlineKnown() === true) throw new Error('offline: nothing was sent');
      // An ordinary Warden message, which starts a turn: not the passive live-lead route. The ladder asks only a ready parent.
      const sent = await conversation.send(
        parent as FerretId,
        { kind: 'warden' },
        { message, sendId, label: 'action' },
      );
      if (sent.ok && sent.value.fate === 'delivered') return;
      // Kept by the mailbox, not delivered yet (the first answer of an ordinary send to a busy ferret): a distinct failure.
      if (sent.ok && (sent.value.fate === 'accepted' || sent.value.fate === 'queued'))
        throw new StopQuestionKept('the question is kept in its queue, not delivered yet');
      // Mailbox refuses a question that was typed and not proven too: the parent may be reading it.
      if (!sent.ok && !keptNothing(sent.error.code))
        throw new StopQuestionKept('the question may be with it, and nothing proves it yet');
      throw new Error('the question has no confirmed delivery');
    },
    // The chain line of a stop with no room (`tellLeads`), never a revive: the passive live-lead route of the lead teller for an automatic
    // hearer (no turn of its own); a ferret a person drives is refused on that road, so it gets the ordinary Warden message instead.
    tell: async (lead, message, sendId, person) => {
      if (host.accounts?.()?.ownerHold?.(lead) !== false)
        throw new Error('the lead surface is held, or the hold cannot be read');
      if (late.outage?.offlineKnown() === true) throw new Error('offline: nothing was sent');
      const sent = await conversation.send(
        lead as FerretId,
        person ? { kind: 'warden' } : { kind: 'warden', delivery: 'live-lead' },
        { message, sendId, label: 'action' },
      );
      if (!sent.ok || sent.value.fate !== 'delivered')
        throw new Error('the chain line has no confirmed passive inbox receipt');
    },
    offline: () => late.outage?.offlineKnown() === true,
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
          subject: stops.length === 1 ? 'A stop needs you' : `${String(stops.length)} stops need you`,
          why: clipAtWord(stops[0]?.line ?? 'a stop needs you', NOTICE_LINE_LENGTH),
          context: lines.join('\n'),
          howToResolve: `Open the ferret and tell it what happens now. If it has ended, start it again: fy resume <name>. To leave it as it is: press Done. Or say it here: ${STOP_ACK_COMMAND} <number> "<what happens now>".`,
          needsOwner: true,
        },
        stops.map(stop => stop.key),
      );
    },
    cardOpen: async key => await agenda.raiseKeyOpen(key),
    // The item is raised under its own ref (not an episode key): ask the agenda for exactly that key. Only listed points look at it.
    ownerItem: async () => ({ raised: true, open: await agenda.raiseKeyOpen(STOPS_ITEM_REF) }),
    plainItem: async (key, stop) => {
      await agenda.raiseOnce(key, {
        subject: 'A stop needs you',
        why: clipAtWord(stop.line, NOTICE_LINE_LENGTH),
        context: stop.line,
        howToResolve: `Open the ferret and tell it what happens now. If it has ended, start it again: fy resume <name>. To leave it as it is: press Done. Or say it here: ${STOP_ACK_COMMAND} ${String(stop.number)} "<what happens now>".`,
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
    memory: new StateStops(kernel.state, message =>
      kernel.log.info('fleet.warden_stop_chains_unavailable', { message }),
    ),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs: () => kernel.clock.nowMs(),
  });
  contributeRoutes(host.routes, stopRoutes(ladder));
  return {
    bindings: { stopLadder: ladder },
    port: { stops: ladder },
    lifecycleOrder: 3,
    arm: (stopped: () => boolean) => {
      const stopLadderTick = (): void => {
        if (!stopped()) void ladder.tick();
      };
      const looking = kernel.clock.every(milliseconds(STOP_LADDER_TICK_SECONDS * 1000), stopLadderTick);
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
