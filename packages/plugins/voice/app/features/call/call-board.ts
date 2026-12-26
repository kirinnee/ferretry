/**
 * THE PAGE'S ONE VOICE CALL (owner 2026-12-21: "can it be moved to the background and the convo is always there now?").
 *
 * A call belongs to the ferret it started with and goes on across the app, like a phone call. The call itself (stream,
 * microphone, speaker lock, reply reading, barge-in) is run by one host per machine, mounted by the shell outside every
 * page (`call-host.tsx`); the chat's composer is only a view of it. This board is the one thing they share: which ferret
 * the call is with, on which machine, where its notices are drawn while that chat is on screen, and whether the host
 * reads the replies. It holds no audio, no words and no secret.
 *
 * ONE CALL AT A TIME. The voice-mode store is per ferret; the board ends any other call the moment one starts.
 *
 * VOICE MODE BELONGS TO ONE FERRET (owner 2026-12-25: "when switching to other ferrets, voice mode should NOT be allowed"; this
 * REPLACES the 2026-12-21 "the call goes on when you leave the chat" for a move to ANOTHER FERRET'S chat only). The call goes on
 * across Home, Settings, Agenda and Board, as before, but the moment another ferret's chat is OPENED (its composer's voice-mode
 * slot mounts: `opened`) the call ends there and then, and that page says so once. Going back does not start it again.
 */
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import type { ConversationComposerProps } from '@ferretry/plugin-conversation/contract';
import { BEHIND_END_NOTICE, MAYBE_END_NOTICE } from '../../lib/voice-mode/voice-mode-state.ts';
import type { VoiceModeStore } from '../../lib/voice-mode/voice-mode-store.ts';
import type { VoicePluginClient } from '../../shell-voice.ts';
import { callNameOf, readCallNameFacts } from './call-name.ts';

type CallClient = Pick<VoicePluginClient, 'socket'> & Partial<Pick<VoicePluginClient, 'call' | 'subscribe'>>;
export type CallTurn = ConversationComposerProps['turn'];

/** Where a ferret's call would run: its machine and this plugin's client there. */
interface CallSeat {
  readonly daemon: string;
  readonly client: CallClient;
}

export interface LiveCall extends CallSeat {
  readonly ferretId: string;
}

/** The chat's own composer on screen: where the call draws its notices, and whose turn that chat reads. */
interface CallView {
  readonly element: HTMLElement;
  readonly turn: CallTurn | undefined;
}

/** The end-of-turn reading of the call, as the host runs it: how to stop what is being read, `null` while nothing is. */
interface CallReading {
  readonly stop: (() => void) | null;
}

export interface CallBoard {
  readonly voiceMode: VoiceModeStore;
  readonly subscribe: (listener: () => void) => () => void;
  /** A surface drew this ferret's controls on this machine: a call with it runs there. */
  readonly seat: (ferretId: string, seat: CallSeat) => void;
  /** The call that is on, or `undefined`. The same object until it changes. */
  readonly live: () => LiveCall | undefined;
  /** The call that ended by itself with something to say (its notice is in the voice-mode store), until dismissed. */
  readonly ended: () => LiveCall | undefined;
  /** A call host is mounted for this machine. Returns how it leaves; a call it was running ends with it. */
  readonly hold: (daemon: string) => () => void;
  readonly held: (daemon: string) => boolean;
  /**
   * This ferret's chat was OPENED: its voice-mode slot mounted (once per opening, not on a re-seat). A call with another ferret
   * ends here and then (stream closed, microphone released, nothing more spoken) and THIS ferret's page says why. Nothing starts
   * on this ferret by itself. Returns whether a call was ended, so the caller can silence what the device was still saying.
   */
  readonly opened: (ferretId: string) => boolean;
  /** This ferret's chat is on screen with its composer. Returns how it leaves. */
  readonly show: (ferretId: string, view: CallView) => () => void;
  readonly view: (ferretId: string) => CallView | undefined;
  /** The host reads this ferret's replies (`undefined`: it does not, and the chat's own panel reads as ever). */
  readonly setReading: (ferretId: string, reading: CallReading | undefined) => void;
  readonly reading: (ferretId: string) => CallReading | undefined;
  /**
   * Who the call is with, in words: the ferret's callsign, else its task's name, else its id. ONE place for the bar, the question
   * before a second call, the lock-screen words and the screen reader, so a page that never loaded the chat still has it. It is
   * read when a surface seats the ferret (the chat draws its Talk button), long before the bar can show.
   */
  readonly name: (ferretId: string) => string;
  /** Keeps the name current while a call is on: read now, and again whenever Ferrets says this ferret changed (a rename). Returns how to stop. */
  readonly followName: (ferretId: string, client: CallClient) => () => void;
}

/** What the page of the ferret that was opened says when it ended a call with another ferret. Plain words, dismissable. */
export const CALL_ENDED_BY_OTHER_FERRET_SENTENCE = 'Voice mode ended, because you opened another ferret.';

/** How often a followed name is read again, whether or not an event came: a refresh that failed, or an event that never arrived, is mended within this. */
const NAME_POLL_MS = 30_000;

export function createCallBoard(voiceMode: VoiceModeStore): CallBoard {
  const seats = new Map<string, CallSeat>();
  const views = new Map<string, CallView>();
  const readings = new Map<string, CallReading>();
  const holders = new Map<string, number>();
  const names = new Map<string, string>();
  const issued = new Map<string, number>();
  const landed = new Map<string, number>();
  const listeners = new Set<() => void>();
  let live: LiveCall | undefined;
  let ended: LiveCall | undefined;
  /** The ferret whose chat was opened last. */
  let arrived: string | undefined;
  const tell = (): void => {
    for (const listener of [...listeners]) listener();
  };
  /** Looks again at which call is on. A call that began while another was on ends the older one. */
  const look = (): void => {
    // A dismissed or replaced notice is no longer the ended call's.
    const forgotten = ended !== undefined && voiceMode.get(ended.ferretId).notice === null;
    if (forgotten) ended = undefined;
    const on = [...seats.keys()].filter(ferretId => voiceMode.get(ferretId).active);
    const ferretId = on.find(id => id !== live?.ferretId) ?? on[0];
    const older = on.filter(id => id !== ferretId);
    const seat = ferretId === undefined ? undefined : seats.get(ferretId);
    if (ferretId === live?.ferretId && seat?.daemon === live?.daemon && seat?.client === live?.client) {
      if (forgotten) tell();
      return;
    }
    const before = live;
    live = ferretId === undefined || seat === undefined ? undefined : { ferretId, ...seat };
    if (live !== undefined) ended = undefined;
    else if (before !== undefined && voiceMode.get(before.ferretId).notice !== null) ended = before;
    for (const id of older) voiceMode.end(id);
    tell();
  };
  /** One read of the ferret's name. Replies may come in any order: the newest one that arrives wins. */
  const readName = async (ferretId: string, client: CallClient, signal?: AbortSignal): Promise<void> => {
    if (client.call === undefined) return;
    const mine = (issued.get(ferretId) ?? 0) + 1;
    issued.set(ferretId, mine);
    const facts = await readCallNameFacts({ call: client.call }, ferretId, signal);
    // A reply older than one that already landed never undoes it; a newer read that was cancelled or failed never blocks this one.
    if (facts === undefined || signal?.aborted === true || mine < (landed.get(ferretId) ?? 0)) return;
    landed.set(ferretId, mine);
    const name = callNameOf(ferretId, facts);
    if (names.get(ferretId) === name) return;
    names.set(ferretId, name);
    tell();
  };
  voiceMode.subscribe(look);
  return {
    voiceMode,
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    seat: (ferretId, seat) => {
      const known = seats.get(ferretId);
      if (known?.daemon === seat.daemon && known.client === seat.client) return;
      seats.set(ferretId, seat);
      void readName(ferretId, seat.client);
      look();
    },
    opened: ferretId => {
      // A press that was still waiting (speech installing, a Resume out) was for the chat the person has now left.
      if (arrived !== undefined && arrived !== ferretId) voiceMode.claim();
      arrived = ferretId;
      const others = [...seats.keys()].filter(id => id !== ferretId);
      // The sentence is about the page it was said on: it does not wait for the person on another ferret's page.
      for (const id of others)
        if (voiceMode.get(id).notice?.startsWith(CALL_ENDED_BY_OTHER_FERRET_SENTENCE) === true) voiceMode.dismiss(id);
      const running = others.filter(id => voiceMode.get(id).active);
      if (running.length === 0) return false;
      let lost: string | undefined;
      for (const id of running) {
        voiceMode.end(id);
        // The store's end says what became of the person's last words (not sent, may not have been, or nothing) and leaves it on the
        // ended call: read it before it is put away, because words said and not sent must not vanish in silence. This page says it,
        // once, with the rest ("not sent" is the worse of two calls' sentences).
        const said = voiceMode.get(id).notice;
        if (said === BEHIND_END_NOTICE || (said === MAYBE_END_NOTICE && lost === undefined)) lost = said;
        voiceMode.dismiss(id);
      }
      voiceMode.end(ferretId, `${CALL_ENDED_BY_OTHER_FERRET_SENTENCE}${lost === undefined ? '' : ` ${lost}`}`);
      return true;
    },
    live: () => live,
    ended: () => ended,
    hold: daemon => {
      holders.set(daemon, (holders.get(daemon) ?? 0) + 1);
      tell();
      return () => {
        const left = (holders.get(daemon) ?? 1) - 1;
        if (left > 0) holders.set(daemon, left);
        else {
          holders.delete(daemon);
          // The machine was unpaired or voice is no longer allowed on it: the call cannot go on unseen.
          if (live?.daemon === daemon) voiceMode.end(live.ferretId);
        }
        tell();
      };
    },
    held: daemon => holders.has(daemon),
    show: (ferretId, view) => {
      views.set(ferretId, view);
      tell();
      return () => {
        if (views.get(ferretId) !== view) return;
        views.delete(ferretId);
        tell();
      };
    },
    view: ferretId => views.get(ferretId),
    setReading: (ferretId, reading) => {
      const known = readings.get(ferretId);
      if (known === reading || (known !== undefined && reading !== undefined && known.stop === reading.stop)) return;
      if (reading === undefined) readings.delete(ferretId);
      else readings.set(ferretId, reading);
      tell();
    },
    reading: ferretId => readings.get(ferretId),
    name: ferretId => names.get(ferretId) ?? ferretId,
    followName: (ferretId, client) => {
      // At most ONE read of this follower is out at a time: a tick or an event that comes while one is parked (a step-up
      // wait) only asks for one more read after it, and ending the follow cancels whatever is out.
      const stop = new AbortController();
      let out = false;
      let again = false;
      const read = (): void => {
        if (stop.signal.aborted) return;
        if (out) {
          again = true;
          return;
        }
        out = true;
        void readName(ferretId, client, stop.signal).finally(() => {
          out = false;
          if (again) {
            again = false;
            read();
          }
        });
      };
      read();
      const unsubscribe = client.subscribe?.(FerretsChanged, change => {
        if (change.ferret === ferretId) read();
      });
      // A name already known stays until a later read says otherwise; the poll is what mends a failed read.
      const poll = setInterval(read, NAME_POLL_MS);
      return () => {
        stop.abort();
        clearInterval(poll);
        unsubscribe?.();
      };
    },
  };
}
