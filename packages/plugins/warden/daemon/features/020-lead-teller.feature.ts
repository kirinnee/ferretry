import { RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { EPISODE_TOLD } from '@ferretry/plugin-conversation/contract';
import { StateLeadTold } from '../adapters/index.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { WardenLeadTeller } from '../lib/lead-teller.ts';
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
}: Pick<WardenContext, 'host' | 'kernel' | 'conversation' | 'asks' | 'nowMs' | 'agenda' | 'fleetNow'>) {
  // ── telling the lead: a ferret that died, a move that was refused, a ferret that cannot move (`lead-teller.ts`) ─────────
  // One passive inbox receipt per ferret and cause, drained independently of remedies to the live autonomous lead; where nobody leads the
  // ferret (top-level, an interactive lead, a lead gone) the owner gets a QUIET notice on their agenda, never a phone buzz.
  const leadMemory = new StateLeadTold(kernel.state);
  const leadTeller = new WardenLeadTeller({
    fleet: fleetNow,
    nudge: async (lead, message, sendId) => {
      // Accounts' owner hold includes handed-over surfaces and pending owner input. Unknown is held, never typed blind.
      if (host.accounts?.()?.ownerHold?.(lead) !== false)
        throw new Error('lead surface held or hold check unavailable');
      const sent = await conversation.send(
        lead as FerretId,
        { kind: 'warden', delivery: 'live-lead' },
        { message, ...(sendId === undefined ? {} : { sendId }), label: 'action' },
      );
      if (!sent.ok || sent.value.fate !== 'delivered')
        throw new Error('lead notice has no confirmed passive inbox receipt');
    },
    // An episode (a CI wait): one passive receipt the Mailbox commits at most once, to any ferret, ever. Held surfaces are `later`.
    episodeNudge: async (lead, message, sendId, episode) => {
      if (host.accounts?.()?.ownerHold?.(lead) !== false) return 'later';
      const sent = await conversation
        .send(
          lead as FerretId,
          { kind: 'warden', delivery: 'live-lead', episode },
          { message, sendId, label: 'action' },
        )
        .catch(() => undefined);
      if (sent === undefined) return 'later';
      if (sent.ok) return 'sent';
      return sent.error.code === EPISODE_TOLD ? 'told' : 'later';
    },
    passiveRead: async (lead, sendId) => (await conversation.passiveRead?.(lead as FerretId, sendId)) ?? 'absent',
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    noteOwner: async notice =>
      (
        await agenda.noticeOutcome(notice.sessionId, {
          sourceRef: notice.sourceRef,
          subject: notice.subject,
          why: await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(notice.why)),
          context: 'A ferret died, or could not be moved, and no live autonomous lead could receive this notice.',
          howToResolve: 'Nothing to answer. The commands above are yours to run if you want to act on it.',
        })
      ).write,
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
