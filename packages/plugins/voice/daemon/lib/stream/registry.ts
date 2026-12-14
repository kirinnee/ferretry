import { KeptStore } from './kept.ts';

/** How long a ferret's last announced session stands without a spoken turn: past it the next voice mode tells the ferret afresh. */
const ANNOUNCED_LEASE_MS = 3_600_000;

/** One stream per device and two per machine (design §3.1, admission), and one voice chat per ferret. */
const MACHINE_STREAMS = 2;

export type Admission =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly code: 'device_busy' | 'machine_busy' };

/** Who holds which stream right now. In memory only: a stream is as long-lived as its socket. */
export class StreamRegistry {
  private readonly devices = new Set<string>();
  private readonly ferrets = new Set<string>();
  /** Words kept because a device went silent at a send, one entry per (device, ferret), for 10 minutes (V-5). */
  readonly kept = new KeptStore();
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

  /** Whether this session is the one the ferret was last told voice mode is on in. Bounded by ferrets: one record each, swept once past its lease. */
  announcedTo(ferret: string, session: string, nowMs: number): boolean {
    for (const [held, { until }] of this.announced) if (until <= nowMs) this.announced.delete(held);
    return this.announced.get(ferret)?.session === session;
  }

  /** A spoken turn carrying the ON marker was handed over: this session is now the one the ferret knows. */
  markAnnounced(ferret: string, session: string, nowMs: number): void {
    this.announced.set(ferret, { session, until: nowMs + ANNOUNCED_LEASE_MS });
  }

  /** The one voice chat a ferret may have; `undefined` while another stream holds it. */
  claimFerret(ferret: string): (() => void) | undefined {
    if (this.ferrets.has(ferret)) return undefined;
    this.ferrets.add(ferret);
    return () => void this.ferrets.delete(ferret);
  }
}
