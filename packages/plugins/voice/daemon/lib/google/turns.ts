import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds, seconds } from '@ferretry/std';
import { VoiceEngineError, type VoiceTranscription, type VoiceTurn } from '../../../contract/index.ts';
import type { RequestThread } from '../engine/ports.ts';
import { SPEECH_SAMPLE_RATE } from '../engine/protocol.ts';
import type { GoogleCall, GoogleReply } from './protocol.ts';

export type GoogleThread = RequestThread<GoogleCall, GoogleReply & { readonly ok: true }>;

/** How long a turn waits for another stream's turn to end before it gives up (turns are seconds long). */
const OPEN_WAIT = seconds(5);

const HOST_ENDED = (): TurnUnavailable => new TurnUnavailable('That voice engine was just restarted; say it again.');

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
  private readonly idlers: (() => void)[] = [];
  private readonly waiting: { readonly grant: (turn: GoogleTurn) => void; readonly refuse: () => void }[] = [];
  /** Set the moment the host is ended: nothing queued or opened after that is ever leased this host. */
  private hostEnded = false;

  constructor(
    private readonly thread: GoogleThread,
    private readonly clock: Pick<Clock, 'after'>,
    /** Ends this host (and what is loaded in it) now: the engine loads a new one at its next use. */
    private readonly end: () => void,
  ) {}

  /** Ends the host, and with it every lease still queued for it: a chat waiting its turn never reaches a transcriber that may hold the last chat's words. */
  private abandon = (): void => {
    if (this.hostEnded) return;
    this.hostEnded = true;
    for (const waiter of this.waiting.splice(0)) waiter.refuse();
    this.end();
  };

  /** Whether a turn holds the line now: the engine is not swapped under it. */
  get busy(): boolean {
    return this.active !== undefined;
  }

  /** Resolves once nobody holds the line and nobody waits for it (a line handed on to a waiter is not idle): when the engine may be swapped. */
  async idle(): Promise<void> {
    if (this.active === undefined) return;
    await new Promise<void>(resolve => this.idlers.push(resolve));
  }

  async open(): Promise<VoiceTurn> {
    if (this.hostEnded) throw HOST_ENDED();
    if (this.active === undefined) return this.lease();
    let cancel: (() => void) | undefined;
    let entry: (typeof this.waiting)[number] | undefined;
    let granted: GoogleTurn | undefined;
    const turn = new Promise<'free' | 'ended'>(resolve => {
      entry = {
        grant: next => {
          granted = next;
          resolve('free');
        },
        refuse: () => resolve('ended'),
      };
      this.waiting.push(entry);
    });
    const late = new Promise<'late'>(resolve => {
      cancel = this.clock.after(milliseconds(OPEN_WAIT), () => resolve('late'));
    });
    const first = await Promise.race([turn, late]);
    cancel?.();
    // A lease handed over in the instant the wait ran out is already this caller's (it holds the line): it is used, never dropped.
    if (granted !== undefined) return granted;
    if (first === 'late') {
      this.waiting.splice(this.waiting.indexOf(entry as (typeof this.waiting)[number]), 1);
      throw new TurnUnavailable('Another voice chat is still being turned into words.');
    }
    throw HOST_ENDED();
  }

  /** Takes the line for a new turn: from this moment nobody else can. */
  private lease(): GoogleTurn {
    const next = new GoogleTurn(this.thread, this.abandon, () => this.release(next));
    this.active = next;
    return next;
  }

  /** The line passes to the next waiter in ONE step (it is leased to them before they are woken), so it is never free for a third opener to take. */
  private release(turn: GoogleTurn): void {
    if (this.active !== turn) return;
    this.active = undefined;
    const next = this.waiting.shift();
    if (next !== undefined) next.grant(this.lease());
    else for (const idler of this.idlers.splice(0)) idler();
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
      // A flush that failed leaves the transcriber holding this chat's words: that host is ended, never leased to the next chat - even if a cancel slipped in after the call failed.
      if (!(error instanceof TurnUnavailable)) this.abandon();
      throw error;
    } finally {
      this.close();
    }
  }

  cancel(): void {
    if (this.over) return;
    if (this.flying > 0) {
      // The host is ended BEFORE the line is freed: whoever is queued for it is refused, not woken onto a host whose call is still out.
      this.abandon();
      this.close();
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
