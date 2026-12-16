import type { Clock } from '@ferretry/kernel/contract';
import type { StreamStart } from '../../../contract/index.ts';
import {
  SPEAKER_ASK_SENTENCE,
  type SpeakerDropCode,
  type SpeakerEmbedder,
  type SpeakerFrame,
  type SpeakerLockState,
  type SpeakerSnapshot,
  type SpeakerVerdict,
} from '../../../contract/speaker.ts';
import { SpeakerLock } from '../speaker/lock.ts';
import { TurnEmbedding, type TurnVoice } from '../speaker/turn-embedding.ts';

/**
 * THE SPEAKER LOCK OF ONE STREAM (owner order 2026-12-15): what `session.ts` talks to. It owns the lock (the matcher in
 * `../speaker/`), the one embed queue of the stream and the open turn's accumulator, and answers four questions the session
 * has: "feed this audio" (while a turn is open), "embed the rest" (beside the decode), "is this turn the caller's" and "what does
 * the snapshot say". Chat streams only. Off, or not available on this machine: every call is a no-op and every turn is heard.
 *
 * Nothing here logs a word or a vector: counts and codes only. The voiceprint dies with this object.
 */

type Mode = 'inactive' | 'off' | 'active' | 'unavailable';

/** The stream keeps about 0.3 s of audio on each side of the voice: what its turns hold beyond the speech itself. */
const MARGIN_SECONDS = 0.6;

/** An embedder that fails this many turns in a row is given up on for the rest of the call (the page then says so once). */
const FAILURES_MAX = 3;

/** What the gate takes from the stream's own parts (so `session.ts` hands them over whole). */
export interface SpeakerGateParts {
  /** `undefined` when this machine has no speaker embedder: the lock is `unavailable`. */
  readonly speaker?: SpeakerEmbedder;
  readonly clock: Pick<Clock, 'nowMs'>;
  readonly streamId: string;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
}

export class SpeakerGate {
  private mode: Mode = 'inactive';
  private lock: SpeakerLock | undefined;
  /** The page sent `speaker` in its start record, so it reads the snapshot key; an older page gets none. */
  private reports = false;
  private speaks = false;
  private ready: Promise<void> = Promise.resolve();
  private queue: Promise<unknown> = Promise.resolve();
  private current: TurnEmbedding | undefined;
  private verdict: { readonly turn: number; readonly verdict: SpeakerVerdict } | undefined;
  /** The open turn: its number, and whether it began while the reply was playing. */
  private turn = 0;
  private overReply = false;
  private failures = 0;
  private embedMs = 0;

  constructor(
    private readonly parts: SpeakerGateParts,
    /** Says a line in the machine's reply voice; only called when the stream asked for it. */
    private readonly say: (text: string) => void,
  ) {}

  /** The start record decides whether the lock runs: chat streams only, and only unless the person turned it off. */
  begin(start: StreamStart): void {
    if (start.purpose !== 'chat') return;
    this.reports = start.speaker !== undefined;
    this.speaks = start.reply === 'machine';
    if (start.speaker === 'off') this.mode = 'off';
    else if (this.parts.speaker === undefined) this.giveUp('no_embedder');
    else {
      this.mode = 'active';
      this.lock = new SpeakerLock();
    }
  }

  /** Loads the model now (the stream is about to listen), so the first turn does not pay for it. */
  probe(): void {
    const embedder = this.parts.speaker;
    if (this.mode !== 'active' || embedder === undefined) return;
    this.ready = embedder.available().then(
      available => {
        if (!available.ok) this.giveUp(available.sentence);
      },
      () => this.giveUp('probe_failed'),
    );
  }

  /** A turn is open: its audio is fed here as it is heard. */
  openTurn(turn: number, overReply: boolean): void {
    this.current?.cancel();
    this.current = undefined;
    if (this.mode !== 'active') return;
    this.verdict = undefined;
    this.turn = turn;
    this.overReply = overReply;
    this.current = new TurnEmbedding(
      samples => this.embed(samples),
      voice => this.early(turn, voice),
    );
  }

  /** More of the open turn's audio. */
  feed(samples: Float32Array): void {
    this.current?.push(samples);
  }

  /** The open turn is given up (it failed). */
  cancelTurn(): void {
    this.current?.cancel();
    this.current = undefined;
  }

  /** The stream is over: nothing more is embedded, and the voiceprint is released with the lock. */
  end(): void {
    this.cancelTurn();
    this.lock = undefined;
  }

  /**
   * The audio of the turn not handed over yet, then its end: the turn's voice. Runs beside the decode. `undefined` when the lock
   * is not running or the embedder failed (the turn is then heard as it was before the lock existed).
   */
  async embedRest(rest: Float32Array): Promise<TurnVoice | undefined> {
    const current = this.current;
    this.current = undefined;
    if (current === undefined) return undefined;
    const began = this.parts.clock.nowMs();
    try {
      const voice = await current.finish(rest);
      this.failures = 0;
      this.embedMs = this.parts.clock.nowMs() - began;
      return this.mode === 'active' ? voice : undefined;
    } catch {
      if (this.mode !== 'active') return undefined;
      this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, code: 'embed_failed' });
      this.failures += 1;
      if (this.failures >= FAILURES_MAX) this.giveUp('embed_failed');
      return undefined;
    }
  }

  /**
   * The drop code of the turn that just ended (at `atMs` on the stream clock, with these final words) when the lock does not let
   * it through; `undefined` lets it through.
   */
  judge(voice: TurnVoice | undefined, atMs: number, words: string): SpeakerDropCode | undefined {
    const lock = this.lock;
    if (voice === undefined || lock === undefined || this.mode !== 'active') return undefined;
    const seconds = Math.max(0, voice.seconds - MARGIN_SECONDS);
    const judgement = lock.judge({ embedding: voice.embedding, seconds, atMs, overReply: this.overReply, words });
    this.verdict = { turn: this.turn, verdict: judgement.verdict };
    this.parts.log.info('voice.stream.speaker', {
      stream: this.parts.streamId,
      turn: this.turn,
      lock: lock.state,
      verdict: judgement.verdict,
      ...(judgement.score === undefined ? {} : { score: Math.round(judgement.score * 100) / 100 }),
      ms: this.embedMs,
    });
    if (judgement.asked !== undefined) {
      this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, ask: judgement.asked });
      if (this.speaks) this.say(SPEAKER_ASK_SENTENCE);
    }
    return judgement.code;
  }

  /** The person's answer to the open question (a stale id changes nothing). */
  answer(frame: SpeakerFrame): void {
    if (this.mode !== 'active' || this.lock === undefined) return;
    const applied = this.lock.answer(frame.ask, frame.answer, this.parts.clock.nowMs());
    this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, answer: frame.answer, applied });
  }

  /** `snapshot` as the key of a snapshot: nothing for a stream whose page did not ask for it. */
  key(turn: number): { readonly speaker?: SpeakerSnapshot } {
    const speaker = this.snapshot(turn);
    return speaker === undefined ? {} : { speaker };
  }

  /** The `speaker` key of the snapshot for `turn`; `undefined` for a stream whose page did not ask for it. */
  snapshot(turn: number): SpeakerSnapshot | undefined {
    if (!this.reports) return undefined;
    const lock: SpeakerLockState =
      this.mode === 'off' ? 'off' : this.mode === 'unavailable' ? 'unavailable' : (this.lock?.state ?? 'learning');
    const ask = this.mode === 'active' ? this.lock?.ask : undefined;
    return {
      lock,
      ...(this.verdict?.turn === turn ? { verdict: this.verdict.verdict } : {}),
      ...(ask === undefined ? {} : { ask }),
    };
  }

  /** The early verdict for the open turn, from what has been heard so far. */
  private early(turn: number, voice: TurnVoice): void {
    if (this.lock === undefined || this.mode !== 'active') return;
    this.verdict = { turn, verdict: this.lock.peek(voice.embedding) };
  }

  /** Every embed of the stream goes through here, one at a time, after the model has loaded. */
  private embed(samples: Float32Array): Promise<Float32Array> {
    const run = this.queue.then(async () => {
      await this.ready;
      const embedder = this.parts.speaker;
      if (this.mode !== 'active' || embedder === undefined) throw new Error('speaker lock is not running');
      return await embedder.embed(samples);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The lock cannot run here: every turn is heard as before, and the reason is logged once. */
  private giveUp(reason: string): void {
    if (this.mode === 'unavailable') return;
    this.mode = 'unavailable';
    this.lock = undefined;
    this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, lock: 'unavailable', reason });
  }
}
