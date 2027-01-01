import { NOTICE_LINE_LENGTH, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { StateLeadTold, StateMachineMembers, StateWardenStateStore } from '../adapters/index.ts';
import { stillFailingOnBase } from '../ci-waits.ts';
import { wardenEscalationSourceRef } from '../lib/escalation.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { clipAtWord } from '../lib/protocol.ts';
import { HANG_KINDS, refTellsOfHang } from '../lib/hang-case.ts';
import { HangsTold } from '../lib/hangs-told.ts';
import { loginSignedIn } from '../lib/login-signed-in.ts';
import { WardenLeadTeller, isFerretLeadStill } from '../lib/lead-teller.ts';
import { startsOnItsOwn } from '../lib/start-check.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import { OfflineRefusedError } from '../lib/offline-guard.ts';
import { isoFromMs } from '../lib/time.ts';
import { type WardenContext, runsNow, scalars } from './shared.ts';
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
  // ferret (top-level, a lead gone) the owner gets a QUIET notice on their agenda (one that hangs buzzes, once).
  const baseStill = stillFailingOnBase(() => host.pulls?.());
  const leadMemory = new StateLeadTold(kernel.state);
  const state = new StateWardenStateStore(kernel.state);
  /** Whether the sweep already told the owner of this hang (`is frozen`, `is stuck in a command`), with its buzz. */
  const toldOfHang = async (ferret: string): Promise<boolean> => {
    const notified = parseWardenRuntimeState(await state.read()).notified ?? {};
    return [...HANG_KINDS].some(kind => Object.hasOwn(notified, `${ferret}|${wardenEscalationSourceRef(kind)}`));
  };
  const hangsTold = new HangsTold({
    memory: new StateMachineMembers(kernel.state, 'hangs-told'),
    signs: async ferret => {
      const id = ferret as FerretId;
      const [runs, found, stored, launch, wroteAt, turn] = await Promise.all([
        runsNow(ferrets, ferret),
        ferrets.get(id),
        state.read(),
        ferrets.handle(id).catch(() => undefined),
        late.modelWroteAt(ferret).catch(() => undefined),
        conversation.currentTurn(id).catch(() => undefined),
      ]);
      const ledger = late.liveness.ledger(ferret);
      return {
        onLadder: parseWardenRuntimeState(stored).recoveryEpisodes?.[ferret] !== undefined,
        runs,
        atRest: found?.state === 'idle',
        launch,
        wroteAt,
        countedAt: ledger?.lastCounterAdvanceAt,
        tokensAt: ledger?.lastTokenAdvanceAt,
        commandAt: ledger?.lastSubprocessAt,
        command: ledger?.subprocessKey,
        turn,
      };
    },
    itemOpen: async ferret =>
      (await agenda.board(ferret))?.items.some(item => item.sourceRef !== null && refTellsOfHang(item.sourceRef)) ===
      true,
    nowIso: () => isoFromMs(nowMs()),
  });
  const leadTeller = new WardenLeadTeller({
    hangs: {
      told: async ferret => await hangsTold.told(ferret),
      mark: async ferret => await hangsTold.mark(ferret),
      drop: async ferret => await hangsTold.drop(ferret),
      latest: async (notice, message) => await late.chatLeads.latest(notice, message),
    },
    offlineNow: async () => (await late.outage?.offlineNow()) ?? false,
    fleet: fleetNow,
    nudge: async (lead, message, sendId, leadOnly, hang) => {
      // A lead the owner chats with (Mailbox refuses it the passive notice), and any lead of a ferret that hangs: one ordinary message.
      if (await late.chatLeads.take({ lead, message, id: sendId, leadOnly, hang })) return;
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
      return found !== undefined && startsOnItsOwn(found) && found.stateAt === still.stateAt;
    },
    // Signed in again, from Logins' own facts (`login-signed-in.ts`); unknown is undefined and leaves a notice standing.
    loginSignedIn: async agent => loginSignedIn(await late.facts.facts(), agent),
    passiveRead: async (lead, sendId) => (await conversation.passiveRead?.(lead as FerretId, sendId)) ?? 'absent',
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    noteOwner: async notice => {
      const why = await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(notice.why));
      if ((await late.outage?.offlineNow().catch(() => false)) === true) return 'offline';
      // The reason's first line is the sentence the card shows (cut at a word); the whole of it, and the rest, are the details.
      const [first = '', ...rest] = why.split('\n');
      const line = clipAtWord(first, NOTICE_LINE_LENGTH);
      const write = async (buzzes: boolean) =>
        (
          await agenda.noticeOutcome(notice.sessionId, {
            sourceRef: notice.sourceRef,
            subject: notice.subject,
            why: line,
            context: [
              ...(line === first ? [] : [first]),
              ...rest,
              'Warden could not deliver this notice to a live autonomous lead.',
            ].join('\n'),
            howToResolve: 'Nothing to answer. Read the notice before deciding whether to act on it.',
            ...(buzzes ? { ping: true as const } : {}),
          })
        ).write;
      if (notice.ping !== true || (await toldOfHang(notice.sessionId))) return await write(false);
      return await hangsTold.item(notice.sessionId, write, made => made === 'created');
    },
    // A move that did not happen joins the ONE list notice (set by the moves feature), never a card of its own.
    // The list answers whether the ferret is on it now (`false`: stopped, gone or not written); an answer that is not `false` counts as on it.
    noteMove: async (sessionId, sentence) => {
      return await late.moveList.note(
        sessionId,
        await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(sentence)),
        false,
        {
          kind: 'failed',
        },
      );
    },
    rosterComplete: async () => (await ferrets.rosterComplete?.()) === true,
    ownerItemExists: async key =>
      (await asks.find({ key: RaiseKeySchema.parse(key), state: ['open'], limit: 1 })).rows.length > 0,
    memory: leadMemory,
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  });

  return { bindings: { leadMemory, leadTeller, hangsTold } };
}

export default {
  id: 'lead-teller',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
