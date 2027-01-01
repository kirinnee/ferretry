/**
 * WHAT A LEAD IS TOLD when its ferret dies, a move is refused, or the ferret cannot move.
 *
 * The owner's words (17 Dec): "for warden, if something died or is rejected, or can't be migrated. please tell the
 * lead so it knows what it can do". So the message is never a bare "it died": it says what happened, WHY (the real
 * sentence the Warden already holds, never a generic one) and two to four options, each with the exact command.
 *
 * Three causes, one message each (`lead-teller.ts` sends it once):
 *
 * - `died`: the ferret died, and either the Warden started it again or it says why not.
 * - `move_rejected`: a move was refused or only proposed — the owner said No, the target login is not marked
 *   "Allow automatic moves", it has no fresh reading, the hourly cap, a job in the way.
 * - `cannot_move`: nowhere to go — no login with quota, a login that ended, a resume or a move Ferrets refused.
 *
 * Every command offered is one the CLI declares ({@link LEAD_COMMAND_VERBS}; a test reads them back from the manifests).
 * A time is offered only when a reading gave one, and is always Pacific.
 *
 * Pure: no IO, no clock, no globals.
 */

import { STOP_STEP_MS, stopMinutes } from '../../contract/stops.ts';
import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { fitOwnerNotice, type OwnerNoticeText } from './owner-notice.ts';
import { instantMs, pacificOf } from './time.ts';

/** The ferret a message is about: the id a command takes and the name its lead knows it by. */
export interface LeadFerret {
  readonly id: string;
  readonly name: string;
}

/** Why a dead ferret was not started again. Each is a sentence the Warden already holds. */
export type LeftWhy =
  | { readonly code: 'stopped' }
  | { readonly code: 'hourly_cap'; readonly times: number; readonly cap: number; readonly restart?: true }
  | { readonly code: 'breaker_open'; readonly until?: string }
  | { readonly code: 'cooldown' }
  | { readonly code: 'too_old' }
  | { readonly code: 'held_too_long' }
  | { readonly code: 'machine_busy' }
  | { readonly code: 'internet_down' }
  | { readonly code: 'parent_stopped' }
  | { readonly code: 'crash_repeat' }
  | { readonly code: 'lease_held' }
  | { readonly code: 'switched_off' }
  | { readonly code: 'revive_off' }
  | { readonly code: 'resume_not_allowed' }
  | { readonly code: 'refused'; readonly reason: string };

/** Why a move was refused or only proposed. */
type MoveRejectedWhy =
  | { readonly code: 'owner_declined' }
  /** `asked`: both logins have the switch on, and the Warden asks all the same (`askedWhy`). */
  | { readonly code: 'not_allowed'; readonly asked?: 'hour' | 'address' }
  | { readonly code: 'investigation' }
  | { readonly code: 'no_fresh_reading'; readonly reading: string }
  | { readonly code: 'cap'; readonly moves: number; readonly max: number }
  /** `approved`: the owner's approval was being carried out (it stays open and needs a new click), not a scheduled move. */
  /** `waitedMinutes`: how long the Warden gave them to end by themselves first (a scheduled move only; an approval cannot wait). */
  | { readonly code: 'jobs'; readonly jobs: string; readonly approved?: true; readonly waitedMinutes?: number }
  | { readonly code: 'survivors'; readonly jobs: string }
  | { readonly code: 'refused'; readonly reason: string; readonly approved?: true }
  | { readonly code: 'proposal_refused'; readonly reason: string };

/** Why a ferret cannot be moved. */
type CannotMoveWhy =
  | { readonly code: 'no_login'; readonly tried: string }
  | {
      readonly code: 'parked';
      readonly words: string;
      readonly login?: string;
      readonly resumesItself?: boolean;
    }
  | { readonly code: 'resume_refused'; readonly reason: string }
  | {
      readonly code: 'move_refused';
      readonly to: string;
      readonly reason: string;
      readonly never?: true;
      /** The move LANDED on `to` and failed after it: its new program `ended` at its start, or the ferret stands there `unfed` (not handed its turn). */
      readonly landed?: 'ended' | 'unfed';
    }
  | { readonly code: 'unexpected'; readonly reason: string };

/** One cause and the facts that make its message. */
export type LeadCause =
  | {
      readonly kind: 'tool_loop';
      readonly episode: string;
      readonly step: string;
      readonly count: number;
      readonly since: string;
    }
  | {
      readonly kind: 'died';
      /** The ferret's predicate: "died because the agent crashed (exit 2)", "was stopped and is not running". */
      readonly dying: string;
      readonly diedAt?: string;
      /** Its cause record holds no stop for this death, so nobody asked for it: the Warden treats it as a crash (lifecycle case 15). */
      readonly unrecorded?: true;
      /**
       * What the Warden does NOT know about the start (kept apart from `outcome`, which is what is saved and keyed): `start_unknown` — it asked for a
       * start and cannot say whether the ferret began; `not_told` — it runs, but the message that says why never reached it.
       */
      readonly doubt?: 'start_unknown' | 'not_told';
      readonly outcome: { readonly status: 'revived' } | { readonly status: 'left'; readonly why: LeftWhy };
    }
  | {
      readonly kind: 'move_rejected';
      readonly from: string;
      /** The login it would have gone to; absent when the refusal came before any login was chosen (the hourly cap). */
      readonly to?: string;
      /** The trigger's own sentence ("claude-a hit its usage limit"). */
      readonly because: string;
      readonly why: MoveRejectedWhy;
      /** When the limit it sits on resets (epoch ms), only when a reading gave one. */
      readonly resetAt?: number;
      /** Whether the Warden will resume it by itself at that reset. */
      readonly resumesItself?: boolean;
    }
  | {
      readonly kind: 'cannot_move';
      readonly from: string;
      readonly because: string;
      readonly why: CannotMoveWhy;
      readonly resetAt?: number;
      readonly resumesItself?: boolean;
    }
  | {
      /** It WAS moved, and jobs of its own were stopped for it: the one good news a lead is told, because what it waits for may be gone. */
      readonly kind: 'moved';
      readonly from: string;
      readonly to: string;
      readonly because: string;
      /** Pids and programs, never a command line (it can hold a secret). */
      readonly jobs: string;
    }
  | {
      /** The stuck ladder's end: the ferret answered neither a nudge nor an interrupt. `stopped`: the Warden stopped it. */
      readonly kind: 'unanswered';
      readonly stopped: boolean;
      readonly stopUnknown?: true;
      readonly stopWhy?: string;
      /** Escape could not be confirmed pressed (twice), so the ladder went no further: the Warden did NOT stop it. */
      readonly unconfirmed?: true;
      /** Escape was pressed but the words telling it to resume never reached it, so the Warden did NOT stop it. */
      readonly wordsUndelivered?: true;
      readonly nudgeUnproven?: true;
      /** The sweep saw it hang and the stuck ladder has not touched it (it may not, or it was refused). */
      readonly untouched?: true;
      /** With `untouched`: how it hangs, where it is not simply frozen, and what was seen of it (since when, what stands still). */
      readonly hangs?: 'command' | 'thinking';
      readonly seen?: string;
      /** The guarded restart stopped without a new launch, or its effect could not be established. */
      readonly restart?: 'stopped' | 'unknown' | 'refused';
      readonly restartWhy?: string;
      readonly loop?: true;
    }
  | {
      /** The done check: the ferret finished (its task says so) and idled, did not answer "are you done?"; the Warden stopped it. */
      readonly kind: 'finished';
      /** The task or PR fact that showed it done, as a clause ("its PR #12 is merged"). */
      readonly fact: string;
      /** It ended while the Warden was stopping it, and whose end it was is not known: the Warden does not claim it. */
      readonly unproven?: true;
    }
  | {
      /** A permission prompt of an autonomous ferret that has stood and that the Warden cannot answer (no pane text: fixed words). */
      readonly kind: 'prompt_stuck';
      readonly why: { readonly code: 'standing' };
    }
  | {
      /** The stop check's end (piece 32): a ferret was stopped and was still running after the grace, and the Warden's one more stop did not happen or did not take. */
      readonly kind: 'stop_unfinished';
      readonly why: StopUnfinishedWhy;
    }
  | {
      /** The started check (piece 24): the ferret has been `starting` far past a normal start. Lead-only; the Warden acted on nothing. */
      readonly kind: 'slow_start';
      readonly startingMin: number;
      /** The ISO instant the check looked: the report is dated, because a lead may read it long after. */
      readonly asOf: string;
    }
  | {
      /** CI waits (piece 33): a check that hung, or a base that is broken. Lead-only: never put on the owner's list. */
      readonly kind: 'ci_wait';
      readonly why: CiWaitWhy;
    }
  | {
      /**
       * Usage stopped ferrets this lead started at their login's hard spend limit. Lead-only: the owner has Usage's own notice.
       * One cause per lead per login per period; `ferrets` are the ones of THIS lead.
       */
      readonly kind: 'spend_cap';
      readonly login: string;
      readonly period: 'daily' | 'weekly';
      /** The limit and the reset in Usage's words (the reset in the owner's zone). */
      readonly limit: string;
      readonly resets: string;
      readonly ferrets: readonly LeadFerret[];
    };

/** What a lead is told about CI: one check past twice its usual time, or one check that fails on many pull requests and on the base. */
type CiWaitWhy =
  | {
      readonly code: 'hung';
      readonly check: string;
      readonly pr: string;
      readonly runMin: number;
      readonly usualMin: number;
    }
  | {
      readonly code: 'base_broken';
      readonly check: string;
      readonly repo: string;
      readonly base: string;
      /** When GitHub says the check failed on the base (an instant). */
      readonly since: string;
    };

/**
 * Why the stop check left a survivor running: someone holds its screen, its second stop did not take, or it was marked
 * stopped while its pane still ran (`ended`: it was gone when the check looked again).
 */
type StopUnfinishedWhy =
  | { readonly code: 'held'; readonly reason: string }
  | { readonly code: 'failed'; readonly reason: string }
  | { readonly code: 'survived'; readonly reason: string; readonly ended: boolean };

export type LeadCauseKind = LeadCause['kind'];

/** The part of a cause that tells one occurrence from another: what a cause key is made unique by. */
export const causeDetail = (cause: LeadCause): unknown => {
  switch (cause.kind) {
    case 'tool_loop':
      return cause.episode;
    case 'died':
      return cause.outcome;
    case 'unanswered':
      return cause.stopped;
    case 'finished':
      return cause.fact;
    case 'moved':
      return cause.jobs;
    case 'slow_start':
      return cause.startingMin;
    case 'move_rejected':
    case 'cannot_move':
    case 'stop_unfinished':
    case 'ci_wait':
      return cause.why;
    case 'spend_cap':
      return cause.resets;
  }
};

/** One thing the lead may do: what it is, and the command(s) that do it (none: a wait or a decision). */
interface LeadOption {
  readonly label: string;
  readonly commands: readonly string[];
  /** A line that says what to wait for and has no command of its own: its words already say "wait", so it does not end in "just wait". */
  readonly asks?: true;
  /** What the OWNER reads instead, when no lead can take the report (the same options then go to a person, who is the one to run it). */
  readonly forOwner?: { readonly label: string; readonly commands: readonly string[] };
}

export interface LeadReport {
  readonly kind: LeadCauseKind;
  readonly ferret: LeadFerret;
  readonly happened: string;
  readonly why: string;
  /** The one plain first line of the OWNER's notice, when the lead's `happened` is too long or too much ours to open it. */
  readonly ownerLine?: string;
  /** Words that came from GitHub (a check's or a branch's name): quoted on a line of their own, never part of the Warden's sentences. */
  readonly fromGithub?: string;
  readonly options: readonly LeadOption[];
  /** The ferret still hangs, so the lead has to do something: having the notice is no answer. */
  readonly needsAct?: true;
}

/** The CLI verbs the options name (`fy <verb>`); a test proves each is declared where the CLI declares verbs. */
export const LEAD_COMMAND_VERBS = [
  'resume <id>',
  'ferret move <id>',
  'stop [ferret]',
  'send',
  'recommend',
  'login signin',
  'login ls',
] as const;

const resume = (ferret: LeadFerret): string => `fy resume ${ferret.id}`;
const moveTo = (ferret: LeadFerret, runtime: string): string => `fy ferret move ${ferret.id} -a ${runtime}`;
const stop = (ferret: LeadFerret): string => `fy stop ${ferret.id}`;
const RECOMMEND = 'fy recommend';

const when = (at: string | undefined): string | undefined => {
  const ms = instantMs(at);
  return ms === undefined ? undefined : pacificOf(ms);
};

const refusal = (why: LeftWhy): string => {
  switch (why.code) {
    case 'stopped':
      return 'It was stopped on purpose (a person or a stop command), not by a crash, and the Warden never undoes a stop.';
    case 'hourly_cap':
      if (why.restart === true)
        return `The computer restarted, and the Warden had already started it again after a restart ${why.times} times in the last hour; it does that at most ${why.cap} times an hour, so a ferret that takes the computer down cannot loop.`;
      return `It was already started again ${why.times} times in the last hour; the Warden starts one ferret at most ${why.cap} times an hour so a crash cannot become a loop.`;
    case 'breaker_open': {
      const until = when(why.until);
      return `Auto-revive is paused because ferrets it started kept dying${until === undefined ? '' : `, until ${until}`}.`;
    }
    case 'cooldown':
      return 'It was started again a moment ago, and the Warden waits before it starts the same ferret twice.';
    case 'too_old':
      return 'It died too long ago for the Warden to treat it as this crash.';
    case 'held_too_long':
      return 'The computer stayed too busy to start it for two hours, so the Warden left it.';
    case 'machine_busy':
      return 'The computer is busy, so it waits; the Warden starts it by itself when the computer is less busy.';
    case 'internet_down':
      return 'The internet is down, so it waits; the Warden starts it by itself when the internet is back.';
    case 'parent_stopped':
      return 'A ferret above it was stopped (or is gone), so a helper is not started again under it.';
    case 'crash_repeat':
      return 'It crashed by itself after an earlier revive, and the Warden starts a self-crash again only once.';
    case 'lease_held':
      return 'Another writer holds its conversation (`fy history claim` was refused), so starting it would write into one conversation twice.';
    case 'switched_off':
      return "This machine's Auto-resume after restart is switched off (or could not be read), so the Warden starts nothing by itself.";
    case 'revive_off':
      return 'Auto-revive is turned off in warden.yaml (revive.enabled).';
    case 'resume_not_allowed':
      return 'warden.yaml does not let the Warden resume a ferret by itself (mayActAlone.resume).';
    case 'refused':
      return `Starting it again was refused: ${why.reason}.`;
  }
};

/** The "pick a login, then move" option, written for this ferret. */
const MOVE_TO_ANOTHER_FOR = (ferret: LeadFerret): LeadOption => ({
  label: 'Pick a login that has room, then move it there',
  commands: [RECOMMEND, moveTo(ferret, '<runtime>')],
});

function diedReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'died' }>): LeadReport {
  const at = when(cause.diedAt);
  const dying = `${cause.dying}${at === undefined ? '' : ` at ${at}`}${cause.unrecorded === true ? '. No stop was recorded for it, so nobody asked for this and the Warden treats it as a crash' : ''}`;
  if (cause.outcome.status === 'revived' && cause.doubt === 'start_unknown')
    return {
      kind: 'died',
      ferret,
      ownerLine: 'It may still be stopped. Have a look at it.',
      happened: `${ferret.name} ${dying}. The Warden tried to start it again; whether it runs is not known.`,
      why: 'Auto-revive asked for the start, but Ferrets did not confirm that the ferret began.',
      options: [
        { label: 'Look at it, and leave it if it runs', commands: [] },
        { label: 'Start it again yourself if it does not run', commands: [resume(ferret)] },
      ],
    };
  if (cause.outcome.status === 'revived' && cause.doubt === 'not_told')
    return {
      kind: 'died',
      ferret,
      ownerLine: 'It runs again, but the Warden could not tell it why. Send it a message if needed.',
      happened: `${ferret.name} ${dying}. The Warden has started it again, but could not confirm that it told it why.`,
      why: 'Auto-revive started the ferret, but the message that says why it was started again could not be confirmed delivered.',
      options: [
        { label: 'Send it a message if it needs to know why', commands: [] },
        { label: 'Stop it if it should not run', commands: [stop(ferret)] },
      ],
    };
  if (cause.outcome.status === 'revived')
    return {
      kind: 'died',
      ferret,
      ownerLine: 'It runs again. Nothing to do.',
      happened: `${ferret.name} ${dying}. The Warden has started it again.`,
      why: 'Auto-revive brings back a ferret that died by itself: it resumed the conversation as it was and told the ferret why it was started again.',
      options: [
        { label: 'Leave it: it is running again and carries on from where it stopped', commands: [] },
        { label: 'Stop it if it should not run', commands: [stop(ferret)] },
      ],
    };
  const { why } = cause.outcome;
  if (why.code === 'machine_busy' || why.code === 'internet_down') {
    const reason = why.code === 'machine_busy' ? 'the computer is busy' : 'the internet is down';
    return {
      kind: 'died',
      ferret,
      ownerLine: `It waits because ${reason}. It starts by itself.`,
      happened: `${ferret.name} ${dying}. It waits because ${reason} and starts by itself.`,
      why: refusal(why),
      options: [
        {
          label: `Leave it: it starts by itself when ${why.code === 'machine_busy' ? 'the computer is less busy' : 'the internet is back'}`,
          commands: [],
        },
        { label: 'Start it now yourself', commands: [resume(ferret)] },
      ],
    };
  }
  const until = why.code === 'breaker_open' ? when(why.until) : undefined;
  const unknownStart = why.code === 'refused' && cause.doubt === 'start_unknown';
  const ownerLine = unknownStart
    ? 'It may still be stopped. Have a look at it.'
    : why.code === 'stopped'
      ? 'It was stopped on purpose. Nothing to do.'
      : why.code === 'lease_held'
        ? 'It is stopped. Start it again when the other writer is done.'
        : why.code === 'hourly_cap'
          ? 'It is stopped for now. Start it again if it is still stopped in an hour.'
          : why.code === 'breaker_open'
            ? until === undefined
              ? 'It is stopped. Restarts are paused because ferrets kept dying.'
              : `It is stopped. Start it again after ${until} if it is still stopped.`
            : 'It is stopped. Start it again if you still need it.';
  const options: LeadOption[] = unknownStart
    ? [
        { label: 'Look at it, and leave it if it runs', commands: [] },
        { label: 'Start it again yourself if it does not run', commands: [resume(ferret)] },
      ]
    : why.code === 'lease_held'
      ? [
          { label: 'Wait until that writer is done, then start it again', commands: [resume(ferret)] },
          {
            label: 'Start it on a fresh conversation (the held one is left alone)',
            commands: [`${moveTo(ferret, '<runtime>')} --conversation fresh`],
          },
        ]
      : [
          {
            label: `Start it again yourself${until === undefined ? '' : ` after ${until}`}`,
            commands: [resume(ferret)],
          },
          MOVE_TO_ANOTHER_FOR(ferret),
        ];
  if (!unknownStart) options.push({ label: 'Leave it stopped if its work is done', commands: [] });
  return {
    kind: 'died',
    ferret,
    ownerLine,
    happened: unknownStart
      ? `${ferret.name} ${dying}. The Warden does not know whether it started it again.`
      : `${ferret.name} ${dying}. The Warden did not start it again.`,
    why: unknownStart ? `${why.reason}.` : refusal(why),
    options,
  };
}

/** The wait for a limit's reset: only said when a reading has the reset, and only promised when the Warden will do it. */
function resetOption(
  ferret: LeadFerret,
  from: string,
  resetAt: number | undefined,
  resumesItself: boolean | undefined,
): readonly LeadOption[] {
  if (resetAt === undefined) return [];
  const time = pacificOf(resetAt);
  return resumesItself === true
    ? [{ label: `Wait until ${time}, when ${from}'s limit resets: the Warden resumes it by itself`, commands: [] }]
    : [{ label: `Wait until ${time}, when ${from}'s limit resets, then resume it`, commands: [resume(ferret)] }];
}

const moveRejectedWhy = (cause: Extract<LeadCause, { kind: 'move_rejected' }>): string => {
  const { why, from } = cause;
  const to = cause.to ?? 'another login';
  switch (why.code) {
    case 'owner_declined':
      return `The owner said No to moving it from ${from} to ${to}, so the Warden will not move it off ${from} by itself again while this limit lasts.`;
    case 'investigation':
      return 'Investigation moves always need the owner’s approval, even between logins marked allowed; the Warden asked the owner instead of moving it.';
    case 'not_allowed':
      if (why.asked === 'hour')
        return `automatic moves between ${from} and ${to} have not begun yet (they begin one hour after the notice about them), so the Warden asked the owner to approve the move; without an answer it decides by itself then.`;
      if (why.asked === 'address')
        return `${from} and ${to} go to different addresses, so the Warden asked the owner to approve the move instead of making it.`;
      return `${from} and ${to} do not both have "Allow automatic moves" on, so the Warden asked the owner to approve the move instead of making it.`;
    case 'no_fresh_reading':
      return `${to} has ${why.reading}, so it is not known to have room; the Warden asked the owner to approve the move instead of making it by itself.`;
    case 'cap':
      return `It was already moved ${why.moves === 1 ? 'once' : `${why.moves} times`} in the last hour, the most the Warden settings allow (${why.max} an hour).`;
    case 'jobs':
      return why.approved === true
        ? `Its background jobs are still running (${why.jobs}). A move the owner approves stops no job, so approving it did not move it: the owner must approve again once they have ended.`
        : `Its background jobs are still running (${why.jobs})${why.waitedMinutes === undefined ? '' : ` after the Warden waited ${why.waitedMinutes} minutes for them to end`}. The Warden could not stop them or may not, so it left it where it is and will check again.`;
    case 'survivors':
      return `These background jobs were still running after the Warden stopped them: ${why.jobs}.`;
    case 'proposal_refused':
      return `The Warden could not ask the owner to approve the move: ${why.reason}.`;
    case 'refused':
      return why.approved === true
        ? `Approving it did not move it: ${why.reason}.`
        : `The Warden did not move it: ${why.reason}.`;
  }
};

function moveRejectedReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'move_rejected' }>): LeadReport {
  const { from, because, why } = cause;
  const waiting = why.code === 'not_allowed' || why.code === 'no_fresh_reading' || why.code === 'investigation';
  const options: LeadOption[] = [
    ...(waiting
      ? [
          {
            label: `Wait for the owner: the Warden asked "Move ${ferret.name} to ${cause.to ?? 'another login'}?"; only their approval permits that move`,
            commands: [],
          },
        ]
      : []),
    waiting || why.code === 'owner_declined'
      ? {
          label:
            why.code === 'owner_declined'
              ? 'Ask the owner before choosing a different login (the rejected login stays excluded)'
              : 'Check available logins; wait for the owner to approve before moving it',
          commands: [RECOMMEND],
        }
      : cause.to === undefined
        ? MOVE_TO_ANOTHER_FOR(ferret)
        : { label: `Move it to ${cause.to} yourself now`, commands: [moveTo(ferret, cause.to)] },
    ...resetOption(ferret, from, cause.resetAt, cause.resumesItself),
    { label: 'Stop it', commands: [stop(ferret)] },
  ];
  return {
    kind: 'move_rejected',
    ferret,
    happened: `${ferret.name} was not moved ${cause.to === undefined ? 'off' : 'from'} ${from}${cause.to === undefined ? '' : ` to ${cause.to}`}, although ${because}.`,
    why: moveRejectedWhy(cause),
    options: options.slice(0, 4),
  };
}

function cannotMoveReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'cannot_move' }>): LeadReport {
  const { from, because, why } = cause;
  const reset = resetOption(ferret, from, cause.resetAt, cause.resumesItself);
  const stopIt: LeadOption = { label: 'Stop it', commands: [stop(ferret)] };
  switch (why.code) {
    case 'no_login':
      return {
        kind: 'cannot_move',
        ferret,
        happened: `${ferret.name} cannot be moved off ${from}: no login can take it.`,
        why: `${because}, and no login could take it. ${why.tried}`,
        options: [...reset, MOVE_TO_ANOTHER_FOR(ferret), stopIt],
      };
    case 'parked':
      return {
        kind: 'cannot_move',
        ferret,
        happened: `${ferret.name} cannot be moved off ${from}: its login ended and no other login can take it.`,
        why: `${because}, and ${why.words}`,
        options: [
          {
            // Two readers. The lead is a FERRET: the sign-in is a person's alone (a ferret that runs it is refused), and an autonomous lead asks the
            // owner nothing (Logins raises its own item for a login that ended). When no lead can take the report the same options go to the OWNER,
            // who is the person to sign it in, with the command.
            label: `Wait: only the owner can sign ${why.login ?? from} in again, and Ferretry has put that on their agenda. Do not ask them yourself${why.resumesItself === true ? ': the Warden resumes it by itself once it is signed in' : ''}`,
            commands: why.login === undefined ? ['fy login ls'] : [],
            ...(why.login === undefined ? {} : { asks: true as const }),
            forOwner: {
              label: `Sign ${why.login ?? from} in again${why.resumesItself === true ? ': the Warden resumes it by itself once it is signed in' : ''}`,
              commands: [why.login === undefined ? 'fy login ls' : `fy login signin ${why.login}`],
            },
          },
          MOVE_TO_ANOTHER_FOR(ferret),
          stopIt,
        ],
      };
    case 'resume_refused':
      return {
        kind: 'cannot_move',
        ferret,
        happened: `${ferret.name} did not start again after ${because}.`,
        why: `Ferrets refused the resume: ${why.reason}.`,
        options: [
          { label: 'Start it yourself once that is dealt with', commands: [resume(ferret)] },
          MOVE_TO_ANOTHER_FOR(ferret),
          stopIt,
        ],
      };
    case 'move_refused':
      // A conversation that can never be resumed on another login: the same move is refused again, so no command for it, and the
      // way out is a new conversation (the reason, whole, says why).
      if (why.never === true)
        return {
          kind: 'cannot_move',
          ferret,
          happened: `${ferret.name} stays on ${from}: it cannot move to another login, although ${because}.`,
          why: `The move was refused, and trying it again is refused again: ${why.reason}`,
          options: [
            {
              label: 'Start a new conversation on another login to go on now (this one cannot be moved)',
              commands: [],
            },
            ...reset,
            stopIt,
          ],
        };
      // The move LANDED: the ferret stands on `to` now, not on `from`. Never the command that moves it to that login, never the reset of
      // the login it left.
      if (why.landed === 'ended')
        return {
          kind: 'cannot_move',
          ferret,
          happened: `${ferret.name} was moved from ${from} to ${why.to} and ended at its start there.`,
          // The reason of the refusal ("stop and resume it to hand it a turn again") is left out: a resume starts it on the very login
          // that does not start. The letter says all without it.
          why: `${because}. The Warden sends nobody to ${why.to} for an hour.`,
          options: [MOVE_TO_ANOTHER_FOR(ferret), stopIt],
        };
      if (why.landed === 'unfed')
        return {
          kind: 'cannot_move',
          ferret,
          happened: `${ferret.name} was moved to ${why.to} and was not handed its turn.`,
          why: `It was moved from ${from} because ${because}. ${why.reason}`,
          options: [
            { label: 'Send it a word, so that it goes on', commands: [`fy send ${ferret.id} "go on"`] },
            stopIt,
          ],
        };
      return {
        kind: 'cannot_move',
        ferret,
        happened: `${ferret.name} could not be moved from ${from} to ${why.to}, although ${because}.`,
        why: `The move was tried and refused: ${why.reason}.`,
        options: [
          { label: `Try the move again once that is dealt with`, commands: [moveTo(ferret, why.to)] },
          ...reset,
          stopIt,
        ],
      };
    case 'unexpected':
      return {
        kind: 'cannot_move',
        ferret,
        happened: `${ferret.name} was not moved off ${from}, although ${because}.`,
        why: `The Warden could not move it: ${why.reason}.`,
        options: [...reset, MOVE_TO_ANOTHER_FOR(ferret), stopIt],
      };
  }
}

/** Leaving it is an act too when the lead says it to the ferret: that is what the program can see. The owner has nothing to say to it. */
const LEAVE_IT_RUNNING = (ferret: LeadFerret): LeadOption => {
  const label = 'Leave it running if it is doing slow work you know about';
  return {
    label: `${label}, and tell it so`,
    commands: [`fy send ${ferret.id} "take your time"`],
    forOwner: { label, commands: [] },
  };
};

/** Whether the news is the Warden's own stop or restart of a ferret that hung, and not that it still hangs. */
export const tellsOfStop = (cause: LeadCause): boolean =>
  cause.kind === 'unanswered' &&
  (cause.stopped || cause.stopUnknown === true || (cause.restart !== undefined && cause.restart !== 'refused'));

const HANGS_HOW = {
  frozen: 'does not answer',
  // True for a command it waits for and for one it left in the background beside a thought that hangs: nobody can tell the two apart from outside.
  command: 'has written nothing for a long while, and a command it started is still running',
  thinking: 'has been thinking for a long while and writes nothing',
} as const;

function unansweredReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'unanswered' }>): LeadReport {
  if (cause.stopUnknown === true)
    return {
      kind: 'unanswered',
      ferret,
      happened: `The result of the Warden's stop of ${ferret.name} is unknown. The Warden will not claim it stopped.`,
      why: cause.stopWhy ?? 'Its stopped state and the Warden cause could not both be confirmed.',
      options: [{ label: 'Look at its state before choosing another recovery', commands: [] }],
    };
  if (cause.nudgeUnproven === true)
    return {
      kind: 'unanswered',
      ferret,
      happened: `${ferret.name}'s recovery note could not be proved delivered. The Warden did not interrupt or stop it.`,
      why: 'Without the note in its transcript, no further loop recovery is allowed for this episode.',
      options: [{ label: 'Look at its transcript before choosing a recovery', commands: [] }],
    };
  if (cause.restart !== undefined)
    return {
      kind: 'unanswered',
      ferret,
      happened:
        cause.restart === 'refused'
          ? `The Warden did not restart ${ferret.name}: it was not safe to do so.`
          : cause.restart === 'stopped'
            ? `${ferret.name} stopped during a restart, but could not be started again.`
            : `The result of ${ferret.name}'s guarded restart is unknown. The Warden will not repeat it.`,
      why: cause.restartWhy ?? 'The recovery result could not be proved. The episode rests for a person to inspect it.',
      options: [
        ...(cause.restart === 'stopped' ? [{ label: 'Start it again yourself', commands: [resume(ferret)] }] : []),
        { label: 'Look at it before choosing another recovery', commands: [] },
      ],
    };
  if (cause.untouched === true)
    return {
      kind: 'unanswered',
      ferret,
      happened: `${ferret.name} ${HANGS_HOW[cause.hangs ?? 'frozen']}. The Warden did nothing to it.`,
      why:
        cause.seen === undefined
          ? 'It is in the middle of a turn and has shown no output, token or command progress for a long while.'
          : `Seen: ${cause.seen}.`,
      options: [
        { label: 'Look at it, and stop it if it is stuck', commands: [stop(ferret)] },
        LEAVE_IT_RUNNING(ferret),
      ],
    };
  const silence =
    'It showed no output, token or command progress after the Warden messaged it, and none for five minutes after the Warden pressed Escape and told it to resume or retry its last step.';
  if (cause.unconfirmed === true)
    return {
      kind: 'unanswered',
      ferret,
      happened: `${ferret.name} does not answer, and the Warden could not press Escape for it. The Warden did not stop it.`,
      why: 'It showed no output, token or command progress after the Warden messaged it, but Escape could not be confirmed pressed, so nothing further was done to it.',
      options: [
        { label: 'Look at it, and stop it if it is stuck', commands: [stop(ferret)] },
        LEAVE_IT_RUNNING(ferret),
      ],
    };
  if (cause.wordsUndelivered === true)
    return {
      kind: 'unanswered',
      ferret,
      happened: `${ferret.name} does not answer. The Warden pressed Escape, but its words to resume never reached it. The Warden did not stop it.`,
      why: 'It showed no output, token or command progress after the Warden messaged it. Escape was pressed, but the message that tells it to resume could not be confirmed delivered, so it was given no fair chance to answer and nothing further was done to it.',
      options: [
        { label: 'Look at it, and stop it if it is stuck', commands: [stop(ferret)] },
        LEAVE_IT_RUNNING(ferret),
      ],
    };
  return cause.stopped
    ? {
        kind: 'unanswered',
        ferret,
        happened: `${ferret.name} does not answer, so the Warden stopped it.`,
        why: silence,
        options: [
          { label: 'Start it again yourself', commands: [resume(ferret)] },
          MOVE_TO_ANOTHER_FOR(ferret),
          { label: 'Leave it stopped if its work is done', commands: [] },
        ],
      }
    : {
        kind: 'unanswered',
        ferret,
        happened: `${ferret.name} does not answer. The Warden did not stop it.`,
        why: `${silence} warden.yaml does not let the Warden stop a ferret by itself (mayActAlone.kill).`,
        options: [{ label: 'Stop it', commands: [stop(ferret)] }, LEAVE_IT_RUNNING(ferret)],
      };
}

/** The done check's message: a finished ferret was stopped, and its work is saved. */
function finishedReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'finished' }>): LeadReport {
  return {
    kind: 'finished',
    ferret,
    happened:
      cause.unproven === true
        ? `${ferret.name} looked done (${cause.fact}) and has ended; its work is saved. Warden was about to stop it, and cannot tell whether it did.`
        : `${ferret.name} looked done (${cause.fact}) and is stopped; its work is saved.`,
    why: 'It sat idle at its prompt, and did not answer "Are you done?" in time (5 minutes for a reviewer, 10 for any other ferret). Its session and work folder are untouched.',
    options: [
      { label: 'Start it again if you need more from it', commands: [resume(ferret)] },
      { label: 'Nothing else is needed if its work is done', commands: [] },
    ],
  };
}

/** The ferret works on another login, and jobs it had started were stopped for that. */
function movedReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'moved' }>): LeadReport {
  return {
    kind: 'moved',
    ferret,
    happened: `${ferret.name} was moved from ${cause.from} to ${cause.to}. Its background jobs were stopped for that: ${cause.jobs}.`,
    why: `${cause.because}, and the jobs did not end by themselves in time. A job started with fy job run is kept through a move.`,
    options: [{ label: 'Nothing is needed: it was told how to start each one again', commands: [] }],
  };
}

function promptStuckReport(ferret: LeadFerret): LeadReport {
  return {
    kind: 'prompt_stuck',
    ferret,
    happened: `${ferret.name} has sat on a permission prompt for a while, and the Warden cannot answer it.`,
    why: 'The Warden says Yes to a plain read-only shell command and declines the rest. This prompt is one it cannot answer: a tool it does not handle, a screen it could not read, a hold on its screen that lasts (someone has it open), or a key that did not land after three tries. Nothing was put on the list of the person who owns the work.',
    options: [
      { label: 'Open its terminal and answer the prompt, or tell it to send a plain command instead', commands: [] },
      { label: 'Stop it if it is stuck for good', commands: [stop(ferret)] },
    ],
  };
}

/**
 * A name GitHub gave, made safe to quote: control and formatting characters stripped, at most 80 characters, in quotes.
 * A check or branch name is written by whoever wrote the workflow, so it is never read as the Warden's own words.
 */
export const githubText = (text: string): string =>
  JSON.stringify([...text.replaceAll(/[\p{Cc}\p{Cf}]/gu, '')].slice(0, 80).join('').trim());

function ciWaitReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'ci_wait' }>): LeadReport {
  const { why } = cause;
  if (why.code === 'hung')
    return {
      kind: 'ci_wait',
      ferret,
      happened: `A check on ${why.pr} (${ferret.name}) hung: it has run ${why.runMin} min, twice its usual ${why.usualMin} min.`,
      why: 'The Warden compares a running check with the median of the last successful runs of the same check in this repository, and tells the lead at twice that. It stopped and re-ran nothing.',
      fromGithub: `check ${githubText(why.check)}`,
      options: [
        { label: 'Look at the check, and re-run it if it is stuck; leave it if the job is only slow', commands: [] },
      ],
    };
  const since = when(why.since);
  return {
    kind: 'ci_wait',
    ferret,
    happened: `The base of ${why.repo} looks broken by a failing check${since === undefined ? '' : ` since ${since}`}.`,
    why: 'The same check fails on the base itself and on several open pull requests. The Warden holds nothing back and gives no advice about them.',
    fromGithub: `check ${githubText(why.check)} on base ${githubText(why.base)}`,
    options: [{ label: 'Look at the check on the base', commands: [] }],
  };
}

function spendCapReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'spend_cap' }>): LeadReport {
  const names = cause.ferrets.map(each => `${each.name} (${each.id})`).join(', ');
  return {
    kind: 'spend_cap',
    ferret,
    happened: `Login "${cause.login}" reached its ${cause.limit} ${cause.period} spend limit, so these ferrets were stopped with their turns saved: ${names}.`,
    why: `The spend limit is the owner's setting for the login, not a crash: Ferretry stopped them and does not start or move them again by itself. The limit resets ${cause.resets}.`,
    options: [
      { label: 'Wait for the reset, then carry on where it stopped', commands: cause.ferrets.map(resume) },
      { label: 'Pick a login that has room, then move it there', commands: [RECOMMEND, moveTo(ferret, '<runtime>')] },
      { label: 'Leave it: the owner may raise the limit', commands: [] },
    ],
  };
}

function stopUnfinishedReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'stop_unfinished' }>): LeadReport {
  const { why } = cause;
  if (why.code === 'survived')
    return {
      kind: 'stop_unfinished',
      ferret,
      happened: `${ferret.name} was marked stopped, but it was still running: ${why.reason}.`,
      why: why.ended
        ? 'The Warden asked for the stop once more, and the ferret has ended since. It says this once.'
        : 'The Warden asked for the stop once more and it still runs. It never signals a process itself and tries no third time.',
      options: why.ended
        ? []
        : [
            { label: 'Stop it yourself, and look at its pane if that fails', commands: [stop(ferret)] },
            { label: 'Leave it running if it is still wanted', commands: [] },
          ],
    };
  return why.code === 'held'
    ? {
        kind: 'stop_unfinished',
        ferret,
        happened: `${ferret.name} was stopped but is still running. The Warden did not stop it again.`,
        why: `Someone is using its screen (${why.reason}), and the Warden never stops a ferret a person holds.`,
        options: [
          { label: 'Stop it once the screen is free', commands: [stop(ferret)] },
          { label: 'Leave it running if it is still wanted', commands: [] },
        ],
      }
    : {
        kind: 'stop_unfinished',
        ferret,
        happened: `${ferret.name} was stopped but is still running, and the Warden's second stop did not end it.`,
        why: `The Warden checked after its stop and stopped it once more; that did not take: ${why.reason}. It tries no third time.`,
        options: [
          { label: 'Stop it yourself, and look at its pane if that fails', commands: [stop(ferret)] },
          { label: 'Leave it running if it is still wanted', commands: [] },
        ],
      };
}

function slowStartReport(ferret: LeadFerret, cause: Extract<LeadCause, { kind: 'slow_start' }>): LeadReport {
  return {
    kind: 'slow_start',
    ferret,
    happened: `${ferret.name} had been starting for ${cause.startingMin} min and was not ready as of ${when(cause.asOf) ?? cause.asOf}.`,
    why: 'A start normally takes under two minutes; the login store or the harness may be busy or stuck. The Warden stopped and restarted nothing: a start that is only slow would run twice. It may be ready by now: look at its state first.',
    options: [
      { label: 'If it is still not ready, stop it and start it again', commands: [stop(ferret)] },
      { label: 'Leave it if it is ready now', commands: [] },
    ],
  };
}

/** The one message a cause makes: what happened, why, and what the lead can do about it. */
export function buildLeadReport(ferret: LeadFerret, cause: LeadCause): LeadReport {
  switch (cause.kind) {
    case 'tool_loop': {
      const time = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(cause.since));
      const happened = `${ferret.name} seems to repeat the same failing step: ${cause.step}, ${cause.count} times since ${time}; Warden did nothing.`;
      return { kind: cause.kind, ferret, happened, why: happened, options: [] };
    }
    case 'died':
      return diedReport(ferret, cause);
    case 'move_rejected':
      return moveRejectedReport(ferret, cause);
    case 'cannot_move':
      return cannotMoveReport(ferret, cause);
    case 'unanswered':
      return { ...unansweredReport(ferret, cause), ...(tellsOfStop(cause) ? {} : { needsAct: true as const }) };
    case 'finished':
      return finishedReport(ferret, cause);
    case 'moved':
      return movedReport(ferret, cause);
    case 'prompt_stuck':
      return promptStuckReport(ferret);
    case 'stop_unfinished':
      return stopUnfinishedReport(ferret, cause);
    case 'slow_start':
      return slowStartReport(ferret, cause);
    case 'ci_wait':
      return ciWaitReport(ferret, cause);
    case 'spend_cap':
      return spendCapReport(ferret, cause);
  }
}

const optionLine = (option: LeadOption, at: number, reader: 'lead' | 'owner'): string => {
  const { label, commands } = reader === 'owner' && option.forOwner !== undefined ? option.forOwner : option;
  if (commands.length > 0) return `${at}. ${label}: ${commands.map(command => `\`${command}\``).join(', then ')}`;
  return `${at}. ${label}${reader === 'lead' && option.asks === true ? '.' : ' (no command: just wait).'}`;
};

/**
 * One Warden message. It preserves owner decisions and approvals already mentioned, and asks for no reply.
 */
export function leadMessage(report: LeadReport): string {
  if (report.kind === 'tool_loop') return report.happened;
  return [
    `Warden notice about your ferret ${report.ferret.name} (${report.ferret.id}): ${report.happened}`,
    `Why: ${report.why}`,
    ...(report.fromGithub === undefined ? [] : [`From GitHub: ${report.fromGithub}`]),
    'What you can do:',
    ...report.options.map((option, index) => optionLine(option, index + 1, 'lead')),
    `You lead this ferret. Respect any owner decision or approval above when choosing what to do. ${
      report.needsAct === true
        ? `No reply is needed, but an act is: while it hangs and you have not stopped it, started it again or sent it anything in ${stopMinutes(STOP_STEP_MS)}, the next lead above hears it.`
        : 'No reply is needed.'
    }`,
  ].join('\n');
}

/** The closing line of an owner notice for a report nobody could receive, and the one for a lead that never read it. */
export const NO_LEAD_TAIL =
  'Nothing to answer: no live autonomous lead could receive this notice, so the Warden is telling you.';
export const UNREAD_TAIL =
  'Nothing to answer: the lead did not read its notice in 30 minutes, so the Warden is telling you.';

/** The same for a ferret that hangs, whether a lead had the word and could not help or none could be given it. */
export const NO_HELP_TAIL = `Nothing to answer: no lead has helped it in ${stopMinutes(STOP_STEP_MS)}, so the Warden is telling you.`;

/** What went wrong, as a title predicate after the ferret's name (at most 27 characters, so the title fits in 50). */
const OWNER_PREDICATE: Readonly<Record<Exclude<LeadCauseKind, 'ci_wait' | 'spend_cap'>, string>> = {
  tool_loop: 'seems stuck in a loop',
  died: 'died',
  move_rejected: 'was not moved',
  cannot_move: 'could not be moved',
  unanswered: 'does not answer',
  finished: 'looked done and stopped',
  moved: 'was moved',
  prompt_stuck: 'is waiting for permission',
  stop_unfinished: 'was stopped but still runs',
  slow_start: 'is slow to start',
};

/** The owner's title for a report of this kind: the ferret by callsign and what went wrong, never its id; a report about a login or a check names neither. */
export function ownerTitleOf(kind: LeadCauseKind, name: string | undefined): string {
  if (kind === 'ci_wait') return 'A check looks stuck';
  if (kind === 'spend_cap') return 'A login hit its spend limit';
  return `${ferretInTitle(name)} ${OWNER_PREDICATE[kind]}`;
}

const leadOwnerTitle = (report: LeadReport): string => ownerTitleOf(report.kind, report.ferret.name);

/** The line that opens the options in an owner notice's reason. */
const OPTIONS_MARK = 'You can:';

/**
 * A report's reason as the owner notice stored it, read back: the cause (the line just before `You can:`, which is the reason in
 * an older report too, where it was the first line), and the options without their numbers. A text that holds no options gives the
 * first line as the cause and no options.
 */
export function readOwnerReason(why: string): { readonly cause: string; readonly options: readonly string[] } {
  const lines = why.split('\n');
  const at = lines.indexOf(OPTIONS_MARK);
  if (at < 0) return { cause: lines[0] ?? '', options: [] };
  const tail = new Set([NO_LEAD_TAIL, UNREAD_TAIL, NO_HELP_TAIL]);
  const options = lines
    .slice(at + 1)
    .filter(line => !tail.has(line) && /^\d+\. /u.test(line))
    .map(line => line.replace(/^\d+\. /u, ''));
  return { cause: lines[Math.max(at - 1, 0)] ?? '', options };
}

/**
 * The same report as a quiet notice for the owner, when nobody leads the ferret: a short title, then what happened as the first line
 * of the reason (the card cuts it at a word) and the rest, one point per line, after it.
 */
export function leadOwnerNotice(report: LeadReport): OwnerNoticeText {
  const subject = leadOwnerTitle(report);
  if (report.kind === 'tool_loop') return fitOwnerNotice({ subject, why: report.happened });
  return fitOwnerNotice({
    subject,
    why: [
      ...(report.ownerLine === undefined ? [] : [report.ownerLine]),
      report.happened,
      report.why,
      'You can:',
      ...report.options.map((option, index) => optionLine(option, index + 1, 'owner')),
      NO_LEAD_TAIL,
    ].join('\n'),
  });
}

/** The key one message is told under: the same cause is the same key, whatever sweep sees it. */
export const leadReportKey = (ferretId: string, kind: LeadCauseKind, causeKey: string): string =>
  `${ferretId}:${kind}:${causeKey}`;
