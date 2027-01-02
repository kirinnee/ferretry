import { milliseconds } from '@ferretry/std';
import { stopsJobsInWords, WARDEN_CONFIG, type WardenFile } from '../../contract/index.ts';
import { jobsCanBeStopped } from '../lib/auto-move-ports.ts';
import { MovePreflightRefusal } from '../lib/move-retry.ts';
import { isOwner } from '@ferretry/core-asks/contract/v2';
import { type FerretId, recordedFamilyOfKey } from '@ferretry/core-ferrets/contract';
import { LEAVE_HERE, pickOf, proposalOfKey, proposalWords } from '../lib/move-proposal.ts';
import { StateMachineMembers, StateAutoMoveLedger, StateApprovedWaits } from '../adapters/index.ts';
import { WardenFleetFacts } from '../adapters/fleet-facts.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { AUTO_MOVE_FAILED_REF, AutoMoveFailures, type FailedFacts } from '../lib/auto-move-failures.ts';
import { LoginBrokenNotices } from '../lib/login-broken-notice.ts';
import { WARDEN_SWEEP_ORIGIN } from '../lib/remedy.ts';
import { movedSinceReset, sayNowOrTakeBack } from '../request-coach.ts';
import { EMPTY_AUTO_MOVE_MEMORY, parseAutoMoveMemory, waitingFerrets } from '../lib/auto-move.ts';
import { WardenAutoMoveService } from '../lib/auto-move-service.ts';
import { BreakPassedError } from '../lib/auto-move-working.ts';
import { gated } from '../lib/offline-guard.ts';
import { cutByTheMove, ferretAtBreak, turnWasCut } from '../step-break.ts';
import { parseStoredWardenConfig } from '../lib/config.ts';
import { type WardenContext, type WardenBindings, scalars } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  host,
  kernel,
  ferrets,
  asks,
  nowMs,
  conversation,
  agenda,
  machineNotices,
  nowIso,
  configStore,
  remedies,
  ladderHeld,
  launchKey,
  late,
}: Pick<
  WardenContext,
  | 'host'
  | 'kernel'
  | 'ferrets'
  | 'asks'
  | 'nowMs'
  | 'conversation'
  | 'agenda'
  | 'machineNotices'
  | 'nowIso'
  | 'configStore'
  | 'remedies'
  | 'ladderHeld'
  | 'launchKey'
> & { readonly late: Pick<WardenBindings, 'leadMemory' | 'leadTeller' | 'outage' | 'stopLadder'> }) {
  // ── auto-move: a ferret on a login that hit its limit goes to one with room (`auto-move-service.ts`) ────────────────
  // No Jev, no investigation, no spend: a rule over recorded facts and the owner's `autoMove` setting. The act is
  // Ferrets' own move (same session, same conversation), under its own safety check and NEVER forced; the Warden only
  // chooses the login, and only for a ferret nothing of the owner's is open on.
  const facts = new WardenFleetFacts(
    () => host.runtimes?.(),
    () => host.logins?.(),
    () => host.usage(),
    async () => (await ferrets.paneLimits?.()) ?? [],
    () => kernel.clock.now() as string,
    async () => parseStoredWardenConfig(await configStore.read()).config.staleAfterMs,
    // The logins of the ferrets working now are the busy ones: Usage reads those every 15 s, the rest hourly.
    async () =>
      (await ferrets.list({ live: true }))
        .filter(ferret => ferret.state === 'working')
        .map(ferret => ferret.runtime ?? ferret.harness),
    // When each live ferret's state last changed: the instant a limited ferret's turn ended on its limit (the Ferrets list,
    // the same source Packs reads). A limited ferret the list does not name has no known start, so its limit holds.
    async () =>
      new Map((await ferrets.list({ live: true })).map(ferret => [ferret.id as string, ferret.stateAt] as const)),
  );
  const moveLedger = new StateAutoMoveLedger(kernel.state, late.leadMemory);
  /** The ferrets the mover remembers waiting for a limit to reset: read again once Ferrets stops showing the limit. */
  const waitingForReset = async (): Promise<readonly string[]> => {
    try {
      return waitingFerrets(parseAutoMoveMemory(await moveLedger.read()) ?? EMPTY_AUTO_MOVE_MEMORY);
    } catch {
      return [];
    }
  };

  // The ferrets the mover could not move, as ONE machine item (`auto-move-failures.ts`), beside the stuck-input list below.
  // It lists a ferret where the failure is recorded, and drops it once the ferret is moved, stopped or gone.
  let autoMoveService: WardenAutoMoveService | undefined;
  const autoMoveFailures = new AutoMoveFailures(
    new StateMachineMembers(kernel.state, AUTO_MOVE_FAILED_REF),
    machineNotices,
    {
      // A stopped or gone ferret needs no move: `undefined`.
      current: async sessionId => {
        // THREE answers: there, stopped or gone, and not read (it throws). A thrown read, or a roster Ferrets does not say is
        // complete, is never "gone".
        const ferret = await ferrets.get(sessionId as FerretId);
        if (ferret === undefined && (await ferrets.rosterComplete?.()) !== true)
          throw new Error('the roster is not complete');
        if (ferret === undefined || ferret.state === 'stopped') return undefined;
        return {
          agent: ferret.runtime ?? ferret.harness,
          name: ferret.name,
          midTurn: ferret.state === 'working',
          ...(ferret.stateAt === undefined ? {} : { stateAt: ferret.stateAt }),
          ...(ferret.state === 'idle' ? { idle: true as const } : {}),
        };
      },
      // Whether it is resumed by itself at the reset, asked again every time the words are made (a hold can appear between two looks).
      resumes: async sessionId => {
        const ferret = await ferrets.get(sessionId as FerretId).catch(() => undefined);
        if (ferret === undefined || autoMoveService === undefined) return undefined;
        const config = parseStoredWardenConfig(await configStore.read()).config;
        return await autoMoveService.resumesItself(sessionId, ferret.mode ?? 'interactive', config);
      },
      // The login the mover's own ranking would pick for it now (the first ready one), or none.
      candidate: async sessionId => {
        const ferret = await ferrets.get(sessionId as FerretId).catch(() => undefined);
        const harness = ferret === undefined ? undefined : recordedFamilyOfKey(ferret.harness);
        if (ferret === undefined || harness === undefined || autoMoveService === undefined) return undefined;
        const config = parseStoredWardenConfig(await configStore.read()).config;
        const [candidates] = await autoMoveService.moveCandidates(
          [
            {
              config: {
                id: ferret.id,
                mode: ferret.mode ?? 'interactive',
                agent: ferret.runtime ?? ferret.harness,
                harness,
              },
            },
          ],
          config,
        );
        return candidates?.candidates[0];
      },
    },
    nowIso,
    () => host.usage()?.reportedTimeZone?.(),
  );
  const maskText = async (text: string): Promise<string> =>
    await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text));
  const maskedFacts = async (facts: FailedFacts | undefined): Promise<FailedFacts | undefined> =>
    facts?.looked === undefined || facts.looked === '' ? facts : { ...facts, looked: await maskText(facts.looked) };
  const autoMove = new WardenAutoMoveService({
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    failed: async (sessionId, detail, quiet, facts) => {
      await autoMoveFailures.note(sessionId, await maskText(detail), quiet, await maskedFacts(facts));
    },
    settled: async () => await autoMoveFailures.reconcile(),
    proposed: async sessionId => await autoMoveFailures.forget(sessionId),
    waiting: async () => await autoMoveFailures.waiting(),
    unlist: async sessionId => await autoMoveFailures.forget(sessionId),
    lead: async request => await late.leadTeller.tell(request),
    // A ferret CUT at its limit that no login can take is one open stop of the ladder (056-stops registers after this one, so the
    // ladder is read at CALL time; absent or off it throws, and the old lead telling stands).
    stops: {
      report: async stop => {
        const ladder = late.stopLadder;
        if (ladder === undefined) throw new Error('the stops ladder is not there');
        return await ladder.report(stop);
      },
      // Without a ladder there is nothing to settle (a throwing settle would put the ferret's old episode back at every sweep).
      settle: async (key, why) => await late.stopLadder?.settle(key, why),
    },
    approvals: async (sessionId, from, sinceMs, askId) => await agenda.moveApprovals(sessionId, from, sinceMs, askId),
    loginBroken: new LoginBrokenNotices(machineNotices, nowIso, () => host.usage()?.reportedTimeZone?.()),
    facts: async () => await facts.facts(),
    // The full ladderHeld, failing closed. A Browsers port that is undefined means the plugin is off (no page to hold); a read that fails is held.
    // A ferret Ferrets itself reports as STOPPED (a crashed one, a third death in a row) has no screen a person can hold, so its
    // missing prompt is not read as one; a ferret that cannot be read, or that is live, keeps every check (side terminals, its own
    // screen, the owner's hold) and an unreadable screen holds it.
    ownerHold: async (sessionId, kind) =>
      await ladderHeld(
        sessionId,
        (await ferrets.get(sessionId as FerretId).catch(() => undefined))?.state === 'stopped',
        kind,
      ),
    // A ferret the owner drives is moved near its limit only while nobody types in its box (the runner's own look; it presses nothing).
    // The number of a target, asked of Logins only just before a near-limit move (it reads the free usage number, at most once a minute each).
    after: (delayMs, action) => kernel.clock.after(milliseconds(delayMs), action),
    refreshNumbers: async loginIds => (await host.logins?.()?.observeForMove?.(loginIds)) ?? [],
    drivenQuiet: async sessionId => {
      const seen = await (await ferrets.harness?.(sessionId as FerretId))?.observe?.().catch(() => undefined);
      if (seen?.ok !== true) return 'its screen could not be read';
      return seen.value.typing === true ? 'someone is typing in it' : undefined;
    },
    // The agent's own background jobs the move's safety check POSITIVELY identifies as background work (a job Ferretry
    // keeps rides the move and is not listed). ADVISORY: a port that is absent or a read that fails throws, and the mover
    // then journals it and goes on to the move, whose own unforced gate stays the final authority.
    blockingJobs: async sessionId => {
      if (ferrets.backgroundJobs === undefined) throw new Error('Ferrets does not publish the background jobs');
      return await ferrets.backgroundJobs(sessionId as FerretId);
    },
    // The same jobs, stopped by Ferrets through the ferret's own runner: by number and start, below its own pane, never a kept job or a
    // helper of the harness. An older Ferrets without it leaves the owner's setting without effect: the move is held for the jobs.
    stopsJobs: () => ferrets.stopBackgroundJobs !== undefined && jobsCanBeStopped(kernel.selfCounters.platform),
    // Nobody set it: from an hour after the quiet notice on, which Logins says and counts (`docs/auto-moves.md`).
    stopsJobsFrom: async () =>
      stopsJobsInWords((kernel.config.file(WARDEN_CONFIG) ?? {}) as WardenFile)
        ? 0
        : (await host.logins?.()?.autoMoveAnswers?.())?.jobsFrom,
    // An older Ferrets without the question answers nothing: the jobs are stopped as allowed, and the move decides.
    moveRefusal: async (sessionId, agent, keep) => await ferrets.moveRefusal?.(sessionId as FerretId, agent, keep),
    stopJobs: async (sessionId, stillMay) => {
      if (ferrets.stopBackgroundJobs === undefined) throw new Error('Ferrets cannot stop background jobs');
      return await ferrets.stopBackgroundJobs(sessionId as FerretId, stillMay);
    },
    move: async (sessionId, request) => {
      let passed = false;
      let paneLetGo = false;
      let lookedAt = 0;
      const { noteIfCut } = request;
      const moved = await gated(late.outage, async () => {
        if (ferrets.move === undefined) throw new Error('Moving a ferret to another account is not available here.');
        return await ferrets.move(sessionId as FerretId, request.agent, {
          origin: WARDEN_SWEEP_ORIGIN,
          actor: 'warden',
          movedBy: 'warden',
          ...(request.note === undefined ? {} : { note: request.note }),
          // Everything that can refuse has passed at the LAST look alone: only a refusal after that one is of a ferret whose pane was let go.
          lastLook: async when => {
            lookedAt = kernel.clock.nowMs();
            passed = request.atBreak === true && !(await ferretAtBreak(conversation, sessionId));
            paneLetGo = when === 'last' && !passed;
            return passed ? 'it had begun its next step' : undefined;
          },
          ...(noteIfCut === undefined
            ? {}
            : {
                afterPane: async () => {
                  if (!(await turnWasCut(conversation, sessionId, noteIfCut.sinceMs))) return undefined;
                  kernel.log.info('fleet.warden_rest_move_was_cut', { sessionId });
                  return noteIfCut.note;
                },
              }),
          ...(request.atBreak === undefined
            ? {}
            : {
                // The look and the end of the pane are two moments: a call that began between them is named to the ferret, never silent.
                afterPane: async () => {
                  const gapMs = kernel.clock.nowMs() - lookedAt;
                  const cut = await cutByTheMove(conversation, sessionId, maskText);
                  kernel.log.info('fleet.warden_working_move_gap', { sessionId, gapMs, cut: cut !== undefined });
                  return cut;
                },
              }),
          expectedAgent: request.from,
          // The exact model and effort, held by Ferrets under its move lock: a plan that would change either is refused first.
          model: request.keep.model,
          keep: request.keep,
        });
      });
      if (!moved.ok) throw passed ? new BreakPassedError() : new MovePreflightRefusal(moved.error, paneLetGo);
    },
    // The same guarded resume every Warden act makes (`remedies.resume`: it refuses where today's authorizeResume does).
    resume: async (sessionId, message) => {
      await remedies.resume(sessionId, message, WARDEN_SWEEP_ORIGIN);
    },
    // One queued message, with Mailbox's receipt: the way a driven ferret is gone on for (never a start of its pane).
    launchKeyOf: async sessionId => await launchKey(sessionId),
    movedSince: async (sessionId, resetMs) => {
      return await movedSinceReset(conversation, sessionId, resetMs);
    },
    say: async (sessionId, message, sendId) =>
      await sayNowOrTakeBack(
        remedies.nudgeReceipt === undefined
          ? undefined
          : async (ferret, words) => await remedies.nudgeReceipt!(ferret, words, sendId),
        conversation,
        sessionId,
        message,
      ),
    agentOf: async sessionId => {
      const ferret = await ferrets.get(sessionId as FerretId).catch(() => undefined);
      return ferret === undefined ? undefined : (ferret.runtime ?? ferret.harness);
    },
    launchOf: async sessionId => {
      return await ferrets.moveKeep?.(sessionId as FerretId).catch(() => undefined);
    },
    conversationOf: async sessionId => await ferrets.boundConversation?.(sessionId as FerretId).catch(() => undefined),
    ledger: moveLedger,
    waits: new StateApprovedWaits(kernel.state),
    withdraw: async (sessionId, from, askId) => {
      await agenda.withdrawMove(sessionId, from, askId);
    },
    propose: async (proposal, because, reading, standing, ranOut, why, logins, limitLogin) => {
      try {
        const ferret = await ferrets.get(proposal.sessionId as FerretId).catch(() => undefined);
        await agenda.proposeMove(
          proposal,
          proposalWords(
            proposal,
            ferret?.name ?? proposal.sessionId,
            because,
            reading,
            standing,
            ranOut,
            why,
            logins,
            limitLogin,
          ),
        );
        return 'raised';
      } catch (error) {
        return { refused: error instanceof Error ? error.message : String(error) };
      }
    },
    // A ferret that waits for a login, or whose move failed, goes on the ONE machine notice (`auto-move-failures.ts`), never a notice
    // of its own. A refusal (Asks said no: a full board) is thrown, so the Warden knows the owner was NOT told and tries again;
    // a notice the owner closed is raised again only for a ferret or an episode it did not list.
    notifyOwner: async notice => {
      await autoMoveFailures.note(notice.sessionId, notice.subject, false, await maskedFacts(notice.facts));
    },
    emit: async (sessionId, type, data) => kernel.log.info(type, { ferret: sessionId, ...scalars(data) }),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
  });
  autoMoveService = autoMove;
  // The owner's answer to a proposed move ("Move X to Y?") makes the move, here, before the ask counts as answered: a move that
  // cannot be made is the sentence they read, and the approval stays open. Any other ask of the Warden's has nothing to apply.
  asks.registerSource({
    apply: async answer => {
      const proposal = proposalOfKey(answer.raiseKey);
      if (proposal === undefined) return 'applied';
      if (!isOwner(answer.by)) return { refused: 'Only you can approve moving a ferret to another login.' };
      // No commits immediately. Its report is recovered from the durable answer feed by the separate drain.
      // A card with logins in it is a choice: the login picked is the one it goes to ("Leave it here" is a No, applied as nothing).
      const picked = answer.answer.effect === 'choose' ? answer.answer.choice : undefined;
      if (
        answer.answer.effect === 'choose'
          ? picked === undefined || picked === LEAVE_HERE
          : answer.answer.effect !== 'approve'
      )
        return 'applied';
      const config = parseStoredWardenConfig(await configStore.read()).config;
      const pick = picked === undefined ? undefined : pickOf(picked);
      const moved = await autoMove.approve(proposal, config, nowMs(), answer.ask, pick?.login, pick?.all === true);
      return moved === 'moved' || moved === 'waiting' ? 'applied' : moved;
    },
  });

  return { bindings: { facts, waitingForReset, autoMove, moveList: autoMoveFailures } };
}

export default {
  id: 'moves',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
