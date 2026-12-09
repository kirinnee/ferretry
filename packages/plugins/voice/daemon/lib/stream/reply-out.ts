import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  REPLY_AUDIO_SAMPLES,
  SPEAK_QUEUE_MAX,
  TICK_MS,
  type ReplyAudio,
  type ReplySpeakerApi,
  type ReplyState,
  type SpeechCut,
  decodeLineFrame,
} from '../../../contract/index.ts';
import { splitForSpeech } from '../reply/chunks.ts';
import { createSaid, type Said } from './said.ts';
import { SECOND } from './samples.ts';
import { toPcm16 } from './units.ts';

/**
 * THE REPLY VOICE OF A STREAM, moved out of the dispatcher unchanged (V-0): the lines the device sent to be spoken, the machine
 * making them one at a time, the sound waiting for its place in the downlink, and what hush and drop do to all three.
 */

/** Why one line was not spoken by the machine, so the device reads it instead. These are codes, not sentences: the browser decides what to say. */
const LINE_ABSENT = 'reply_voice_absent';
const LINE_FAILED = 'reply_voice_failed';
const LINE_QUEUE_FULL = 'queue_full';

/** The most sound waiting to be sent down: more than this and the next line is not made until some has gone. */
const OUTGOING_MAX = 30 * SECOND;

/** Sound made for one line, waiting for its place in the downlink. An empty one is a line's end or its failure. */
interface Outgoing {
  readonly id: number;
  readonly pcm: Int16Array;
  offset: number;
  readonly last: boolean;
  readonly failed?: string;
}

/** What the reply voice needs from the stream that owns it. */
export interface ReplyOutHost {
  readonly reply: ReplySpeakerApi | undefined;
  readonly clock: Pick<Clock, 'after'>;
  readonly streamId: string;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
  readonly ended: () => boolean;
  /** The person cut the reply off: tell the ferret what was heard once nobody is speaking, `ms` from now. */
  readonly noteSoon: (ms: number) => void;
  /** The pause that ends a turn, in milliseconds (the cut-off note waits for it). */
  readonly pauseMs: () => number;
}

export class ReplyOut {
  /** What the person has heard of the reply, and the note for the ferret when they cut it off. Words stay here, in memory. */
  readonly said: Said = createSaid();
  private replyState: ReplyState | undefined;
  private readonly spokenQueue: { id: number; text: string }[] = [];
  private readonly outgoing: Outgoing[] = [];
  private outgoingSamples = 0;
  private draining = false;
  /** Bumped by every hush: a line being made when it changed is thrown away, never queued. */
  private hushes = 0;
  /** Lines the device took back before any of their sound went down: the one being made is thrown away when it finishes. */
  private readonly dropped = new Set<number>();
  /** The line being made right now. */
  private making: number | undefined;

  constructor(private readonly host: ReplyOutHost) {}

  get state(): ReplyState | undefined {
    return this.replyState;
  }

  /** A stream that asked for the machine's voice: learn whether there is one, and load it now so the first line is not what waits. */
  begin(): void {
    const reply = this.host.reply;
    if (reply === undefined) {
      this.replyState = 'absent';
      return;
    }
    this.replyState = 'loading';
    void (async () => {
      try {
        if ((await reply.view()).state !== 'ready') throw new Error('not installed');
        await reply.warm();
        if (this.host.ended()) return;
        this.replyState = 'ready';
        void this.drain();
      } catch {
        if (this.host.ended()) return;
        this.replyState = 'absent';
        this.failQueued(LINE_ABSENT);
      }
    })();
  }

  /** One text frame after the start record: a line to speak, "stop speaking", or "do not speak that line". */
  onFrame(text: string): void {
    const frame = decodeLineFrame(text);
    if (frame.t === 'hush') {
      this.hush(frame.cut);
      return;
    }
    if (frame.t === 'drop') {
      this.drop(frame.id);
      return;
    }
    const refusal =
      this.replyState === 'absent'
        ? LINE_ABSENT
        : this.spokenQueue.length >= SPEAK_QUEUE_MAX
          ? LINE_QUEUE_FULL
          : undefined;
    if (refusal !== undefined) {
      this.queueSound({ id: frame.id, pcm: new Int16Array(0), offset: 0, last: true, failed: refusal });
      return;
    }
    this.said.line(frame.id, frame.text);
    this.spokenQueue.push({ id: frame.id, text: frame.text });
    void this.drain();
  }

  /**
   * The person talked over the reply (barge-in): every line not yet spoken, and every sound not yet sent, is dropped, and the
   * line being made is thrown away when it finishes. Nothing is reported back: the device has already stopped playing, and
   * ignores any sound of a line it sent before it hushed. With `cut` the PERSON stopped it, and the ferret is told what was heard
   * (the note rides the next message, or goes alone once nobody is speaking); without, a reading was replaced.
   */
  private hush(cut?: SpeechCut): void {
    if (cut === undefined) this.said.clear();
    else if (this.said.cut(cut)) this.host.noteSoon(this.host.pauseMs());
    this.hushes += 1;
    this.dropped.clear();
    this.spokenQueue.length = 0;
    this.outgoing.length = 0;
    this.outgoingSamples = 0;
  }

  /**
   * One line is no longer wanted (a newer progress line outdated it): it is taken out of the queue, any sound made for it is not
   * sent, and the line being made is thrown away when it finishes. The device decides WHEN to ask (never for a line it has heard,
   * and it discards every sound of one it takes back), so whatever of this line is on its way was never heard. Nothing is reported back.
   */
  private drop(id: number): void {
    this.said.skip(id);
    this.dropped.add(id);
    const waiting = this.spokenQueue.findIndex(line => line.id === id);
    if (waiting !== -1) this.spokenQueue.splice(waiting, 1);
    for (let at = this.outgoing.length - 1; at >= 0; at -= 1) {
      const sound = this.outgoing[at];
      if (sound?.id !== id) continue;
      this.outgoingSamples -= sound.pcm.length - sound.offset;
      this.outgoing.splice(at, 1);
    }
    // Only the line being made still has to remember it was dropped; for any other there is nothing left to throw away.
    if (this.making !== id) this.dropped.delete(id);
  }

  private failQueued(code: string): void {
    for (const line of this.spokenQueue.splice(0))
      this.queueSound({ id: line.id, pcm: new Int16Array(0), offset: 0, last: true, failed: code });
  }

  private queueSound(sound: Outgoing): void {
    this.outgoing.push(sound);
    this.outgoingSamples += sound.pcm.length;
  }

  /** Lines are made one at a time, in the order they were sent, and no faster than the downlink can carry them away. */
  private async drain(): Promise<void> {
    if (this.draining || this.replyState !== 'ready') return;
    this.draining = true;
    try {
      for (;;) {
        if (this.host.ended()) return;
        const next = this.spokenQueue[0];
        if (next === undefined) return;
        if (this.outgoingSamples > OUTGOING_MAX) {
          await new Promise<void>(resolve => this.host.clock.after(milliseconds(TICK_MS), resolve));
          continue;
        }
        this.spokenQueue.shift();
        await this.speakLine(next.id, next.text);
      }
    } finally {
      this.draining = false;
    }
  }

  private async speakLine(id: number, text: string): Promise<void> {
    const reply = this.host.reply;
    const hushes = this.hushes;
    const pieces = splitForSpeech(text);
    this.making = id;
    try {
      await this.speakPieces(reply, hushes, id, pieces);
    } finally {
      this.making = undefined;
      this.dropped.delete(id);
    }
  }

  private async speakPieces(
    reply: ReplySpeakerApi | undefined,
    hushes: number,
    id: number,
    pieces: readonly string[],
  ): Promise<void> {
    if (reply === undefined || pieces.length === 0) {
      this.queueSound({
        id,
        pcm: new Int16Array(0),
        offset: 0,
        last: true,
        ...(reply === undefined ? { failed: LINE_ABSENT } : {}),
      });
      return;
    }
    for (const [index, piece] of pieces.entries()) {
      let made: Awaited<ReturnType<typeof reply.speak>>;
      try {
        made = await reply.speak(piece);
      } catch {
        if (!this.host.ended() && hushes === this.hushes) {
          if (index === 0) this.said.skip(id);
          this.queueSound({ id, pcm: new Int16Array(0), offset: 0, last: true, failed: LINE_FAILED });
        }
        return;
      }
      if (this.host.ended() || hushes !== this.hushes) return;
      if (this.dropped.has(id)) return;
      const pcm = toPcm16(made.samples);
      // Milliseconds and counts only: what was said never reaches a log.
      this.host.log.info('voice.stream.spoke', {
        stream: this.host.streamId,
        line: id,
        piece: index,
        speakMs: Math.round(made.speakMs),
        audioMs: Math.round((pcm.length / SECOND) * 1000),
      });
      this.said.made(id, pcm.length);
      this.queueSound({ id, pcm, offset: 0, last: index === pieces.length - 1 });
    }
  }

  /** The next 200 ms of sound for the downlink: one line's, from as many of its pieces as fill the slot. */
  nextSound(): { readonly audio: ReplyAudio; readonly pcm: Int16Array } | undefined {
    const head = this.outgoing[0];
    if (head === undefined) return undefined;
    const pcm = new Int16Array(REPLY_AUDIO_SAMPLES);
    let filled = 0;
    let last = false;
    let failed: string | undefined;
    while (this.outgoing[0]?.id === head.id) {
      const piece = this.outgoing[0];
      if (piece === undefined) break;
      const take = Math.min(REPLY_AUDIO_SAMPLES - filled, piece.pcm.length - piece.offset);
      pcm.set(piece.pcm.subarray(piece.offset, piece.offset + take), filled);
      piece.offset += take;
      filled += take;
      this.outgoingSamples -= take;
      if (piece.offset < piece.pcm.length) break;
      this.outgoing.shift();
      if (piece.failed !== undefined) failed = piece.failed;
      if (piece.last) {
        last = true;
        break;
      }
    }
    if (last) this.dropped.delete(head.id);
    return {
      audio: { id: head.id, samples: filled, last, ...(failed === undefined ? {} : { failed }) },
      pcm: pcm.subarray(0, filled),
    };
  }
}
