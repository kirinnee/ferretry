import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds, seconds } from '@ferretry/std';
import { VoiceEngineError, type VoiceTranscription, type VoiceTurn } from '../../../contract/index.ts';
import type { RequestThread } from '../engine/ports.ts';
import { SPEECH_SAMPLE_RATE } from '../engine/protocol.ts';
import type { GoogleCall, GoogleReply } from './protocol.ts';

export type GoogleThread = RequestThread<GoogleCall, GoogleReply & { readonly ok: true }>;

/** How long a turn waits for another stream's turn to end before it gives up (turns are seconds long). */
const OPEN_WAIT = seconds(5);

/** The turn was given up (or another stream's turn kept the engine too long): the caller's turn is lost, never the engine. */
export class TurnUnavailable extends Error {
  constructor(sentence: string) {
    super(sentence);
    this.name = 'TurnUnavailable';
  }
}

/**
 * THE TURNS OF ONE GOOGLE TRANSCRIBER. It holds ONE stream at a time (finishing one is what lets the next begin), so the turns of
 * several voice streams take it in turn: a turn is open from its first push to its `finish` or `cancel`, and the next waits (a few
 * seconds at most) for that. `cancel` is what stops a stuck turn costing the next one anything:
 *  - between calls it only flushes the transcriber, and the engine is free at once;
 *  - with a call still in flight (a timeout) it ENDS the host, because a native call cannot be interrupted any other way. The
 *    engine starts a new host at the next use, so nobody waits for a call that will never come back.
 */
export class GoogleTurns {
  private active: GoogleTurn | undefined;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly thread: GoogleThread,
    private readonly clock: Pick<Clock, 'after'>,
    /** Ends this host (and what is loaded in it) now: the engine loads a new one at its next use. */
    private readonly abandon: () => void,
  ) {}

  async open(): Promise<VoiceTurn> {
    if (this.active !== undefined) {
      let cancel: (() => void) | undefined;
      let wake: (() => void) | undefined;
      const turn = new Promise<'free'>(resolve => {
        wake = () => resolve('free');
        this.waiting.push(wake);
      });
      const late = new Promise<'late'>(resolve => {
        cancel = this.clock.after(milliseconds(OPEN_WAIT), () => resolve('late'));
      });
      const first = await Promise.race([turn, late]);
      cancel?.();
      if (first === 'late') {
        this.waiting.splice(this.waiting.indexOf(wake as () => void), 1);
        throw new TurnUnavailable('Another voice chat is still being turned into words.');
      }
    }
    const next = new GoogleTurn(this.thread, this.abandon, () => this.release(next));
    this.active = next;
    return next;
  }

  private release(turn: GoogleTurn): void {
    if (this.active !== turn) return;
    this.active = undefined;
    this.waiting.shift()?.();
  }
}

class GoogleTurn implements VoiceTurn {
  private over = false;
  private flying = 0;
  private samples = 0;

  constructor(
    private readonly thread: GoogleThread,
    private readonly abandon: () => void,
    private readonly release: () => void,
  ) {}

  private async call(request: GoogleCall): Promise<GoogleReply & { readonly ok: true }> {
    if (this.over) throw new TurnUnavailable('That turn was given up.');
    this.flying += 1;
    try {
      return await this.thread.call(request);
    } finally {
      this.flying -= 1;
    }
  }

  async push(samples: Float32Array): Promise<string | undefined> {
    if (samples.length === 0) return undefined;
    this.samples += samples.length;
    const reply = await this.call({ kind: 'push', samples });
    if (reply.kind !== 'push') throw new VoiceEngineError('load_failed', 'The speech engine answered something else.');
    return reply.words;
  }

  async finish(): Promise<VoiceTranscription> {
    try {
      const reply = await this.call({ kind: 'finish' });
      if (reply.kind !== 'finish')
        throw new VoiceEngineError('load_failed', 'The speech engine answered something else.');
      const heard = this.samples / SPEECH_SAMPLE_RATE;
      return {
        text: reply.text,
        decodeMs: reply.decodeMs,
        realTimeFactor: heard === 0 ? 0 : reply.decodeMs / 1000 / heard,
      };
    } catch (error) {
      // A flush that failed leaves the transcriber holding this chat's words: that host is ended, never leased to the next chat.
      if (!this.over) this.abandon();
      throw error;
    } finally {
      this.close();
    }
  }

  cancel(): void {
    if (this.over) return;
    if (this.flying > 0) {
      this.close();
      this.abandon();
      return;
    }
    // The line stays held until the flush has answered, and a flush that fails ends the host: its words never reach the next chat.
    this.over = true;
    this.thread.call({ kind: 'reset' }).then(
      () => this.release(),
      () => {
        this.abandon();
        this.release();
      },
    );
  }

  private close(): void {
    if (this.over) return;
    this.over = true;
    this.release();
  }
}
