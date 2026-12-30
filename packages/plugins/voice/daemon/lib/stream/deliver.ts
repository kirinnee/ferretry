import type { Clock } from '@ferretry/kernel/contract';
import { formatCutOnlyTurn, formatSpokenTurn } from '@ferretry/plugin-conversation/contract';
import { milliseconds } from '@ferretry/std';
import {
  BEHIND_BOX_CODE,
  isStopWordOnly,
  type KeptWords,
  noteText,
  type TurnOutcome,
} from '../../../contract/index.ts';
import type { Announcer } from './announce.ts';
import { keepTurn } from './keep-turn.ts';
import type { ReplyOut } from './reply-out.ts';
import { sendIdOf } from './send-id.ts';
import { StopAlone } from './stop-alone.ts';
import { StopNote } from './stop-note.ts';
import { type SendMessage, SendNow } from './send-now.ts';

/** HANDING A TURN TO THE FERRET (V-0): the one send of a finished turn (a stable id) and the note that says what was heard of a cut-off reply. */
const NOTE_RETRY_MS = 2_000; // a refused cut-off note is sent again after this, doubling each time...
const NOTE_RETRY_MAX_MS = 30_000; // ...up to this

/** What a send answers: the ferret has it, or a code (never a sentence). */
type SendResult = { readonly ok: true; readonly behindBox?: true } | { readonly ok: false; readonly code: string };

/** What the sending half of the stream needs from the rest of the daemon. */
interface DeliverParts {
  /** `undefined` when Conversation is not loaded. */
  readonly send: SendMessage | undefined;
  /** Live `fleet.use`, asked again before every send. */
  readonly mayChat: () => boolean;
  /** Writes the audit record a typed send leaves, once per message handed over. */
  readonly recordSent: (ferretId: string) => void;
  /** Keeps the words of a turn the phone went silent on, for this device and ferret (V-5); `false` when they are over the cap. */
  readonly kept?: {
    readonly keep: (
      ferretId: string,
      kept: Pick<KeptWords, 'streamId' | 'turn' | 'words'> & { readonly session?: string | undefined },
    ) => boolean;
  };
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  readonly streamId: string;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
}

/** What delivering needs from the stream that owns it. */
export interface DeliverHost {
  readonly parts: DeliverParts;
  /** Carries the ON marker on the session's first spoken turn. */
  readonly announcer: Announcer;
  /** The reply voice: what the person heard of it, and when they cut it off. */
  readonly out: Pick<ReplyOut, 'said' | 'onCut'>;
  readonly ended: () => boolean;
  readonly ferretId: () => string | undefined;
  /** No turn is being heard or decoded: a note may go on its own now. */
  readonly idle: () => boolean;
  /** A fatal refusal (the grant was taken away). */
  readonly refuse: (code: string) => void;
  /** The turn's outcome. */
  readonly settle: (outcome: TurnOutcome) => void;
}

/**
 * The clock marks (ms) of a finished turn: the end of the voice and how much of the phone's sound had arrived when the flush
 * began (both on the phone's capture clock, `capture.ts`), then the flush's start and end (the phone's proof starts where it ends).
 */
export interface TurnMarks {
  readonly speechEndMs: number;
  readonly heardMs: number;
  readonly flushStartMs: number;
  readonly flushEndMs: number;
}

const lap = (from: number, to: number): number => Math.max(0, Math.round(to - from));

export class Deliverer {
  private readonly sentTurns = new Set<number>();
  readonly sendNow = new SendNow();
  private readonly stop: StopNote;
  /** The machine's own stop: owed after a bound ({@link StopAlone.arm}), or at once when the caller's vouched stop was seen mid-turn (`now`). */
  readonly alone: StopAlone;

  constructor(private readonly host: DeliverHost) {
    this.stop = new StopNote(host.out, host.idle, this.sendNow.interrupts);
    this.alone = new StopAlone(host, this.stop, () => this.noteSoon(0, 0, true));
  }

  async deliver(text: string, turn: number, marks?: TurnMarks): Promise<void> {
    await this.handOver(text, turn, outcome => this.host.settle(outcome), marks);
  }

  /**
   * "That was me": the words of a turn the speaker lock dropped go to the ferret exactly as a spoken turn's do, under that turn's
   * usual send id (so a repeat, or a replay, is one message). The outcome goes to `settled`, NOT to the stream's own settle: the
   * turn that is open now is not this one. A send that failed leaves the turn unsent (and claimable again): `false` says so.
   */
  async claim(text: string, turn: number, settled: (outcome: TurnOutcome) => void): Promise<boolean> {
    const first = !this.sentTurns.has(turn); // a repeat that is refused must not forget the send it repeats
    const stop = isStopWordOnly(text);
    if (stop) this.sendNow.vouch(turn, true); // his own tap says the stop was his: it ends the work through the one-turn claim, never queued
    const sent = await this.handOver(text, turn, settled, undefined, stop);
    if (!sent && first) this.sentTurns.delete(turn);
    return sent;
  }

  /** The one send of a finished turn. Returns whether the ferret has the message (`false`: nothing went). */
  private async handOver(
    text: string,
    turn: number,
    settle: (outcome: TurnOutcome) => void,
    marks?: TurnMarks,
    claimedStop = false, // "That was me" on a bare stop: his stop, though no page acted on it
  ): Promise<boolean> {
    const arrivedMs = this.host.parts.clock.nowMs();
    const { host } = this;
    const { parts } = host;
    // A turn is handed over once. The send id is stable, so even a repeat of this very call would be ONE message.
    const ferretId = host.ferretId();
    if (host.ended() || ferretId === undefined || this.sentTurns.has(turn) || parts.send === undefined) return false;
    if (!parts.mayChat()) {
      host.refuse('fleet_not_granted');
      return false;
    }
    this.sentTurns.add(turn);
    const sendId = sendIdOf(parts.streamId, turn);
    // A cut-off reply is told to the ferret in front of the person's next words: this message is the note's one way out until it is refused.
    const sending = host.out.said.carry();
    // A bare stop the page acted on (it cut the reply or stopped the work during this turn, or a cut of the reply waits to be told)
    // is the person stopping the ferret: it goes as the instruction to stop and wait, never as the words "Stop.". One the page did
    // not act on (the reply's own "Stop." coming back, or "Cancel." answering a question once the reply is over) is their words.
    const bare = isStopWordOnly(text) && (claimedStop || this.stop.hushedInTurn || sending.note !== undefined);
    const announce = !bare && host.announcer.claim();
    const message = bare
      ? formatCutOnlyTurn(sending.note?.text ?? noteText([]))
      : formatSpokenTurn(text, sending.note?.text, announce);
    let result: SendResult;
    const sendNow = this.sendNow.forTurn(text, turn);
    const owed = sendNow === undefined ? this.stop.owedNow(turn) : undefined; // its own owed stop, taken NOW: the timer must not send a second
    const options = sendNow ?? owed;
    const sendStartMs = parts.clock.nowMs();
    try {
      result = await parts.send(ferretId, message, sendId, options);
    } catch {
      result = { ok: false, code: 'send_refused' };
    }
    const sendMs = lap(sendStartMs, parts.clock.nowMs());
    if (!result.ok) {
      if (owed !== undefined) {
        this.stop.giveBack(); // the stop it carried is owed again: the bound sends it through the same one-turn claim
        this.alone.arm(turn);
      }
      host.out.said.failed(sending);
      if (announce) host.announcer.release();
      settle({ turn, outcome: 'failed', code: result.code });
      return false;
    }
    host.out.said.delivered(sending);
    this.alone.sent(turn);
    parts.recordSent(ferretId);
    // Where the time went, in whole milliseconds (numbers only, never words); `sendMs` is the Mailbox send itself, and words held from an earlier turn have no other marks.
    // `pauseLagMs` is the phone's own time from the end of the voice to the decision (the pause and the wait for a tick);
    // `behindMs` is how far that sound was behind the machine's clock then (the uplink's delay, and sound the phone never sent).
    const timing = marks && {
      pauseLagMs: lap(marks.speechEndMs, marks.heardMs),
      behindMs: lap(marks.heardMs, marks.flushStartMs),
      flushMs: lap(marks.flushStartMs, marks.flushEndMs),
      proofMs: lap(marks.flushEndMs, arrivedMs),
    };
    parts.log.info('voice.stream.sent', { stream: parts.streamId, turn, sendMs, ...timing });
    settle({ turn, outcome: 'sent', sendId, ...(result.behindBox === true ? { code: BEHIND_BOX_CODE } : {}) });
    return true;
  }

  /** The phone stopped answering at send time: the turn's words are kept for Send / Drop, never sent from here ({@link keepTurn}). */
  keep(text: string, turn: number): void {
    keepTurn(this.host, text, turn);
  }

  /** The turn is over (sent, dropped, cancelled or failed): a hush in it never makes a LATER turn's bare stop a stop. A held turn is not over. */
  turnOver(): void {
    this.stop.turnOver();
  }

  /** Turn `turn` was a bare stop over the reply (or `idle`: nothing playing): any stop may cut the AUDIO, only one the lock vouches for (`callers`) stops the WORK ({@link StopNote.stopped}). */
  bareStopped(turn: number, callers: boolean, idle = false, vouched = false): void {
    if (this.alone.acted(turn)) return; // its stop went when it was seen (`StopAlone.now`)
    this.stop.stopped(turn, callers, this.host.out.said.note() !== undefined, idle, this.sendNow.held(turn, vouched));
    if (callers) this.alone.arm(turn); // the page cuts for it, or the machine sends the stop itself
  }

  /** The person cut the reply and a note waits: `voiced` is the spoken turn whose words cut it (none for a tap or a mute). */
  cut(ms: number, voiced: number | undefined): void {
    this.stop.cut(voiced);
    this.noteSoon(ms, 0, voiced !== undefined && this.alone.acted(voiced)); // a cut naming a stop already seen carries it at once
  }

  /** A turn ended unsent: a dropped one says why (a code, never a word, so a lost "Stop." is diagnosable); a waiting note may go. */
  notSent(outcome: TurnOutcome, facts: Readonly<Record<string, string | number | boolean>> = {}): void {
    if (outcome.outcome === 'dropped')
      this.host.parts.log.info('voice.stream.dropped', {
        stream: this.host.parts.streamId,
        turn: outcome.turn,
        code: outcome.code ?? '',
        ...facts,
      });
    this.noteSoon(0);
  }

  /**
   * Once nobody is speaking (at once after a turn with no words: the pause has passed), a waiting note goes to the ferret on its own, under one send id for this cut-in. A refusal is tried
   * again under the SAME id, later each time, while the stream is open.
   */
  noteSoon(ms: number, attempt = 0, early = false): void {
    const { host } = this;
    if (host.out.said.note() === undefined) return;
    host.parts.clock.after(milliseconds(ms), () => {
      const { parts } = host;
      const ferretId = host.ferretId();
      const open = early || host.idle(); // `early`: the caller's stop was seen mid-turn, so the note (the stop-and-wait) need not wait for the turn's end
      if (host.ended() || !open || ferretId === undefined || parts.send === undefined || !parts.mayChat()) return;
      const sending = host.out.said.alone();
      if (sending === undefined) return;
      const { text, n } = sending.note;
      const waits = this.stop.waitsToGo;
      void parts
        .send(
          ferretId,
          waits ? formatCutOnlyTurn(text) : text,
          sendIdOf(parts.streamId, n, 'heard'),
          this.stop.noteNow(),
        )
        .catch(() => undefined)
        .then(sent => {
          if (sent?.ok === true) {
            host.out.said.delivered(sending);
            this.stop.noteSent(waits);
            parts.recordSent(ferretId);
          } else {
            host.out.said.failed(sending);
            this.noteSoon(Math.min(NOTE_RETRY_MS * 2 ** attempt, NOTE_RETRY_MAX_MS), attempt + 1, early);
          }
        });
    });
  }
}
