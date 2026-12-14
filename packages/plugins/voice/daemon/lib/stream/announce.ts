/** The shared record of which voice-mode session each ferret was last told about (the registry's), so a reconnect is not a second time. */
export interface AnnouncedPart {
  /** `true` when this session is the one the ferret was last told about. */
  readonly has: (ferretId: string, session: string) => boolean;
  readonly mark: (ferretId: string, session: string) => void;
}

/**
 * THE ON MARKER, CARRIED ONCE. Nothing is sent when voice mode starts or stops. The first SPOKEN turn of a voice-mode session
 * carries `(voice mode on) ` in front of its `(voice) ` words, so the ferret learns voice mode is on from a message that has the
 * person's own words in it. The session is the id the device names at stream start and keeps across reconnects. A turn counts as
 * announced only once its send succeeded, so a refused first turn leaves the next turn to carry the marker. Voice mode is off by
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

  /** Whether the next spoken turn should carry the ON marker. */
  pending(): boolean {
    const { ferretId, session } = this;
    if (ferretId === undefined || session === undefined || this.told) return false;
    return this.part?.has(ferretId, session) !== true;
  }

  /** A spoken turn that carried the marker was handed over. */
  announced(): void {
    const { ferretId, session } = this;
    if (ferretId === undefined || session === undefined) return;
    this.told = true;
    this.part?.mark(ferretId, session);
  }
}
