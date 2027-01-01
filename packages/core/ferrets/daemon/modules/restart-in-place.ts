import type { Clock } from '@ferretry/kernel/contract';
import { jsonObject } from '@ferretry/std';
import type { DaemonStorage } from '../adapters/storage/session-storage.ts';
import type { GateDecision, InflightReport } from '../lib/moves/inflight-report.ts';
import type { ObservedSession } from '../lib/moves/outcome-render.ts';
import { handOffJobs, handoverMessage, type JobsMovePorts, markJobsTold } from '../lib/moves/jobs-move.ts';
import type { MovePreflight } from '../lib/moves/preflight-service.ts';
import type { MoveReportStore } from '../lib/moves/report-store.ts';
import { SessionConfigSchema, SessionStateSchema, type SessionView } from '../lib/protocol/session.ts';
import { currentLaunchFast } from '../lib/session/launch/index.ts';
import { SessionMoveError, type SessionMoveSubsystem } from '../lib/runtime/mounts/session-move.ts';
import { ResumeRefused } from '../lib/session/resume/index.ts';
import type { ResumeOutcome, ResumeActor } from '../lib/session/resume/types.ts';
import type { LaunchOrigin } from '../../contract/index.ts';
import {
  MOVE_INTENT_KEY,
  moveIntentOf,
  restoreRestamped,
  settleRejectedRelaunch,
  settleUnrevivedRelaunch,
} from '../lib/session/resume/unrevived-relaunch.ts';
import type { SessionId } from '../lib/session-id.ts';
import type { z } from 'zod';
import type { HarnessKey } from '../../contract/index.ts';

/**
 * RESTART CLI on a 5.0 ferret (c58-37): relaunching the harness CLI of a ferret on the runtime it is ALREADY on — and the
 * one relaunch a MOVE onto another login of the same harness shares (`relaunchInPlace`, called by `move-login.ts`).
 *
 * The subject is the ferret's registry record, not a lifecycle half of its session document: the ferret's pane is reached
 * through its runner by the record's handle (`MovePane`), and the relaunch is `FerretsService.resume` with the live pane
 * replaced. A harness home belongs to the FERRET in 5.0, so the conversation stays where it is and a Restart carries
 * nothing; it only restamps the incarnation counter and the move record (the spend meter reads them) and resumes the
 * conversation the record is bound to. Nothing is planned, so no account, catalogue or planner is asked, and nothing
 * Restart does can change the model, the login or the harness.
 *
 * What a person relied on in 4.x is kept: the gate refuses work it cannot show will survive (writing nothing but the
 * refusal), the report is written before the pane dies, the config is put back only when the registered pane is provably
 * the one that served before, and a refused relaunch leaves a working ferret working.
 */

type MoveRequest = Parameters<SessionMoveSubsystem['move']>[1];

/** What a Restart or a move keeps of a ferret: the facts only the registry owns. */
interface RestartRecord {
  /** The runtime it is on (what a Restart relaunches on); a ferret with none cannot be restarted this way. */
  readonly runtime: string | undefined;
  /** The harness it runs: what a move onto another login must stay on. */
  readonly harness: HarnessKey;
  /** The pane the runner holds for it now, which the gate looked at: the relaunch refuses if it has changed since. */
  readonly handle: string | undefined;
  /** Whether its record says an ASKED stop ended it (a person's or a lead's): nothing may start it again behind that stop. */
  readonly stopped?: boolean;
}

/** Which conversation the relaunch opens: the one the ferret is bound to, or a new one. */
type RestartConversation = { readonly kind: 'resume' } | { readonly kind: 'fresh' };

export interface RestartRelaunch {
  readonly id: SessionId;
  readonly origin: LaunchOrigin;
  readonly actor?: ResumeActor;
  readonly message: string | undefined;
  /** The pane the gate looked at: judged under the ferret's own queue, so a pane replaced meanwhile refuses with nothing written. */
  readonly expectHandle: string | undefined;
  readonly conversation: RestartConversation;
  /**
   * Called once the relaunch can no longer be refused for a reason that leaves the ferret as it was, and before the live pane
   * is released: where the session document is restamped, so a refusal before it writes nothing at all.
   */
  readonly committed: () => Promise<void>;
  /** Called once the live pane is gone: words that join `message`. */
  readonly afterPane?: () => Promise<string | undefined>;
  /**
   * A MOVE: the runtime (and so the login) the relaunch is on, with the model and effort the move planned and the
   * conversation to resume (absent for a fresh one). Absent for a Restart, which stays on the record's own.
   */
  readonly onto?: {
    readonly runtime: string;
    readonly model?: string;
    readonly effort?: string;
    readonly conversation?: string;
  };
}

/** What the Ferrets service lends a Restart (bound where the service is: `daemon/features/moves.feature.ts`). */
export interface RestartNeeds {
  readonly record: (id: SessionId) => RestartRecord | undefined;
  /** The relaunch itself: refuses (`ResumeRefused`) with a sentence, or answers how it ended. */
  readonly relaunch: (request: RestartRelaunch) => Promise<ResumeOutcome>;
}

/** What a Restart is run from: the move's own closures, handed in so this file imports nothing from the module that calls it. */
export interface RestartContext {
  readonly storage: Pick<DaemonStorage, 'append' | 'readState' | 'updateConfig'>;
  readonly clock: Pick<Clock, 'now'>;
  readonly reports: MoveReportStore;
  readonly preflight: MovePreflight;
  readonly restart: RestartNeeds;
  /** The jobs half of a pane-killing move (see `handOffJobs`): the attachments let go before the kill, the new session hears of the jobs. */
  readonly jobs: JobsMovePorts;
  readonly paneIdentity: (id: SessionId) => Promise<string | undefined>;
  /** The gate's look at the pane (the requesting call, when this is a self-restart, is already left out). */
  readonly inspect: () => Promise<InflightReport>;
  /** Journals one refusal: the only write a refused Restart makes. */
  readonly refused: (report: InflightReport, decision: GateDecision) => Promise<void>;
  readonly view: (when: string) => Promise<SessionView>;
  readonly observed: () => Promise<ObservedSession | undefined>;
}

/**
 * The fast mode a Restart keeps, as the one field it writes: what `currentLaunchFast` says the session is ON, read against
 * the decision as it stood before this restamp. Nothing when the documents say none or cannot be read.
 */
function currentFastOf(config: Readonly<Record<string, unknown>>, state: unknown): { launchFast?: boolean } {
  const parsedConfig = SessionConfigSchema.safeParse(config);
  const parsedState = SessionStateSchema.safeParse(state);
  if (!parsedConfig.success || !parsedState.success) return {};
  const fast = currentLaunchFast(parsedConfig.data, parsedState.data);
  return fast === undefined ? {} : { launchFast: fast };
}

/** A session's moves before this one, oldest first: its `moves` list. A malformed entry is dropped, not thrown. */
function priorMoves(config: Readonly<Record<string, unknown>>): { from: string; to: string; at: string }[] {
  const parsed = SessionConfigSchema.pick({ moves: true }).safeParse(config);
  if (!parsed.success) return [];
  return [...(parsed.data.moves ?? [])];
}

/** The inventory items that blocked a Restart, as the journal records them: a title and, where there is one, its detail. */
function blockersOf(described: {
  readonly items: ReadonlyArray<{ readonly blocks: boolean; readonly title: string; readonly detail?: string }>;
}): Array<{ title: string; detail?: string }> {
  return described.items
    .filter(item => item.blocks)
    .map(item => ({ title: item.title, ...(item.detail === undefined ? {} : { detail: item.detail }) }));
}

/** What a relaunch that threw something other than a refusal answers: the cause is in the move report, not in the answer. */
const RELAUNCH_FAILED = 'the relaunch failed before it could be completed; the move report and the journal say why';

function relaunchRefusal(error: unknown, afterwards = ''): never {
  // A refusal's sentence is written to be shown. Anything else is a fault whose message can carry paths and internals.
  // Its new program ENDED at its start (proved): its own code, so that a caller can tell it from a program that is only slow.
  if (error instanceof ResumeRefused && error.endedAtStart)
    throw new SessionMoveError('ended_at_start', error.message + afterwards);
  if (error instanceof ResumeRefused) throw new SessionMoveError('refused', error.message + afterwards);
  throw new SessionMoveError('failed', RELAUNCH_FAILED + afterwards);
}

/** Restarts ferret `id` on the runtime it is on. The caller has already proved the request names that runtime. */
export async function restartInPlace(
  ctx: RestartContext,
  id: SessionId,
  request: MoveRequest,
  config: z.infer<typeof SessionConfigSchema>,
): Promise<SessionView> {
  const record = ctx.restart.record(id);
  if (record === undefined) throw new SessionMoveError('not_found', `no ferret ${id}`);
  const agent = record.runtime;
  if (agent === undefined) throw new SessionMoveError('not_found', `ferret ${id} is on no runtime to restart on`);
  if (request.conversation === 'convert')
    throw new SessionMoveError(
      'unavailable',
      'converting a conversation onto another harness is not built yet, so a Restart cannot do it',
    );
  if (request.model !== undefined && request.model !== config.model)
    throw new SessionMoveError(
      'unavailable',
      `a Restart keeps the model this ferret is on; to run on ${request.model}, move the ferret onto a runtime that serves it`,
    );
  // REFUSED BEFORE ANY WRITE OR KILL, as `convert` is: the harness's finder for "the earlier conversation" lists the OWNER'S
  // own history, never the ferret's home, so answering it would unbind the ferret's real conversation for one of the
  // person's. It waits for a reader the harness scopes to the ferret's home.
  if (request.conversation === 'previous')
    throw new SessionMoveError(
      'unavailable',
      'going back to an earlier conversation is not built yet, so a Restart cannot do it',
    );
  const conversation: RestartConversation = request.conversation === 'fresh' ? { kind: 'fresh' } : { kind: 'resume' };
  return await relaunchInPlace(ctx, id, request, config, {
    from: agent,
    to: agent,
    ...(config.model === undefined ? {} : { model: config.model }),
    handle: record.handle,
    conversation,
    keepFast: true,
    // A Restart restamps only the bookkeeping: the runtime, model, effort and login are the ones it is already on.
    restamp: retained => retained,
  });
}

/** What one relaunch in place is: where the ferret comes from and goes to, and what it restamps on the way. */
export interface RelaunchShape {
  /** The runtime the ferret is on now (the same as `to` for a Restart). */
  readonly from: string;
  readonly to: string;
  /** The model the relaunch runs, for the report and the journal; absent when the target names none. */
  readonly model?: string;
  /**
   * A change of model or effort in a chat, on the runtime the ferret is already on. A Restart that failed would fail again the same
   * way, so it is not started again; a change fails because of what it asked for, so the ferret is started once more on what it ran.
   */
  readonly retune?: true;
  /** The pane the gate looks at: the relaunch refuses, writing nothing, if the registry's handle is not this one by then. */
  readonly handle: string | undefined;
  readonly conversation: RestartConversation;
  /**
   * A Restart stays on the same runtime and model, so the fast mode the session is ON now (an owner's `/fast off` the
   * harness reported) is folded into the record BEFORE the move stamp makes that newer report look old. Absent for a move
   * onto another login, which drops the fast mode with the rest of the previous login's launch record.
   */
  readonly keepFast?: true;
  /** The target a MOVE relaunches on (see {@link RestartRelaunch.onto}); absent for a Restart. */
  readonly onto?: RestartRelaunch['onto'];
  /**
   * A MOVE: the conversation the ferret was bound to BEFORE it, which a second start on the login it came from goes back to. It is
   * what `onto.conversation` names for a resuming move; a fresh move leaves `onto.conversation` absent, and this is the only place
   * the earlier one is still named.
   */
  readonly back?: { readonly conversation: string };
  /** What the move writes onto the session document beside the bookkeeping, over the document as it stands. */
  readonly restamp: (retained: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>;
}

/**
 * The relaunch a Restart and a move onto another login of the same harness share, after each has decided what it is (and
 * refused what it will not do, writing nothing): the gate, the report written before the pane dies, the restamp, and the
 * resume with the live pane replaced under the ferret's own queue. Everything that can refuse before the pane is released
 * has already refused when it gets to the kill, and a refusal puts the restamped keys back exactly.
 */
export async function relaunchInPlace(
  ctx: RestartContext,
  id: SessionId,
  request: MoveRequest,
  config: z.infer<typeof SessionConfigSchema>,
  shape: RelaunchShape,
): Promise<SessionView> {
  const { from, to: agent, model } = shape;
  const by = request.movedBy ?? 'owner';
  const { conversation } = shape;

  // The wrong moment already: no line in the journal, and the report of the last real move stays.
  const notNow = await request.lastLook?.('first');
  if (notNow !== undefined) throw new SessionMoveError('refused', notNow);
  const report = await ctx.inspect();
  const decision = ctx.preflight.gate(report, { force: request.forceInflight });
  if (!decision.proceed) {
    // EVERY REFUSAL IS COUNTED: the one write a refused Restart makes (the session's config and record are untouched).
    await ctx.refused(report, decision);
    throw new SessionMoveError(
      'refused',
      `${decision.reason}\n${ctx.preflight.summarize(report)}`,
      { inflight: ctx.preflight.describe(report) },
      report.working,
    );
  }
  const at = ctx.clock.now() as string;
  if (decision.forced)
    await ctx.storage.append(id, 'session.move_forced', {
      to: agent,
      verdict: report.worstVerdict,
      went_past: blockersOf(ctx.preflight.describe(report)),
    });
  const reportPath = await ctx.reports.write(
    id,
    ctx.preflight.document(report, {
      sessionId: id,
      targetAgent: agent,
      ...(model === undefined ? {} : { targetModel: model }),
      forced: decision.forced,
      at,
    }),
  );
  const generation = config.runtimeGeneration + 1;
  // The record as it stood, to put back if the old harness is still the one serving after a failed relaunch. Absent until the
  // document is restamped, which happens only once everything that can refuse without launching has passed (`committed`).
  let recordBefore: Readonly<Record<string, unknown>> | undefined;
  const restamp = async (): Promise<void> => {
    const state = shape.keepFast === true ? await ctx.storage.readState(id).catch(() => undefined) : undefined;
    await ctx.storage.updateConfig(id, current => {
      const retained = jsonObject(current) ?? {};
      recordBefore = retained;
      return {
        ...shape.restamp(retained),
        ...currentFastOf(retained, state),
        // THE INTENT RIDES IN THIS SAME WRITE: config.json and the record are two files, so a crash after this write and
        // before the record is retargeted leaves them disagreeing. The next boot reads this and puts config.json back.
        [MOVE_INTENT_KEY]: moveIntentOf(retained, { from, to: agent, at }),
        incarnation: `${id}-${generation}`,
        runtimeGeneration: generation,
        move: { from, to: agent, at },
        // The whole history, for the spend meter: the last 999 earlier moves and this one.
        moves: [...priorMoves(retained).slice(-999), { from, to: agent, at }],
        updatedAt: at,
      };
    });
  };
  let toldMoving = false;
  const tellMoving = async (): Promise<void> => {
    if (toldMoving) return;
    toldMoving = true;
    await ctx.storage.append(id, 'session.moving', {
      from,
      to: agent,
      by,
      ...(model === undefined ? {} : { model }),
      conversation: conversation.kind === 'resume' ? 'resumed' : 'fresh',
      report: reportPath,
      verdict: report.worstVerdict,
    });
  };
  // A move with a last look is written down once that has passed (`committed`, still before anything is changed): one that only came at the
  // wrong moment is asked again within seconds, and is neither a move nor a failed one.
  if (request.lastLook === undefined) await tellMoving();
  const settle = async (ok: boolean, detail?: string): Promise<void> => {
    await tellMoving();
    const observed = await ctx.observed();
    await ctx.reports.append(
      id,
      ctx.preflight.settle({
        ok,
        from,
        targetAgent: agent,
        ...(model === undefined ? {} : { targetModel: model }),
        at: ctx.clock.now() as string,
        ...(detail === undefined ? {} : { detail }),
        ...(observed === undefined ? {} : { observed }),
      }),
    );
    await ctx.storage.append(id, ok ? 'session.moved' : 'session.move_failed', {
      from,
      to: agent,
      by,
      ...(detail === undefined ? {} : { detail }),
    });
  };
  const paneBefore = await ctx.paneIdentity(id);
  let reachedCommit = false;
  let badMoment = false;
  const rollBack = async (): Promise<void> => {
    const before = recordBefore;
    // Nothing to put back for a refusal that came before the document was restamped: it was never written.
    if (before === undefined) return;
    await ctx.storage.updateConfig(id, current => restoreRestamped(before, jsonObject(current) ?? {}));
  };
  // THE JOBS HALF, ONE FOR EVERY PANE-KILLING RELAUNCH (a Restart and a move onto another login both run here): the attachments
  // let go just before the relaunch kills the pane, and the new session's first turn carries the "Your jobs" section.
  const jobsHandOff = await handOffJobs(ctx.jobs, id, report);
  const handover = handoverMessage(
    request.note,
    ctx.preflight.handoff(report, reportPath, config.mode),
    jobsHandOff.section,
  );
  /**
   * A relaunch that refused AFTER the live pane was let go (a copy that could not be written, a full disk, a login file gone)
   * left a working ferret stopped. When the old pane is provably gone (no pane registered, none identifiable) and the failed
   * launch started nothing, the ferret is started ONCE more on the runtime it came from, on the same conversation and with the
   * same hand-over, and the record says so. When a pane exists or cannot be told, nothing is launched a second time.
   */
  const startAgainOnOrigin = async (paneNow: string | undefined): Promise<string> => {
    if (
      shape.onto === undefined ||
      // ONLY A MOVE THAT GOT AS FAR AS COMMITTING: a refusal before it (a stop between the gate and the kill, a second no) never let
      // the pane go, so a ferret that is gone then was stopped by somebody else, and nothing starts it again behind that stop.
      !reachedCommit ||
      paneBefore === undefined ||
      paneNow !== undefined ||
      ctx.restart.record(id)?.handle !== undefined ||
      ctx.restart.record(id)?.stopped === true ||
      (from === agent && shape.retune !== true)
    )
      return '';
    const earlier = shape.back?.conversation ?? shape.onto.conversation;
    if (earlier === undefined) return ' It was not started again: the conversation it was bound to is not known.';
    await rollBack();
    // The pane is gone here too: what was cut with it is said on the login it goes back to.
    const cut = await request.afterPane?.().catch(() => undefined);
    try {
      const again = await ctx.restart.relaunch({
        id,
        origin: request.origin,
        ...(request.actor === undefined ? {} : { actor: request.actor }),
        message: cut === undefined ? handover : [handover, cut].filter(Boolean).join('\n\n'),
        expectHandle: undefined,
        conversation,
        committed: async () => {},
        onto: {
          runtime: from,
          ...(config.model === undefined ? {} : { model: config.model }),
          // The effort it ran on before the move: a launch keeps what it is given and the move's restamp already dropped it.
          ...(config.launchReasoningEffort === undefined ? {} : { effort: config.launchReasoningEffort }),
          // The conversation it was bound to, also after a Start-fresh move (whose own onto names none).
          conversation: earlier,
        },
      });
      const back = shape.retune === true ? (config.model ?? 'its own model') : undefined;
      return again.disposition === 'revived'
        ? back === undefined
          ? ` The ferret was started again on ${from}, the login it came from, on the same conversation.`
          : ` The ferret was started again on ${back}, on the same conversation.`
        : ` It could not be started again on ${back ?? from}: it stays stopped.`;
    } catch {
      return ` It could not be started again on ${shape.retune === true ? (config.model ?? 'its own model') : from} either, so it stays stopped.`;
    }
  };
  const outcome = await ctx.restart
    .relaunch({
      id,
      origin: request.origin,
      ...(request.actor === undefined ? {} : { actor: request.actor }),
      message: handover,
      // The pane the gate judged: if it was replaced (or stopped) between the gate and the kill, nothing is written.
      expectHandle: shape.handle,
      conversation,
      // The attachments let go only here, once every refusal that leaves the ferret as it was has passed: a move that is then
      // refused (the harness's own second no) must not have cost a working ferret its attached jobs.
      committed: async () => {
        const passed = await request.lastLook?.('last');
        if (passed !== undefined) {
          badMoment = true;
          throw new ResumeRefused(passed);
        }
        reachedCommit = true;
        await tellMoving();
        await restamp();
        await jobsHandOff.detach();
      },
      ...(request.afterPane === undefined ? {} : { afterPane: request.afterPane }),
      ...(shape.onto === undefined ? {} : { onto: shape.onto }),
    })
    .catch(async (error: unknown) => {
      if (badMoment) relaunchRefusal(error);
      const paneNow = await ctx.paneIdentity(id);
      const rolledBack = await settleRejectedRelaunch({ from, paneBefore, paneNow, rollBack });
      const again = rolledBack === '' ? await startAgainOnOrigin(paneNow) : '';
      await settle(false, (error instanceof Error ? error.message : String(error)) + rolledBack + again);
      relaunchRefusal(error, again);
    });
  if (outcome.disposition !== 'revived') {
    const detail = await settleUnrevivedRelaunch({
      disposition: outcome.disposition,
      from,
      to: agent,
      paneBefore,
      paneNow: await ctx.paneIdentity(id),
      rollBack,
    });
    await settle(false, detail);
    throw new SessionMoveError('failed', detail);
  }
  await markJobsTold(ctx.jobs, id, jobsHandOff.told);
  await settle(true);
  // Read back through the SAME reader the list and the single read serve, so a Restart or a move answers with the view
  // those surfaces will show rather than a projection of its own writes.
  return await ctx.view(from === agent ? 'was restarted' : 'was moved');
}
