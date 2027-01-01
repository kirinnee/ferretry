import { readCutProgram, readOpenWork } from '../cut-command.ts';
import { milliseconds } from '@ferretry/std';
import { type FerretId, recordedFamilyOfKey } from '@ferretry/core-ferrets/contract';
import { findAll, QUESTION_TYPES } from '../ask-reads.ts';
import { harnessOfFerret, reviveGoOn, reviveLoginBroken, reviveLoginStruck, reviveMoveLogin } from '../revive-move.ts';
import { spendHeldReason } from '../lib/revive-spend.ts';
import { reviveEventsOf, wardenFleetSession } from '../fleet.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { StateMachineMembers } from '../adapters/state-store.ts';
import { LeftDownList } from '../lib/left-down-list.ts';
import { WardenReviveService } from '../lib/revive-service.ts';
import { reviveNoticeWords } from '../lib/revive-notice.ts';
import { diedNeedsDecision, notRestartedWords, recordOwnStop } from '../lib/stop-acts.ts';
import { type WardenContext, type WardenBindings, scalars } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  host,
  kernel,
  ferrets,
  conversation,
  asks,
  agenda,
  machineNotices,
  bootRecovery,
  automaticResume,
  pulse,
  ownStops,
  late,
}: Pick<
  WardenContext,
  | 'host'
  | 'kernel'
  | 'ferrets'
  | 'conversation'
  | 'asks'
  | 'agenda'
  | 'machineNotices'
  | 'bootRecovery'
  | 'automaticResume'
  | 'pulse'
  | 'ownStops'
> & { readonly late: Pick<WardenBindings, 'facts' | 'leadTeller' | 'autoMove' | 'outage'> }) {
  // ── auto-revive: today's default-on revive, resuming through Ferrets under today's automatic refusals ─────────────
  // It revives only a ferret that DIED (status `failed`, its last terminal event an abnormal exit: `classifyEnd`). What
  // the session journal said is now Ferrets' own `FerretSummary.cause`, read back as that one event (`reviveEventsOf`).
  // The breaker, the per-day caps and the owner's `mayActAlone.resume` govern it as before.
  const leftList = new LeftDownList(ref => new StateMachineMembers(kernel.state, ref), machineNotices);
  const revive = new WardenReviveService({
    leftList,
    events: {
      read: async ferret => reviveEventsOf(await ferrets.get(ferret as FerretId)),
      emit: async (ferret, type, data) => kernel.log.info(type, { ferret, ...scalars(data) }),
    },
    // A resume that finished is a step of the sweep, and the wave gap is a wait announced before it begins (`lib/sweep-watch.ts`).
    resume: pulse.completing(automaticResume),
    // Ferrets owns the runner and refuses a resume it cannot start; there is no separate tmux server to wait for.
    tmuxReady: async () => true,
    // The machine's restart, told from a crash by the boot id each of the ferret's own cause lines carries (Ferrets' read).
    boot: {
      bootId: async () => await ferrets.bootId?.(),
      causes: async id => (await ferrets.causes?.(id as FerretId)) ?? { kind: 'unavailable' },
    },
    recovery: bootRecovery,
    current: async id => {
      const ferret = await ferrets.get(id as FerretId);
      return ferret === undefined
        ? (await ferrets.rosterComplete?.()) === true
          ? 'gone'
          : undefined
        : wardenFleetSession(ferret, 0, undefined, '');
    },
    recoveryFault: async () => {
      await machineNotices.raiseOrUpdate(
        'warden-boot-recovery-unreadable',
        {
          title: 'Warden cannot read its restart notes',
          subject: 'The file that records which ferrets to bring back after a restart cannot be read.',
          why: 'Some ferrets may stay stopped after a restart. Have a look at them.',
          context:
            'The Warden cannot bring back the ferrets from its notes until it can read them.\nFerrets that crash are still brought back.\nThe file is `boot-recovery.json` in Warden’s state folder.',
          howToResolve: 'Repair or remove the unreadable `boot-recovery.json` in Warden’s state folder.',
        },
        ['boot-recovery'],
      );
    },
    // Machine load, or the internet is known to be down (the shared verdict, read synchronously: asked before every ferret).
    startsHeld: () => kernel.loop?.machineHold?.().holdStarts === true || late.outage.offlineKnown(),
    startsHeldWhy: () => (late.outage.offlineKnown() ? 'the internet is down' : 'machine load holds starts'),
    // Only the CPU holds (memory, disk, the daemon and the internet are fine): one crashed ferret may start now and then.
    startsOffline: () => late.outage.offlineKnown(),
    startsCpuOnly: () => kernel.loop?.machineHold?.().cpuOnly === true && !late.outage.offlineKnown(),
    // Spend cap first: a login past its budget starts nothing new, said before anything is started.
    spendHeld: async login => spendHeldReason(await late.facts.facts(), login),
    cutCommand: async id => await readCutProgram(conversation, kernel, id),
    endedBetweenTurns: async id => await ferrets.endedBetweenTurns?.(id as FerretId),
    openWork: async id => await readOpenWork(conversation, kernel, id),
    ownerHold: async id => {
      if (host.accounts?.()?.ownerHold?.(id) !== false)
        return 'a person holds it, or the owner-hold check is unavailable';
      const open = await findAll(asks, { in: `ferret:${id}`, state: ['open'], type: [...QUESTION_TYPES] });
      // What a watch or a loop asks about its task only stands in its chat: a ferret that died is started again all the same.
      return open.every(ask => ask.chat !== undefined) ? undefined : 'it has an open question or proposal';
    },
    // The question where a ferret goes (the Warden's move card) stands: nothing starts it while it does.
    moveCardOpen: async id => {
      const open = await findAll(asks, { in: `ferret:${id}`, state: ['open'], type: ['choice', 'permission'] });
      for (const ask of open)
        if (String((await asks.show(ask.id))?.raiseKey ?? '').startsWith('warden-move.')) return true;
      return false;
    },
    // A ferret's third death in a row on one login: the mover PROPOSES another login (its lock, hold read and cap apply).
    moveLogin: reviveMoveLogin({
      harnessOf: harnessOfFerret(id => ferrets.get(id), recordedFamilyOfKey),
      mover: () => late.autoMove,
    }),
    // A ferret that died on a login the Warden struck off is moved on by itself, not started there again.
    goOn: reviveGoOn({ mover: () => late.autoMove }),
    loginStruck: reviveLoginStruck({ mover: () => late.autoMove }),
    loginBroken: reviveLoginBroken({ mover: () => late.autoMove }),
    // The machine's "Auto-resume after restart" switch, Runtimes' to answer (no per-ferret switch exists). Runtimes off, or
    // unable to say, is no: the revive then does nothing, as a hold that cannot be checked is a hold.
    autoResume: async () => await host.runtimes?.()?.autoResume(),
    sleep: async ms => {
      pulse.wait(ms);
      await new Promise<void>(resolve => {
        kernel.clock.after(milliseconds(ms), resolve);
      });
      pulse.step();
    },
    notifyOwner: async notice => {
      // The breaker's one notice lands on the ferret that tripped it, as a plain notification (today's); a ferret left
      // dead at the hourly cap gets the same kind of notice, one per ferret per hour.
      const name = (await ferrets.get(notice.sessionId as FerretId).catch(() => undefined))?.name;
      const words = reviveNoticeWords(notice, name);
      const mask = async (text: string): Promise<string> =>
        await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text));
      await agenda.notice(notice.sessionId, {
        sourceRef: notice.kind === 'cap' ? 'warden-revive-cap' : 'warden-revive-breaker',
        subject: await mask(words.subject),
        why: await mask(words.why),
        context: await mask(words.context),
        howToResolve: words.howToResolve,
      });
    },
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    lead: async request => {
      // A ferret that died and was NOT started again, with somebody to decide, is a stop that needs somebody to take it over (once per
      // death). Not those that start by themselves (machine busy, internet down), not a stop somebody made on purpose, and not one where
      // it is not known whether it runs: the old notice stays for those. Where a point is open, only the ladder speaks.
      const { cause } = request;
      if (cause.kind === 'died' && cause.outcome.status === 'left' && diedNeedsDecision(request)) {
        const lease = cause.outcome.why.code === 'lease_held';
        const key = await recordOwnStop(ownStops, {
          ferret: request.sessionId,
          kind: 'died',
          reason: `${cause.dying}; it was not started again because ${notRestartedWords(cause.outcome.why)}`,
          onceKey: request.causeKey,
          canDo: lease
            ? ['look at it, then at the other writer that holds its conversation']
            : [
                `start it again: fy resume ${request.sessionId}`,
                `or move it to another runtime: fy ferret move ${request.sessionId} -a <runtime>`,
              ],
        });
        if (key !== undefined) return 'already';
      }
      return await late.leadTeller.tell(request);
    },
  });

  return { bindings: { revive } };
}

export default {
  id: 'revive',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
