/**
 * An in-memory bus pair for tests that build a REAL bus end (`BusEngine`) without a socket: a transport whose frames are
 * cloned as a wire would and arrive one microtask later, the identity and welcome of a plain hosted process, and the
 * `settle` that lets every queued delivery run. The kernel's own bus tests and a package's tests that talk over a bus
 * share it, so no package reaches into another's test folder.
 */
import type { Cancel } from '../contract/ports/clock.ts';
import type { PluginId } from '../contract/ids.ts';
import {
  BUS_LIMITS,
  BUS_PROTOCOL,
  type BuildHash,
  type BusClosed,
  type BusLimits,
  type BusRequestId,
  type HelloFrame,
  type HostPrincipal,
  type ProcessEpoch,
  type ProcessIdentity,
  type ProcessInstance,
  type ProcessKind,
  type TransportSend,
  type WelcomeFrame,
} from '../contract/bus/index.ts';
import type { SizedTransport } from '../bus/index.ts';

/** Lets every queued microtask and message run: a delivery here is one microtask hop. */
export const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

export const plugin = (name: string): PluginId => name as PluginId;
export const rid = (id: string): BusRequestId => id as BusRequestId;
export const OWNER = plugin('work');
export const OTHER = plugin('chat');
export const PRINCIPAL: HostPrincipal = { kind: 'owner' };
const BUILD = 'a'.repeat(64) as BuildHash;
export const IDENTITY: ProcessIdentity = {
  kind: 'tails' as ProcessKind,
  owner: OWNER,
  instance: 'main' as ProcessInstance,
  epoch: 1 as ProcessEpoch,
};
export const HELLO: HelloFrame = { t: 'hello', protocol: BUS_PROTOCOL, build: BUILD, identity: IDENTITY };

export function welcome(limits: Partial<BusLimits> = {}): WelcomeFrame {
  return {
    t: 'welcome',
    protocol: BUS_PROTOCOL,
    grants: { roots: [], masks: false, state: [] },
    hostMethods: ['state.read'],
    limits: { ...BUS_LIMITS, ...limits },
    budget: { crashes: 0, of: 3, windowMs: 600_000 },
  };
}

/** One end of an in-memory pair: frames are cloned (as a wire would) and arrive one microtask later. */
export class MemoryTransport<Out> implements SizedTransport<Out> {
  readonly sent: Out[] = [];
  peer: MemoryTransport<unknown> | undefined;
  full = false;
  closedWith: BusClosed | undefined;
  /** Frames a test wants the engine to think cannot be encoded. */
  unencodable: (frame: Out) => boolean = () => false;
  private readonly frames = new Set<(frame: unknown) => void>();
  private readonly drains = new Set<() => void>();
  private readonly closers = new Set<(closed: BusClosed) => void>();

  measure(frame: Out): number | undefined {
    return this.unencodable(frame) ? undefined : (JSON.stringify(frame)?.length ?? 0);
  }

  send(frame: Out): TransportSend {
    if (this.closedWith !== undefined) return 'closed';
    if (this.full) return 'full';
    this.sent.push(frame);
    const clone = structuredClone(frame);
    queueMicrotask(() => this.peer?.receive(clone));
    return 'sent';
  }

  /** What the other side hears from this one, as raw wire values (a test may send anything). */
  receive(raw: unknown): void {
    if (this.closedWith === undefined) for (const listener of [...this.frames]) listener(raw);
  }

  setFull(full: boolean): void {
    this.full = full;
    if (!full) for (const listener of [...this.drains]) listener();
  }

  onFrame(listener: (frame: unknown) => void): Cancel {
    this.frames.add(listener);
    return () => this.frames.delete(listener);
  }
  onDrain(listener: () => void): Cancel {
    this.drains.add(listener);
    return () => this.drains.delete(listener);
  }
  onClosed(listener: (closed: BusClosed) => void): Cancel {
    this.closers.add(listener);
    return () => this.closers.delete(listener);
  }
  close(closed?: BusClosed): void {
    if (this.closedWith !== undefined) return;
    this.closedWith = closed ?? { code: 'ended', sentence: 'closed' };
    for (const listener of [...this.closers]) listener(this.closedWith);
    const peer = this.peer;
    queueMicrotask(() => peer?.close());
  }
}
