/**
 * THE ONE PLACE "THE WAY YOU CHOSE GETS NO ANSWER" IS A FACT, for the shell's lines and this plugin's own escape line alike.
 *
 * Over a narrowed way ("Tunnel only", "WebRTC only", "Direct only", "Relay only") no answer does not say the computer is
 * off: it may just as well be on. So while an outage on such a choice lasts, every line says what this device can truly say
 * ("can't reach X over “Tunnel only”; X may be on: try another way") and offers the press that tries another way. This
 * book keeps what that press did, so the lines never go back to the old words while the new way is tried, and never offer
 * the same press a second time:
 *
 * - idle: the fact as the choice and the connection health give it (or nothing: Auto, a healthy or unmeasured link, this
 *   device's own network gone, a computer a relay says nobody answers for, a Relay-only choice with no other way to try);
 * - trying: after the press, until the next attempt that began after it has ended, or the computer answers;
 * - spent: that attempt got no answer either: nothing more is offered for this choice and the lines say what they always did.
 */
import type { DaemonList, PairedDaemon, WayShut, WayShutSource } from '@ferretry/app';
import {
  CARRIER_PREFERENCE_LABEL,
  type CarrierPreference,
  type CarrierPreferenceStore,
} from '../../lib/carrier-preference.ts';
import type { ConnectionHealthState, DaemonConnectionHealth } from '../../lib/connection-health.ts';
import { relayOnly } from './pair-again-offer.tsx';

/** What the book reads and changes. */
export interface WayShutPorts {
  readonly preferences: Pick<CarrierPreferenceStore, 'snapshot' | 'subscribe' | 'reset' | 'set'>;
  readonly health: Pick<DaemonConnectionHealth, 'state' | 'subscribe' | 'retryNow'>;
  readonly daemons: Pick<DaemonList, 'snapshot'>;
}

/** How the way being tried reads after "Trying": the way's name, not the choice's ("Relay", not "Relay only"). */
const TRYING_NAME: Readonly<Record<CarrierPreference, string>> = {
  auto: 'Auto',
  direct: 'Direct',
  webrtc: 'WebRTC',
  tunnel: 'the tunnel',
  relay: 'Relay',
};

/** Said on the press for the one choice that has its own way back: the one press goes to Relay, which this device can reach. */
export const TUNNEL_ESCAPE_ACTION = 'Back to Relay';
/** Said on the press for every other narrowed choice: the choice is forgotten and the default walk follows. */
export const DEFAULT_ESCAPE_ACTION = 'Use the default';

/**
 * The narrowed choice whose outage is not known to be the computer's, if any. Auto walks every way; this device's own
 * network down, a healthy or unmeasured link say nothing about a way; a relay that answers "nobody is home" IS the computer
 * being off, so "Relay only" with that answer is not a way's fault; and "Relay only" for a computer reached over nothing but
 * a relay has no other way to try, so a press would change nothing and none is offered.
 */
export const wayShutChoice = (
  chosen: CarrierPreference | undefined,
  health: ConnectionHealthState,
  daemon: PairedDaemon | undefined,
): CarrierPreference | undefined => {
  if (chosen === undefined || chosen === 'auto') return undefined;
  if (health.kind !== 'reconnecting' || health.cause === 'device-offline') return undefined;
  if (chosen === 'relay' && (health.cause === 'daemon-unreachable' || daemon === undefined || relayOnly(daemon)))
    return undefined;
  return chosen;
};

type Settled =
  | {
      readonly kind: 'trying';
      /** The choice the press left, named in the words ("Tunnel only" while Relay is tried). */
      readonly from: CarrierPreference;
      readonly after: CarrierPreference | undefined;
      /** The attempt count when pressed: an attempt after it is the press's own. */
      readonly attempt: number;
    }
  | { readonly kind: 'spent'; readonly after: CarrierPreference | undefined };

export class WayShutBook implements WayShutSource {
  readonly #ports: WayShutPorts;
  readonly #listeners = new Map<string, Set<() => void>>();
  readonly #settled = new Map<string, Settled>();
  readonly #watching = new Map<string, () => void>();
  readonly #cache = new Map<string, { readonly key: string; readonly value: WayShut | undefined }>();
  readonly #claims = new Map<string, number>();
  readonly #claimListeners = new Set<() => void>();

  constructor(ports: WayShutPorts) {
    this.#ports = ports;
  }

  of(daemon: string): WayShut | undefined {
    const settled = this.#settled.get(daemon);
    // Spent: that press got no answer either; nothing more is offered, the lines say what they always did.
    if (settled?.kind === 'spent') return this.#keep(daemon, 'none', undefined);
    // Pressed: the line stands until there is an answer, whatever the old outage reads as under the new choice.
    if (settled?.kind === 'trying') {
      const trying = settled.after === undefined ? 'the default way' : TRYING_NAME[settled.after];
      return this.#keep(daemon, `trying|${settled.from}|${trying}`, {
        choice: CARRIER_PREFERENCE_LABEL[settled.from],
        trying,
      });
    }
    const paired = this.#ports.daemons.snapshot().daemons.find(candidate => candidate.daemon === daemon);
    const choice = wayShutChoice(this.#ports.preferences.snapshot()[daemon], this.#ports.health.state(daemon), paired);
    if (choice === undefined) return this.#keep(daemon, 'none', undefined);
    return this.#keep(daemon, `shut|${choice}`, {
      choice: CARRIER_PREFERENCE_LABEL[choice],
      act: {
        label: choice === 'tunnel' ? TUNNEL_ESCAPE_ACTION : DEFAULT_ESCAPE_ACTION,
        run: () => this.#press(daemon, choice),
      },
    });
  }

  subscribe(daemon: string, listener: () => void): () => void {
    const held = this.#listeners.get(daemon) ?? new Set<() => void>();
    this.#listeners.set(daemon, held);
    held.add(listener);
    const stops = [
      this.#ports.health.subscribe(daemon, listener),
      this.#ports.preferences.subscribe(changed => {
        if (changed === daemon) listener();
      }),
    ];
    return () => {
      held.delete(listener);
      for (const stop of stops) stop();
    };
  }

  claim(daemon: string): () => void {
    this.#claims.set(daemon, (this.#claims.get(daemon) ?? 0) + 1);
    this.#tellClaims();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.#claims.get(daemon) ?? 1) - 1;
      if (left <= 0) this.#claims.delete(daemon);
      else this.#claims.set(daemon, left);
      this.#tellClaims();
    };
  }

  /** Whether a line of the shell says this for the computer now: the plugin's own line stands down. */
  claimed(daemon: string): boolean {
    return (this.#claims.get(daemon) ?? 0) > 0;
  }

  subscribeClaims(listener: () => void): () => void {
    this.#claimListeners.add(listener);
    return () => this.#claimListeners.delete(listener);
  }

  #keep(daemon: string, key: string, value: WayShut | undefined): WayShut | undefined {
    const held = this.#cache.get(daemon);
    if (held !== undefined && held.key === key) return held.value;
    this.#cache.set(daemon, { key, value });
    return value;
  }

  #tellClaims(): void {
    for (const listener of [...this.#claimListeners]) listener();
  }

  #tell(daemon: string): void {
    for (const listener of [...(this.#listeners.get(daemon) ?? [])]) listener();
  }

  #press(daemon: string, choice: CarrierPreference): void {
    const state = this.#ports.health.state(daemon);
    const after: CarrierPreference | undefined = choice === 'tunnel' ? 'relay' : undefined;
    // Marked BEFORE the choice changes: the change makes the old outage read as a new choice's, and no line may say so.
    this.#settled.set(daemon, {
      kind: 'trying',
      from: choice,
      after,
      attempt: state.kind === 'reconnecting' ? state.attempt : 0,
    });
    this.#watch(daemon);
    this.#tell(daemon);
    if (after === undefined) this.#ports.preferences.reset(daemon);
    else this.#ports.preferences.set(daemon, after);
    this.#ports.health.retryNow(daemon);
  }

  /** While a press is being tried or has been spent, follow the connection and the choice to know when that ends. */
  #watch(daemon: string): void {
    if (this.#watching.has(daemon)) return;
    const advance = (): void => {
      const settled = this.#settled.get(daemon);
      if (settled === undefined) {
        this.#unwatch(daemon);
        return;
      }
      const state = this.#ports.health.state(daemon);
      const chosen = this.#ports.preferences.snapshot()[daemon];
      // The computer answered (or there is nothing to retry), or the person chose something else: the press is over.
      if (state.kind !== 'reconnecting' || chosen !== settled.after) {
        this.#settled.delete(daemon);
        this.#unwatch(daemon);
        this.#tell(daemon);
        return;
      }
      // An attempt that began after the press has ended with no answer: nothing more is offered for this choice.
      if (settled.kind === 'trying' && state.attempt > settled.attempt && state.nextAttemptAt !== null) {
        this.#settled.set(daemon, { kind: 'spent', after: settled.after });
        this.#tell(daemon);
      }
    };
    const stops = [this.#ports.health.subscribe(daemon, advance), this.#ports.preferences.subscribe(() => advance())];
    this.#watching.set(daemon, () => {
      for (const stop of stops) stop();
    });
  }

  #unwatch(daemon: string): void {
    this.#watching.get(daemon)?.();
    this.#watching.delete(daemon);
  }
}
