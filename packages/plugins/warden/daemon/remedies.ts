import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { STOP_DECLINED, STOP_LAUNCH_MOVED } from '@ferretry/core-ferrets/contract';
import type { FerretId, FerretsApi, LaunchOrigin } from '@ferretry/core-ferrets/contract';
import type { BrowsersApi, LeftoverBrowsersClosed } from '@ferretry/plugin-browsers/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { hasOpenQuestion } from './fleet.ts';
import { leftAloneUnproved, type NudgeReceipt, type WardenRemedyPort, type WardenResumeOutcome } from './lib/index.ts';
import { authorizeWardenResume, WardenResumeRefused } from './resume-guard.ts';
import type { LeadWord } from './lib/chat-leads.ts';
import { nudgeStatusOf } from './lib/fix-ladder-nudge.ts';
import { type ActGate, gated, OfflineRefusedError } from './lib/offline-guard.ts';

/** What the remedies act through: Ferrets and Conversation, never around them; Asks to know a pending question. */
export interface WardenRemedyHost {
  readonly ferrets: FerretsApi;
  readonly conversation: ConversationApi;
  readonly asks: AsksApiV2;
  /** The kernel clock validates transcript delivery proof. */
  readonly nowMs: () => number;
  /** The Warden's current-run counter and pane judgment identity. */
  readonly launchKey: (ferret: string) => Promise<string | undefined>;
  /**
   * Told after every remedy, whether it was done or failed (the `WardenActed` event), with the browsers a leftover
   * close left alone (each pid and why), so the owner is told what was not closed.
   */
  readonly acted: (
    ferret: string,
    action: string,
    outcome: 'done' | 'held' | 'failed',
    leftAlone?: LeftoverBrowsersClosed['leftAlone'],
  ) => void;
  /** Browsers, while it is on (an optional use): it closes the browsers left under a ferret's pane. */
  readonly browsers?: () => BrowsersApi | undefined;
  /**
   * Told when a resume that DID start the ferret could not type its notice (Conversation refused it, or the ferret's terminal
   * could not be reached). The resume stands; the notice's failure is journalled apart from it.
   */
  readonly noticeUndelivered?: (ferret: string, reason: string) => void;
  /** A lead's owner-held surface, checked before a courtesy send. Unknown is held. */
  readonly leadHeld?: (ferret: string) => boolean;
  /** Keeps a word for a lead the owner chats with (`lib/chat-leads.ts`); `false`: it is not one of these. Absent: none is. */
  readonly chatLead?: (word: LeadWord) => Promise<boolean>;
  /**
   * The outage gate, read when an act is made (the verdict is bound after the remedies are built). Every outward call below — a
   * send, a resume, a stop, a key, a leftover close — goes through `gated`, so no caller can reach a ferret while the internet is
   * down, whoever it is and whatever it asked once before. Absent or unreadable: nothing is refused.
   */
  readonly gate?: () => ActGate | undefined;
}

/** Ferrets ANSWERED that it would not start the ferret, before it committed a relaunch: nothing was started. */
class ResumeRefused extends Error {}

/**
 * Ferrets' 503 `helper_admission_unavailable` (Packs gave no answer for a child): thrown from `start.decide`, before the
 * relaunch is committed, so nothing was written or launched and it is a refusal, not a revive to count. Read by its
 * status and code (the kernel's `ApiError` shape), the one error Ferrets documents as leaving nothing started; any
 * other throw stays unknown.
 */
const nothingStarted = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { status?: unknown }).status === 503 &&
  (error as { code?: unknown }).code === 'helper_admission_unavailable';

/** The remedies, and the one guarded resume the remedies and the auto-revive share. */
export interface WardenRemedies {
  readonly remedies: WardenRemedyPort;
  /** An automatic resume (today's `resume` with actor `warden`): refused where today's `authorizeResume` refuses. */
  readonly resume: (ferret: string, message: string | undefined, origin: LaunchOrigin) => Promise<WardenResumeOutcome>;
  /** The restart ladder's one ordinary resume; already-running does not send words. */
  readonly startStopped: (
    ferret: string,
    message: string | undefined,
    origin: LaunchOrigin,
  ) => Promise<{ kind: 'started' | 'running' | 'refused' | 'failed' | 'unknown'; reason?: string }>;
  /** Conditional transport; callers verify the resulting cause before recording their act. Errors remain unknown. */
  readonly stopIf: (
    ferret: string,
    launch: string,
    reason: string,
    confirm: () => Promise<boolean>,
  ) => Promise<'stopped' | 'moved' | 'declined'>;
}

export function createWardenRemedies(host: WardenRemedyHost): WardenRemedies {
  const { ferrets, conversation, asks, acted } = host;
  /** An outward call, made only while the internet is not definitely down (`lib/offline-guard.ts`). */
  const outward = async <R>(call: () => Promise<R>): Promise<R> => await gated(host.gate?.(), call);

  const act = async (ferret: string, action: string, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
      acted(ferret, action, 'done');
    } catch (error) {
      // A refused act is not a failed one: nothing was attempted, so nothing is said to have failed.
      if (!(error instanceof OfflineRefusedError)) acted(ferret, action, 'failed');
      throw error;
    }
  };

  // D2 #19: every word the Warden types is Conversation's `warden` caller (today's `origin: 'daemon'`, authored by Ferretry's
  // Warden), so a notice is never recorded as the owner's own message, never retried on a person's behalf, and the
  // sweep's input_stuck / inbox_stuck looks can tell it apart. It is never sent as the owner or as a ferret.
  const say = async (
    ferret: string,
    message: string,
    delivery?: 'live-lead' | 'lead' | 'lead-only',
    sendId?: string,
  ): Promise<NudgeReceipt> => {
    // 'lead-only': these words have a way up of their own, so one that this lead does not take goes to nobody from here.
    const stays = delivery === 'lead-only' ? true : undefined;
    if (delivery !== undefined && (await host.chatLead?.({ lead: ferret, message, id: sendId, stays })) === true)
      return { delivered: true };
    if (delivery === 'live-lead' && host.leadHeld?.(ferret) !== false)
      throw new Error('lead surface held or hold check unavailable');
    const sent = await outward(
      async () =>
        await conversation.send(
          ferret as FerretId,
          { kind: 'warden', ...(delivery === 'live-lead' ? { delivery } : {}) },
          { message, label: 'action', ...(sendId === undefined ? {} : { sendId }) },
        ),
    );
    if (!sent.ok) throw new Error(`the message was refused: ${JSON.stringify(sent.error)}`);
    return {
      delivered:
        sent.value.fate === 'delivered' || (sent.value.fate === undefined && sent.value.disposition === 'delivered'),
      ...(sent.value.sendId === undefined ? {} : { sendId: sent.value.sendId }),
      ...(sent.value.waitReason === undefined ? {} : { waitReason: sent.value.waitReason }),
    };
  };

  // Today's `authorizeResume` under the Warden's automatic policy, checked before anything is stopped or started.
  const authorize = async (ferret: string): Promise<void> => {
    const target = await ferrets.get(ferret as FerretId);
    if (target === undefined) throw new WardenResumeRefused(`no ferret ${ferret} to resume`);
    authorizeWardenResume(target, await ferrets.list(), await hasOpenQuestion(asks, target.id));
  };

  /**
   * Resumes, and answers why its notice was not typed (nothing when it was, or there was none). A RELAUNCH (the ferret
   * was stopped) carries the message as its own turn document, whose pointer Ferrets types into the new pane, with the
   * Warden as its author (today's one resume: the message is the turn, no second send). Only a resume that relaunches
   * nothing — the ferret is running — still says the message, since nothing else would hand it over. WHICH of the two
   * happened is Ferrets' own answer (`ResumeOptions.decided`, told under that ferret's queue), never an earlier read of
   * its state: a start or stop between that read and the resume would otherwise drop the notice or type it twice.
   */
  const resumeOrThrow = async (
    ferret: string,
    message: string | undefined,
    what: string,
    origin: LaunchOrigin,
    replaceLiveTerminal = false,
  ): Promise<string | undefined> => {
    // Every resume the Warden makes is automated recovery, not a person asking: Ferrets records it as such, and the
    // turn it writes is from the Warden.
    let relaunched: boolean | undefined;
    const resumed = await outward(
      async () =>
        await ferrets.resume(ferret as FerretId, message, {
          // Who asked for this resume is the caller's to say: Ferrets fences an agent's launch out of the state home.
          origin,
          automatic: true,
          actor: 'warden',
          // A restart: the live pane is replaced by this one resume, Ferrets judging the start gate first.
          ...(replaceLiveTerminal ? { replaceLiveTerminal: true } : {}),
          decided: disposition => {
            relaunched = disposition === 'relaunching';
          },
        }),
    );
    if (!resumed.ok) {
      // Ferrets said `relaunching` only once the record was `starting`: a no AFTER that (the launch, or the pointer to
      // its turn, did not land) is not "nothing started", so it is a plain error the auto-revive counts as a revive
      // (the backoff, the hourly cap, the breaker), as today counted a relaunch whose pointer failed. Only a no before
      // the relaunch was committed is Ferrets' refusal.
      if (relaunched === true) throw new Error(`${what} relaunched the ferret, then failed: ${resumed.error.reason}`);
      throw new ResumeRefused(`${what} refused: ${resumed.error.reason}`);
    }
    // Ferrets that cannot say what it did (a port without `decided`) is read as a relaunch: the notice is then not typed
    // a second time, and a running ferret's notice goes undelivered rather than twice.
    if (message === undefined || relaunched !== false) return undefined;
    // The ferret is running: the resume is DONE whatever happens to its notice. A notice that cannot be typed is
    // journalled apart, never turned into a refusal: a refused revive is not recorded, so the limits that count
    // revives would never see this one.
    try {
      await say(ferret, message);
      return undefined;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      host.noticeUndelivered?.(ferret, reason);
      return reason;
    }
  };

  const remedies: WardenRemedyPort = {
    handle: async id => await host.launchKey(id),
    nudgeStatus: async (id, sendId) =>
      nudgeStatusOf(await conversation.sendRecord(id as FerretId, sendId).catch(() => undefined), host.nowMs()),
    nudge: async (ferret, message, delivery) =>
      await act(ferret, 'nudge', async () => {
        await say(ferret, message, delivery);
      }),
    nudgeReceipt: async (ferret, message, sendId) => {
      let receipt: NudgeReceipt = { delivered: false };
      await act(ferret, 'nudge', async () => {
        receipt = await say(ferret, message, undefined, sendId);
      });
      return receipt;
    },
    resume: async (ferret, message, origin) =>
      await act(ferret, 'resume', async () => {
        await authorize(ferret);
        await resumeOrThrow(ferret, message, 'resume', origin);
      }),
    // A restart replaces a process that only looks alive: ONE resume that replaces the live pane (`replaceLiveTerminal`).
    // Ferrets judges today's refusals first (the runtime, its login, the folder and the start gate), then stops the old
    // harness and relaunches, so a refusal leaves the stuck ferret as it was and its turn carries the message.
    restart: async (ferret, message, origin) =>
      await act(ferret, 'restart', async () => {
        await authorize(ferret);
        await resumeOrThrow(ferret, message, 'restart', origin, true);
      }),
    stop: async (ferret, reason) =>
      await act(ferret, 'stop', async () => {
        await outward(async () => await ferrets.stop(ferret as FerretId, 'polite', reason));
      }),
    // The automatic Escape is bound to the judged runner and confirmed inside its lifecycle queue.
    interrupt: async (ferret, only) => {
      try {
        const harness = await ferrets.harness?.(ferret as FerretId);
        const form = harness?.form;
        // Bound once, so the call below keeps the form as its `this` and needs no narrowing inside the gated closure.
        const keyOnly = form?.keyOnly?.bind(form);
        if (keyOnly === undefined) return { pressed: false };
        const pressed = await outward(
          async () =>
            await keyOnly('Escape', {
              launch: only.launch,
              refuseOverPrompt: true,
              confirm: async () => {
                if (!(await only.confirm()) || (await hasOpenQuestion(asks, ferret as FerretId))) return false;
                // The runner's immediate refuseOverPrompt/question reading, AFTER the slower evidence checks.
                // observe includes permission dialogs, structured questions and startup waits from the live pane.
                const seen = await harness?.observe?.().catch(() => undefined);
                return (
                  seen?.ok === true &&
                  seen.value.alive &&
                  !seen.value.dead &&
                  seen.value.activeWork &&
                  seen.value.blockingPrompt === undefined &&
                  seen.value.startupParked !== true &&
                  seen.value.compacting !== true &&
                  seen.value.typing !== true &&
                  seen.value.draft === undefined
                );
              },
            }),
        );
        if (!pressed.ok) return { pressed: false };
        acted(ferret, 'interrupt', 'done');
        return { pressed: true };
      } catch (error) {
        if (!(error instanceof OfflineRefusedError)) acted(ferret, 'interrupt', 'failed');
        throw error;
      }
    },
    // Today's remedy, through Browsers: the pane's tree is read again at this moment (through Terminals), nothing is
    // closed while a tool command runs, and only a top-level browser under THAT pane that Terminals re-proves just
    // before its signal is closed — never the ferret; every other one is left alone and reported.
    // The sweep calls this only when the owner lets the Warden close leftovers alone (`mayActAlone.closeLeftovers`).
    // Browsers off: nothing closes, and the sweep is never told of a leftover to close (`withLiveness`).
    // Recorded `done` when one closed, `failed` when every browser it proved refused the signal, and `held` when it
    // closed and refused nothing but left a browser alone because it could not prove it (`not-proved`, `invalid-pid`):
    // the owner is told. `gone` and `tool-running` alone are not ownership questions and raise nothing.
    closeLeftoverBrowsers: async ferret => {
      const browsers = host.browsers?.();
      if (browsers === undefined) return { closed: 0, leftAlone: [] };
      try {
        const result = await outward(async () => await browsers.closeLeftoverBrowsers(ferret as FerretId));
        const refused = result.leftAlone.some(browser => browser.why === 'signal-refused');
        if (result.closed > 0) acted(ferret, 'close_leftover', 'done', result.leftAlone);
        else if (refused) acted(ferret, 'close_leftover', 'failed', result.leftAlone);
        else if (leftAloneUnproved(result.leftAlone)) acted(ferret, 'close_leftover', 'held', result.leftAlone);
        return result;
      } catch (error) {
        if (!(error instanceof OfflineRefusedError)) acted(ferret, 'close_leftover', 'failed');
        throw error;
      }
    },
  };

  return {
    remedies,
    startStopped: async (ferret, message, origin) => {
      try {
        await authorize(ferret);
        let decision: 'running' | 'relaunching' | undefined;
        const result = await outward(
          async () =>
            await ferrets.resume(ferret as FerretId, message, {
              origin,
              automatic: true,
              actor: 'warden',
              decided: value => {
                decision = value;
              },
            }),
        );
        if (!result.ok)
          return { kind: result.error.code === 'failed' ? 'failed' : 'refused', reason: result.error.reason };
        if (decision === 'running') return { kind: 'running' };
        if (decision !== 'relaunching')
          return { kind: 'unknown', reason: 'the ordinary resume did not confirm its start' };
        return { kind: 'started' };
      } catch (error) {
        return {
          kind:
            error instanceof WardenResumeRefused || error instanceof OfflineRefusedError || nothingStarted(error)
              ? 'refused'
              : 'unknown',
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    },
    stopIf: async (ferret, launch, reason, confirm) => {
      try {
        await outward(
          async () =>
            await ferrets.stop(ferret as FerretId, 'polite', reason, {
              launch,
              confirm,
            }),
        );
        return 'stopped';
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if ((error as { status?: unknown } | null)?.status === 409) {
          if (code === STOP_LAUNCH_MOVED) return 'moved';
          if (code === STOP_DECLINED) return 'declined';
        }
        throw error;
      }
    },
    // Total, as the auto-revive wants it: a refusal is `{ ok: false }`, never a throw.
    resume: async (ferret, message, origin) => {
      // Fail closed: once Ferrets was asked to start the ferret, anything but its own refusal counts as a revive, so
      // the backoff, the hourly cap and the breaker apply to it. Only the guard (before the call) or a refusal
      // Ferrets answered before it committed a relaunch leaves nothing started.
      let asked = false;
      try {
        await authorize(ferret);
        asked = true;
        const unsent = await resumeOrThrow(ferret, message, 'revive', origin);
        return unsent === undefined
          ? { ok: true }
          : { ok: true, caveat: `It could not be told why: ${unsent}.`, doubt: 'not_told' as const };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // The internet was down: nothing was asked of Ferrets, so nothing is counted as a revive and nothing is marked used.
        if (error instanceof OfflineRefusedError) return { ok: false, reason, offline: true };
        if (asked && !(error instanceof ResumeRefused) && !nothingStarted(error))
          return {
            ok: true,
            caveat: `Whether it started is not known (${reason}), so this counts as a revive.`,
            doubt: 'start_unknown' as const,
          };
        return { ok: false, reason };
      }
    },
  };
}
