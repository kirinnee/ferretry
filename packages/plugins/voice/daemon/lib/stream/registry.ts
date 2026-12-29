import { PrintKeeper } from '../speaker/keep.ts';
import { KeptStore } from './kept.ts';

/** How long a ferret's last announced session stands without a spoken turn: past it the next voice mode tells the ferret afresh. */
const ANNOUNCED_LEASE_MS = 3_600_000;

/** One stream per device and two per machine (design §3.1, admission), and one voice chat per ferret. */
const MACHINE_STREAMS = 2;
/** The call sessions remembered, so that a reopening is not taken for a press. */
const SESSIONS_KEPT = 200;

export type Admission =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly code: 'device_busy' | 'machine_busy' };

/** Who holds which stream right now. In memory only: a stream is as long-lived as its socket. */
export class StreamRegistry {
  private readonly devices = new Set<string>();
  private readonly ferrets = new Set<string>();
  private readonly sessions = new Set<string>();
  private readonly live = new Set<{ madeRoom(sentence: string): void }>();
  /** Words kept because a device went silent at a send, one entry per (device, ferret), for 10 minutes (V-5). */
  readonly kept = new KeptStore();
  /** The speaker print of a stream that ended, kept for its voice-mode session's next stream (in memory, 10 minutes). */
  readonly prints = new PrintKeeper();
  /** Per ferret, the voice-mode session it was last told about and until when that stands. */
  private readonly announced = new Map<string, { readonly session: string; readonly until: number }>();

  /** Whether a stream from this device would be taken, without taking it (so the upgrade can answer 429 first). */
  wouldAdmit(device: string): 'ok' | 'device_busy' | 'machine_busy' {
    if (this.devices.has(device)) return 'device_busy';
    return this.devices.size >= MACHINE_STREAMS ? 'machine_busy' : 'ok';
  }

  admit(device: string): Admission {
    const verdict = this.wouldAdmit(device);
    if (verdict !== 'ok') return { ok: false, code: verdict };
    this.devices.add(device);
    return { ok: true, release: () => void this.devices.delete(device) };
  }

  /**
   * Whether opening this stream is a person's PRESS: a dictation or a test always is, a call only the first time its session is seen. The page
   * opens the same session again by itself after a cut, and an ending for lack of memory must not be forgotten by that.
   */
  isPress(start: { readonly purpose: string; readonly session?: string | undefined }): boolean {
    if (start.purpose !== 'chat') return true;
    if (start.session === undefined || this.sessions.has(start.session)) return false;
    this.sessions.add(start.session);
    for (const oldest of this.sessions) {
      if (this.sessions.size <= SESSIONS_KEPT) break;
      this.sessions.delete(oldest);
    }
    return true;
  }

  /** A stream that is open until the answer is called. */
  opened(stream: { madeRoom(sentence: string): void }): () => void {
    this.live.add(stream);
    return () => void this.live.delete(stream);
  }

  /** How many streams are open now. */
  get streams(): number {
    return this.live.size;
  }

  /** Every open stream says this sentence and ends: voice gives its memory back. */
  makeRoom(sentence: string): void {
    for (const stream of [...this.live])
      try {
        stream.madeRoom(sentence);
      } catch {
        // One stream that cannot be told keeps neither the others from hearing it nor voice from ending.
      }
  }

  /**
   * A spoken turn of this session is about to be sent: `true` when it is the one to carry the ON marker (the ferret was not
   * told this session), `false` when the ferret already knows it. Either way the session is now the one the ferret knows, and
   * its lease starts over, so a session that keeps speaking is never forgotten. Bounded by ferrets: one record each, swept once past its lease.
   */
  claimAnnounced(ferret: string, session: string, nowMs: number): boolean {
    for (const [held, { until }] of this.announced) if (until <= nowMs) this.announced.delete(held);
    const told = this.announced.get(ferret)?.session === session;
    this.announced.set(ferret, { session, until: nowMs + ANNOUNCED_LEASE_MS });
    return !told;
  }

  /** The turn that carried the marker was not handed over: the ferret was not told this session after all. */
  releaseAnnounced(ferret: string, session: string): void {
    if (this.announced.get(ferret)?.session === session) this.announced.delete(ferret);
  }

  /** The one voice chat a ferret may have; `undefined` while another stream holds it. */
  claimFerret(ferret: string): (() => void) | undefined {
    if (this.ferrets.has(ferret)) return undefined;
    this.ferrets.add(ferret);
    return () => void this.ferrets.delete(ferret);
  }
}
