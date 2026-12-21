/**
 * AUTO-READ REPLIES — the composition point (three-layer architecture): it joins the pure turn watcher
 * (`lib/voice-chat/auto-read.ts`), the pure reply picker (`reply-picker.ts`), this device's voice settings
 * and slice 1's read-aloud controller, and owns the only two things that need a browser: a timer and a few
 * document events.
 *
 * WHAT IT DOES
 *
 *   - With "Auto-read replies" ON, a turn that ends while this page is open is read aloud: the last message
 *     of the turn (or every message, if chosen), "Done. No message." for a silent turn, or the question and
 *     its options when the ferret needs an answer — which is only ever READ, never answered by voice.
 *   - With it OFF (the default) it does nothing at all: it does not even watch.
 *
 * WHAT STOPS A READING
 *
 *   - A new message from this page (the page's send signal), a key press, or a tap anywhere. The mic is
 *     never open for this, so interrupting is by hand only. Only a reading this hook started is stopped by
 *     a tap or key: pressing Read aloud on a message yourself is not undone by the tap that started it.
 *   - The tab going to the background. A turn that ends while the tab is hidden is NOT read on return: it
 *     stays silent rather than speak at someone who has walked away. The completion is judged when it is
 *     SEEN (and again the moment the tab hides), not when a timer later fires, so coming back before the
 *     timer would have fired changes nothing.
 *   - Leaving the conversation, or switching the setting off.
 *
 * THE REPLY IS READ OFF THE ROWS, NOT GUESSED. A turn only watched (nobody here sent it) is cut by its dated
 * start. The reply to a SEND from this page is the assistant text after THAT SEND'S OWN ROW (the row the
 * transcript joined to the send's id, else the row with the ledger's words dated no earlier than the daemon
 * accepted it) — never "after the last row of the person's", which on a transcript that has not caught up is the
 * PREVIOUS turn's answer. While the send's own row is not in the rows yet the reading WAITS (up to
 * `EVIDENCE_WAIT_MS`, and the usual quiet guard once it shows) and, if it never shows, stays silent: a
 * historical answer is never read.
 *
 * ONLY THE DAEMON'S LIVE WORD IS WATCHED. `authoritative` says the turn state is the daemon's live answer,
 * not this device's cached copy; a cached snapshot arms nothing, raises nothing and is not a floor. The
 * first live snapshot seeds the watermark and only later transitions are watched.
 *
 * A SEND IS A TOKEN, TAKEN WHEN THE PRESS HAPPENS, AND BOUND TO THE SEND'S OWN IDENTITY. The page calls
 * `beginSend` as the composer starts sending, before anything is awaited: that stops a reading under way,
 * drops whatever was pending for an earlier send, remembers the newest turn state and whether a turn was
 * already running, and arms the watch. `sent(sendId)` binds the token to the send the request came back with;
 * the daemon's ledger entry for that id says when the daemon accepted it, and only a turn the daemon ended
 * after that moment — never "now" or a browser clock — is its reply.
 * The press reads nothing by itself, and the send's acknowledgement only stops a reading when no press
 * announced it: otherwise it would cut off the fast reply it belongs to. A send whose request failed drops
 * its token (`failed`).
 *
 * ONLY A DAEMON THAT DATES ITS TURNS IS WATCHED. With no `turnStateAt` nothing is armed and nothing is read:
 * there is no guess to fall back on, and Read aloud on a message still works.
 *
 * One reading at a time is the controller's own guarantee: starting this one replaces any other.
 * Nothing here logs, stores or sends the words it hands the controller.
 */

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import {
  armOnSend,
  dropSend,
  EVIDENCE_WAIT_MS,
  IDLE_WATCH,
  observeTurn,
  stopWatching,
  TEXT_SETTLED_MS,
  type TurnWatch,
  type WatchedTurn,
} from '../lib/voice-chat/auto-read.ts';
import { type LiveVoiceSettings, readOptionsOf } from '../lib/voice-chat/live-settings.ts';
import type { StopReason } from '../lib/voice-chat/ports.ts';
import { IDLE } from '../lib/voice-chat/read-aloud.ts';
import {
  type PickerRow,
  pickQuestion,
  pickReply,
  pickReplyToSend,
  type QuestionLike,
  type ReplyPick,
  type SendEvidence,
} from '../lib/voice-chat/reply-picker.ts';
import { useDocumentVisible } from '../shell-voice.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from './use-live-voice-settings.ts';
import { useReadAloudController } from './use-read-aloud.ts';

/** What the page knows of a send's acceptance: the id it went under, and when the DAEMON accepted it (its clock). */
export interface SendAcceptance {
  readonly sendId: string;
  readonly acceptedAt: string;
  /** The message as sent (the ledger's `message`): how the send's own row in the transcript is recognised. */
  readonly message?: string;
}

export interface AutoReadInput {
  /** `daemon/session`: a new scope is a new conversation, so nothing carries over. */
  readonly scope: string;
  readonly entries: readonly PickerRow[];
  /**
   * `turn` and `turnStateAt` are the daemon's LIVE word, not this device's cached copy (the fleet's seeded
   * view, a transcript drawn before the first live read). Cached state never arms anything.
   */
  readonly authoritative: boolean;
  /** Whose turn it is (`state.turnState`), or null for a session that is not live — and for a daemon that sends none. */
  readonly turn: WatchedTurn | null;
  /** The daemon's `state.turnStateAt`. Absent (or unreadable): the daemon cannot date its turns and nothing is auto-read. */
  readonly turnStateAt: string | undefined;
  /** The question a `needs-input` turn waits on. */
  readonly question: QuestionLike | null | undefined;
  /** The daemon's own send ledger for this session (not the browser's outbox): where `acceptedAt` comes from. */
  readonly sends: readonly SendAcceptance[];
  /** Read replies whatever the device's Auto-read switch says (voice mode: hands-free has no other way to hear them). */
  readonly forced?: boolean;
  /**
   * True for a reply whose spoken lines were already said while the ferret worked (voice mode's live lines): the reading at
   * the end of the turn then leaves it alone instead of saying it twice. A question is never covered.
   */
  readonly unsaid?: (pick: ReplyPick, again: () => void) => string;
  /** The clock, for tests. */
  readonly now?: () => number;
}

export interface AutoReadHandle {
  /** A reading this hook started is going on right now. */
  readonly reading: boolean;
  readonly stop: () => void;
  /** The person pressed send (call it as the send starts, before awaiting it): the next turn that send starts is the one to read. */
  readonly beginSend: () => void;
  /** The send's request came back under this id (absent when it has none): the reply is judged against the daemon's record of it. */
  readonly sent: (sendId: string | undefined) => void;
  /** The send's request failed: nothing is waited on. */
  readonly failed: () => void;
}

/** A finished send's turn whose reply is waiting for the transcript to show the send's own row. */
interface PendingReply {
  readonly send: SendEvidence;
  /** When the wait began (the clock `now`). */
  readonly since: number;
}

/** The prompt of a `needs-input` turn that was read: when the turn began (ms) and the words that were read. */
interface AskedPrompt {
  readonly turnAt: number | null;
  readonly words: string;
}

/** The id a send went under once its request came back (null until then). */
interface SendToken {
  readonly sendId: string | null;
}

/** What one reading is started with: the person's voice settings, and in voice mode (`forced`) ONLY a `<voice>` block is said. */
const readOptions = (current: { readonly settings: LiveVoiceSettings; readonly forced?: boolean }) => ({
  ...readOptionsOf(current.settings),
  ...(current.forced === true ? { voiceOnly: true } : {}),
});

const parseInstant = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

export function useAutoRead(input: AutoReadInput): AutoReadHandle {
  const { scope, entries, turn, turnStateAt, sends, now = Date.now } = input;
  const controller = useReadAloudController();
  const store = useDeviceVoiceSettingsStore();
  const { settings } = useLiveVoiceSettings(store);
  const visible = useDocumentVisible();

  // Everything the evaluation reads, in one ref, so a timer always sees the latest without re-arming.
  const enabled = settings.autoRead || input.forced === true;
  const latest = useRef({ ...input, settings, visible, enabled });
  latest.current = { ...input, settings, visible, enabled };
  const watch = useRef<TurnWatch>(IDLE_WATCH);
  const token = useRef<SendToken | null>(null);
  const pending = useRef<PendingReply | null>(null);
  const changedAt = useRef(now());
  const seen = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The key of the reading this hook started, or null. */
  const mine = useRef<string | null>(null);
  /**
   * The prompt this hook last read in a `needs-input` turn: the turn's instant and the words read. A turn is ONE state
   * (`turnStateAt` moves only when it changes), but a ferret can ask again inside it (a second permission, a next
   * question); that is a new occurrence, read once, and the same one on a re-render or a row update is not read again.
   * Null until this hook has read a prompt of the turn: a prompt already on screen when the page opened is never read.
   */
  const asked = useRef<AskedPrompt | null>(null);
  /**
   * The reading of a reply whose lines were still being said when the turn ended: if one of them then FAILS to be made, this
   * is what says the reply instead. Anything that ends the reading (a new send, a tap, a new conversation, the tab hidden)
   * takes it away, so a late failure never speaks at someone who has moved on.
   */
  const recovery = useRef<object | null>(null);
  /** The words of the end-of-turn reading this hook started from what voice mode did not say live (not what it read of a prompt). */
  const fallback = useRef<{ readonly key: string; readonly words: string } | null>(null);

  const state = useSyncExternalStore(controller.subscribe, controller.getState, () => IDLE);
  const reading = mine.current !== null && state.status === 'reading' && state.key === mine.current;

  /** Stops a reading this hook started; `reason` is who stopped it, so a cut-off the person made is told to the ferret and no other is. */
  const halt = useCallback(
    (reason: StopReason) => {
      recovery.current = null;
      fallback.current = null;
      if (mine.current !== null && controller.getState().key === mine.current) controller.stop(reason);
      mine.current = null;
    },
    [controller],
  );
  const stop = useCallback(() => halt('person'), [halt]);

  /** The words of a picked reply that were not said live; a reply still being said when asked keeps the reading waiting for a failure. */
  const unsaidOf = useCallback(
    (pick: ReplyPick): string => {
      const ticket = {};
      recovery.current = ticket;
      const again = (): void => {
        if (recovery.current !== ticket) return;
        recovery.current = null;
        const current = latest.current;
        if (!current.enabled || !current.visible || !controller.supported) return;
        const owed = unsaidOf(pick);
        if (owed === '') return;
        // Lines the earlier fallback has not finished saying stay in the reading: a second failure adds to it, never replaces it.
        const before = fallback.current;
        const state = controller.getState();
        const unfinished =
          before !== null && before.key === pick.key && state.key === pick.key && state.status === 'reading';
        const words = unfinished ? `${before.words}\n\n${owed}` : owed;
        mine.current = pick.key;
        fallback.current = { key: pick.key, words };
        controller.read(pick.key, words, { ...readOptions(current), restarts: unfinished });
      };
      return latest.current.unsaid?.(pick, again) ?? pick.markdown;
    },
    [controller],
  );

  const evaluate = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const current = latest.current;
    const sendId = token.current?.sendId ?? null;
    if (!current.enabled || !controller.supported) {
      // Off: nothing is watched, but what was already read stays read.
      watch.current = stopWatching(watch.current);
      token.current = null;
      pending.current = null;
      asked.current = null;
      return;
    }
    const at = now();
    const accepted = current.sends.find(send => send.sendId === sendId);
    const boundary = parseInstant(accepted?.acceptedAt);
    const step = observeTurn(watch.current, {
      authoritative: current.authoritative,
      turn: current.turn,
      turnAt: parseInstant(current.turnStateAt),
      quietMs: at - changedAt.current,
      visible: current.visible,
      boundary,
    });
    watch.current = step.watch;
    if (step.watch.armed?.kind !== 'sent') token.current = null;
    if (step.fire === null && asked.current !== null) {
      const before = asked.current;
      const turnAt = parseInstant(current.turnStateAt);
      if (!current.authoritative || current.turn !== 'needs-input' || turnAt === null || turnAt !== before.turnAt) {
        // The turn moved on: the prompt it asked is over.
        asked.current = null;
      } else {
        const next = pickQuestion(current.question);
        if (next.markdown !== before.words) {
          if (!current.visible) {
            // Nobody is looking: a new prompt is gone for good, never spoken on return.
            asked.current = { turnAt, words: next.markdown };
          } else if (at - changedAt.current < TEXT_SETTLED_MS) {
            timer.current = setTimeout(evaluate, Math.max(1, Math.ceil(TEXT_SETTLED_MS - (at - changedAt.current))));
            return;
          } else {
            asked.current = { turnAt, words: next.markdown };
            mine.current = next.key;
            controller.read(next.key, next.markdown, readOptions(current));
            return;
          }
        }
      }
    }
    if (step.fire !== null) {
      pending.current = null;
      asked.current = null;
      if (step.fire.outcome === 'your-turn' && step.fire.startedAt === null) {
        // The end of a SEND's turn is proven; its words are not read until the transcript shows the send's own row.
        pending.current = {
          send: { sendId: sendId ?? '', message: accepted?.message, acceptedAt: boundary },
          since: at,
        };
      } else {
        const pick =
          step.fire.outcome === 'needs-input'
            ? pickQuestion(current.question)
            : pickReply(current.entries, step.fire.startedAt, current.settings.whatToRead);
        // Voice mode said some of these lines live: only the ones not played are read.
        const words = step.fire.outcome === 'needs-input' ? pick.markdown : unsaidOf(pick);
        if (words === '') return;
        mine.current = pick.key;
        fallback.current = step.fire.outcome === 'needs-input' ? null : { key: pick.key, words };
        if (step.fire.outcome === 'needs-input')
          asked.current = { turnAt: parseInstant(current.turnStateAt), words: pick.markdown };
        controller.read(pick.key, words, readOptions(current));
        return;
      }
    }
    if (pending.current !== null) {
      const waiting = pending.current;
      const pick = current.visible ? pickReplyToSend(current.entries, waiting.send, current.settings.whatToRead) : null;
      if (!current.visible) {
        // Nobody is looking: it is gone for good.
        pending.current = null;
      } else if (pick === null) {
        // The send's own row has not shown yet: wait for the transcript, then let go in silence.
        const left = EVIDENCE_WAIT_MS - (at - waiting.since);
        if (left <= 0) pending.current = null;
        else timer.current = setTimeout(evaluate, left);
      } else {
        const quiet = at - changedAt.current;
        if (quiet < TEXT_SETTLED_MS) {
          timer.current = setTimeout(evaluate, Math.max(1, Math.ceil(TEXT_SETTLED_MS - Math.max(0, quiet))));
        } else {
          pending.current = null;
          const words = unsaidOf(pick);
          if (words === '') return;
          mine.current = pick.key;
          fallback.current = { key: pick.key, words };
          controller.read(pick.key, words, readOptions(current));
        }
      }
      return;
    }
    if (step.recheckInMs !== null) timer.current = setTimeout(evaluate, step.recheckInMs);
  }, [controller, now, unsaidOf]);

  // A different conversation starts clean.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `scope` is the trigger.
  useEffect(() => {
    watch.current = IDLE_WATCH;
    token.current = null;
    pending.current = null;
    asked.current = null;
    recovery.current = null;
    fallback.current = null;
    mine.current = null;
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      // Leaving the chat (unmounting, or another chat's subject) ends the reading THIS panel started, and only that one:
      // a reading another surface owns is never stopped from here.
      if (
        mine.current !== null &&
        controller.getState().key === mine.current &&
        controller.getState().status === 'reading'
      )
        controller.dismiss();
      mine.current = null;
    };
  }, [scope, controller]);

  // The conversation changed (a record, a new turn state, the daemon's word on a send): note the moment and look again.
  const last = entries.at(-1);
  const acceptance = sends.find(send => send.sendId === token.current?.sendId)?.acceptedAt ?? '';
  // A prompt asked inside a `needs-input` turn is part of what moved: its words are in the key, so a second prompt at
  // the same turn instant is looked at (and its quiet guard starts) once.
  const asking = turn === 'needs-input' ? pickQuestion(input.question).markdown : '';
  const changeKey = `${scope}|${input.authoritative ? 1 : 0}|${entries.length}|${last?.id ?? ''}|${last?.text.length ?? 0}|${turn ?? ''}|${turnStateAt ?? ''}|${acceptance}|${asking}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the change key is what says the conversation moved; the rest is read through `latest`.
  useEffect(() => {
    if (seen.current !== changeKey) {
      seen.current = changeKey;
      changedAt.current = now();
    }
    evaluate();
  }, [changeKey, enabled, evaluate, now]);

  /** Arms a send from what the page has seen up to this moment — or arms nothing when this daemon dates no turns. */
  const arm = useCallback(
    (sendId: string | null): void => {
      const current = latest.current;
      // A newer send replaces whatever the older one was still waiting to read.
      pending.current = null;
      recovery.current = null;
      if (
        !current.enabled ||
        !controller.supported ||
        !current.authoritative ||
        parseInstant(current.turnStateAt) === null
      ) {
        token.current = null;
        return;
      }
      token.current = { sendId };
      watch.current = armOnSend(watch.current);
      // Quiet counts from the press, not from whenever the conversation last changed before it.
      changedAt.current = now();
    },
    [controller, now],
  );

  // THE PRESS: the composer starts a send. Arm now, from what the page has seen up to this moment.
  const beginSend = useCallback(() => {
    stop();
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    arm(null);
    evaluate();
  }, [arm, evaluate, stop]);

  // The send came back. A press that was announced is bound to its id and stops nothing: a fast reply to it may
  // already be being read. A send nobody announced (answering a form, a held message sent later) stops what is
  // being read and, when it has an id, is armed now.
  const sent = useCallback(
    (sendId: string | undefined) => {
      const waiting = token.current;
      if (waiting !== null && waiting.sendId === null) {
        if (sendId === undefined) {
          // No id, nothing to correlate the reply with: the press is dropped.
          token.current = null;
          watch.current = dropSend(watch.current);
        } else {
          token.current = { ...waiting, sendId };
        }
        evaluate();
        return;
      }
      stop();
      if (sendId !== undefined) arm(sendId);
      evaluate();
    },
    [arm, evaluate, stop],
  );

  // The send's request failed: the press is let go.
  const failed = useCallback(() => {
    if (token.current?.sendId === null) {
      token.current = null;
      watch.current = dropSend(watch.current);
    }
    evaluate();
  }, [evaluate]);

  // Switched off: silence what this hook started.
  useEffect(() => {
    if (!enabled) halt('automatic');
  }, [enabled, halt]);

  // The tab goes to the background: speech stops, the timer is cancelled and anything that has ended is
  // judged now, while nobody is looking — so it can never be read on return.
  useEffect(() => {
    if (visible) return;
    recovery.current = null;
    controller.stop('automatic');
    evaluate();
  }, [visible, controller, evaluate]);

  // A tap or a key stops a reading this hook started. Never during a call: there only the person's voice or a Stop button
  // interrupts, so moving through the app cannot cut what is being said.
  const tapStops = input.forced !== true;
  useEffect(() => {
    if (!reading || !tapStops) return;
    const interrupt = (): void => stop();
    document.addEventListener('keydown', interrupt, true);
    document.addEventListener('pointerdown', interrupt, true);
    return () => {
      document.removeEventListener('keydown', interrupt, true);
      document.removeEventListener('pointerdown', interrupt, true);
    };
  }, [reading, stop, tapStops]);

  return { reading, stop, beginSend, sent, failed };
}
