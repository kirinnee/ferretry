/**
 * The shared record of which voice-mode session each ferret was last told about (the registry's), so a reconnect is not a second time.
 * `claim` is true for the ONE caller that is to carry the marker: it records the session at once (so a turn sent while the first is
 * still unacknowledged does not carry it too) and renews the record on every later spoken turn (so an active session is not forgotten).
 */
export interface AnnouncedPart {
  /** `true` when this session is the one the ferret was last told about. */
  readonly claim: (ferretId: string, session: string) => boolean;
  /** Gives the claim back: the turn that carried the marker was not handed over. */
  readonly release: (ferretId: string, session: string) => void;
}

/**
 * THE ON MARKER, CARRIED ONCE. Nothing is sent when voice mode starts or stops. The first SPOKEN turn of a voice-mode session
 * carries `(voice mode on) ` in front of its `(voice) ` words, so the ferret learns voice mode is on from a message that has the
 * person's own words in it. The session is the id the device names at stream start and keeps across reconnects. A turn takes the
 * marker when it is sent and gives it back if the send fails, so a refused first turn leaves the next turn to carry the marker. Voice mode is off by
 * default for any message that does not start with `(voice)`, so stopping says nothing.
 */
export class Announcer {
  private ferretId: string | undefined;
  private session: string | undefined;
  private told = false;

  constructor(private readonly part: AnnouncedPart | undefined) {}

  /** The chat stream has its ferret and session. A client that names no session predates the marker and gets the stream it always had. */
  begin(ferretId: string, session: string | undefined): void {
    this.ferretId = ferretId;
    this.session = session;
  }

  /** The session this stream named, for words kept to be sent later. */
  sessionId(): string | undefined {
    return this.session;
  }

  /** Whether the spoken turn about to be sent should carry the ON marker. If so, the marker is taken until `release`. */
  claim(): boolean {
    const { ferretId, session } = this;
    if (ferretId === undefined || session === undefined) return false;
    // The shared record is asked every time so it renews for a reconnect, but a stream that already carried the marker never carries it again.
    const shared = this.part?.claim(ferretId, session) ?? true;
    const carry = !this.told && shared;
    if (carry) this.told = true;
    return carry;
  }

  /** The spoken turn that carried the marker was not handed over: the next one carries it. */
  release(): void {
    const { ferretId, session } = this;
    if (ferretId === undefined || session === undefined) return;
    this.told = false;
    this.part?.release(ferretId, session);
  }
}
