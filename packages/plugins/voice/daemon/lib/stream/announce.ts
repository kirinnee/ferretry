import { milliseconds } from '@ferretry/std';
import {
  ENTRY_RENEW_MS,
  EXIT_GRACE_MS,
  STREAM_CLOSES,
  VOICE_ENTRY_MESSAGE,
  VOICE_EXIT_MESSAGE,
  entrySendId,
  exitSendId,
} from '../../../contract/index.ts';
import type { SendResult } from './deliver.ts';
import type { StreamParts } from './session.ts';

/** How a stopped voice mode is said to the ferret: the chat's claim given up, and a lost stream's message held until its grace passes. */
export interface ExitPart {
  /** Gives the chat's claim up; `true` when one was held (the ferret was told voice mode is on). */
  readonly release: (ferretId: string) => boolean;
  /** Holds a lost stream's exit message until {@link ExitPart.expire} says it or {@link ExitPart.resume} takes it back. */
  readonly hold: (ferretId: string, session: string, run: () => void, cancel: () => void) => void;
  readonly expire: (ferretId: string) => void;
  readonly resume: (ferretId: string, session: string) => void;
}

type AnnouncerParts = Pick<StreamParts, 'send' | 'mayChat' | 'entry' | 'exit' | 'clock' | 'log' | 'streamId'>;

/**
 * WHAT ONE VOICE CHAT STREAM TELLS ITS FERRET: that voice mode is on (the entry message), and that it is off (the exit message).
 * The chat's claim (the registry's) decides WHO says either, so a second tab or device on the same chat says nothing, and each
 * is said once. Neither carries any of the person's words, so neither is audited.
 */
export class Announcer {
  private ferretId: string | undefined;
  private session: string | undefined;
  /** The person ended it (Stop, or left the chat): the device said `end` or closed normally. A dropped link is neither. */
  private byPerson = false;

  constructor(
    private readonly parts: AnnouncerParts,
    private readonly ended: () => boolean,
  ) {}

  /**
   * Voice mode was just entered: tell the ferret at once, in one message, so the grammar `instructions/voice.md` teaches is
   * switched on for this conversation. A client that named no session predates the entry message and gets the stream it always
   * had. A renewal keeps a live claim live; one that finds none (a refused first entry gave it up) takes it AND tells the
   * ferret. Returns how to stop renewing.
   */
  enter(ferretId: string, session: string | undefined): () => void {
    if (session === undefined) return () => undefined;
    this.ferretId = ferretId;
    this.session = session;
    // The same session coming back after a lost stream means that loss was a blip; another session says the old one is over first.
    this.parts.exit?.resume(ferretId, session);
    const stop = this.parts.clock.every(milliseconds(ENTRY_RENEW_MS), () => {
      if (!this.ended() && this.parts.entry?.enter(ferretId) !== false) void this.sendEntry(ferretId, session);
    });
    if (this.parts.entry?.enter(ferretId) !== false) void this.sendEntry(ferretId, session);
    return stop;
  }

  /** The device said `end`: the person stopped. Returns the close it is answered with, unchanged. */
  stopped<T>(close: T): T {
    this.byPerson = true;
    return close;
  }

  /** The device closed the socket: a normal close is the person leaving, anything else is a link that went. */
  peerClosed(code: number | undefined): void {
    if (!this.ended() && code === STREAM_CLOSES.ended.code) this.byPerson = true;
  }

  /**
   * The stream is over: voice mode stopped. A stream the person ended says so at once; one that was lost waits
   * {@link EXIT_GRACE_MS} for the device to reopen the same session (it retries inside that), and says so only if none does.
   * Only a chat that told the ferret voice mode is on says anything, and giving up the chat's claim is what makes it once.
   */
  over(): void {
    const { exit } = this.parts;
    const ferretId = this.ferretId;
    const session = this.session;
    if (exit === undefined || ferretId === undefined || session === undefined) return;
    const say = (): void => void this.sendExit(ferretId, session);
    if (this.byPerson) {
      say();
      return;
    }
    const cancel = this.parts.clock.after(milliseconds(EXIT_GRACE_MS), () => exit.expire(ferretId));
    exit.hold(ferretId, session, say, cancel);
  }

  /**
   * The chat's claim decides who sends it; the send id belongs to the voice-mode SESSION (the device keeps it across
   * reconnects), so a stream that drops and reopens inside the claim's lease is not a second message. A refusal is not fatal:
   * the person can still talk, the typed instruction is in the ferret's static layer either way, and the claim is given up so
   * the next to enter sends it.
   */
  private async sendEntry(ferretId: string, session: string): Promise<void> {
    if (this.ended() || this.parts.send === undefined || !this.parts.mayChat()) {
      this.parts.entry?.leave(ferretId);
      return;
    }
    let result: SendResult;
    try {
      result = await this.parts.send(ferretId, VOICE_ENTRY_MESSAGE, entrySendId(session));
    } catch {
      result = { ok: false, code: 'send_refused' };
    }
    if (!result.ok) {
      this.parts.entry?.leave(ferretId);
      this.parts.log.info('voice.stream.entry_refused', { stream: this.parts.streamId, code: result.code });
      return;
    }
    // Not audited: it is a fixed sentence of the machine's own, with none of the person's words, and a reconnect sends it again.
    this.parts.log.info('voice.stream.entered', { stream: this.parts.streamId });
  }

  private async sendExit(ferretId: string, session: string): Promise<void> {
    if (this.parts.exit?.release(ferretId) !== true) return;
    if (this.parts.send === undefined || !this.parts.mayChat()) return;
    let result: SendResult;
    try {
      result = await this.parts.send(ferretId, VOICE_EXIT_MESSAGE, exitSendId(session));
    } catch {
      result = { ok: false, code: 'send_refused' };
    }
    this.parts.log.info(result.ok ? 'voice.stream.exited' : 'voice.stream.exit_refused', {
      stream: this.parts.streamId,
    });
  }
}
