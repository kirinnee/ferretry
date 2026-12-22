import { RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { StateLeadTold } from '../adapters/index.ts';
import { stillFailingOnBase } from '../ci-waits.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { runtimeNamed } from '../lib/auto-move.ts';
import { WardenLeadTeller, isFerretLeadStill } from '../lib/lead-teller.ts';
import { OfflineRefusedError } from '../lib/offline-guard.ts';
import { type WardenContext, scalars } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  host,
  kernel,
  conversation,
  asks,
  nowMs,
  agenda,
  fleetNow,
  late,
  currentConfig,
  ferrets,
}: Pick<
  WardenContext,
  'host' | 'kernel' | 'conversation' | 'asks' | 'nowMs' | 'agenda' | 'fleetNow' | 'late' | 'currentConfig' | 'ferrets'
>) {
  // ── telling the lead: a ferret that died, a move that was refused, a ferret that cannot move (`lead-teller.ts`) ─────────
  // One passive inbox receipt per ferret and cause, drained independently of remedies to the live autonomous lead; where nobody leads the
  // ferret (top-level, an interactive lead, a lead gone) the owner gets a QUIET notice on their agenda, never a phone buzz.
  const baseStill = stillFailingOnBase(() => host.pulls?.());
  const leadMemory = new StateLeadTold(kernel.state);
  const leadTeller = new WardenLeadTeller({
    offlineNow: async () => (await late.outage?.offlineNow()) ?? false,
    fleet: fleetNow,
    nudge: async (lead, message, sendId) => {
      // Accounts' owner hold includes handed-over surfaces and pending owner input. Unknown is held, never typed blind.
      if (host.accounts?.()?.ownerHold?.(lead) !== false)
        throw new Error('lead surface held or hold check unavailable');
      // The teller read the link and "the Warden is on" just before this call; the only read left is the shared verdict, synchronously, with
      // nothing awaited between it and the send (an awaiting gate here would test the network AFTER the Warden-on check).
      if (late.outage?.offlineKnown() === true) throw new OfflineRefusedError();
      const sent = await conversation.send(
        lead as FerretId,
        { kind: 'warden', delivery: 'live-lead' },
        { message, ...(sendId === undefined ? {} : { sendId }), label: 'action' },
      );
      if (!sent.ok || sent.value.fate !== 'delivered')
        throw new Error('lead notice has no confirmed passive inbox receipt');
    },
    // A report of a Warden look (the stop check) goes only while the Warden is on, read now: a queued one waits while it is off.
    wardenOn: async () => (await currentConfig()).enabled,
    // A CI report about a base is read again here and dropped unless the base still fails (`ci-waits-service.ts`).
    // A slow-start report is read again too: the ferret must still be `starting` since the instant it was written about.
    stillTrue: async still => {
      if (!isFerretLeadStill(still)) return await baseStill(still);
      const found = await ferrets.get(still.ferret as FerretId).catch(() => undefined);
      return found?.state === 'starting' && found.stateAt === still.stateAt;
    },
    // Signed in again: the login the ferret was parked on has no ended sign-in in Logins' own facts. Unknown (no such runtime, facts unread) is undefined.
    loginSignedIn: async agent => {
      const facts = await late.facts.facts();
      const runtime = facts.runtimes.find(row => runtimeNamed(row, agent));
      const login = runtime === undefined ? undefined : facts.credentials.find(row => row.id === runtime.credential.id);
      return login === undefined ? undefined : login.ended === undefined;
    },
    passiveRead: async (lead, sendId) => (await conversation.passiveRead?.(lead as FerretId, sendId)) ?? 'absent',
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    noteOwner: async notice => {
      const why = await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(notice.why));
      if ((await late.outage?.offlineNow().catch(() => false)) === true) return 'offline';
      return (
        await agenda.noticeOutcome(notice.sessionId, {
          sourceRef: notice.sourceRef,
          subject: notice.subject,
          why,
          context: 'Warden could not deliver this notice to a live autonomous lead.',
          howToResolve: 'Nothing to answer. Read the notice before deciding whether to act on it.',
        })
      ).write;
    },
    ownerItemExists: async key =>
      (await asks.find({ key: RaiseKeySchema.parse(key), state: ['open'], limit: 1 })).rows.length > 0,
    memory: leadMemory,
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  });

  return { bindings: { leadMemory, leadTeller } };
}

export default {
  id: 'lead-teller',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
