/**
 * A FERRET ON ANOTHER MACHINE, from the daemon's side (FT-24 part a): which linked Tail host a ferret lives on, how a send
 * and a stop reach it, what the host may say about it, and what a revoked host leaves behind.
 *
 * THE MACHINE IS THE RECORD'S, never the host's word. `record.machine` is the host id the host KEY proved (Gate's), written by
 * the daemon when it places a ferret; a host never names a machine, so it can never claim a ferret that is another host's or
 * this machine's. {@link RemoteFerrets.claims} is that rule: a host's report (its resume heads, a settled attempt, a proof) is
 * read only for ferrets whose record says they are ITS ferrets, and dropped, with a line for the operator, for any other.
 *
 * NOTHING HERE WIDENS WHAT A DEVICE MAY DO. A stop and a send to a remote ferret reach the host only through the
 * same service entry points a local ferret's do, so the grants and the passkey step-up those routes already carry apply
 * unchanged; the host has no route of its own (its grant is `tails.link`, nothing else).
 *
 * A stop is never held for a link that is down (an owner who pressed Stop must be told it did not happen); a send is
 * (link-state holds it `prepared`, H18).
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import type { ProcessState } from '@ferretry/kernel/contract/bus';
import { type Instant, milliseconds } from '@ferretry/std';
import type {
  DeliverRequest,
  FerretId,
  HandOutcome,
  HostReturn,
  LinkChip,
  TailHostId,
} from '../../../contract/index.ts';
import type { LinkState } from '../link-state/index.ts';
import type { HostBus } from './host-bus.ts';

/** The bus name of the process a linked host runs: the kernel's `linkedKind` (host/link/lib/link-bus.ts), spelled again here because Ferrets imports no kernel internals. */
export const kindOfHost = (host: TailHostId): string => `tails@${host}`;

interface RemoteDeps {
  readonly link: LinkState;
  readonly bus: HostBus;
  /** The machine a ferret's RECORD names, or nothing for a ferret on this machine. */
  readonly machineOf: (ferret: FerretId) => TailHostId | undefined;
  /** Every machine some record names. */
  readonly machines: () => readonly TailHostId[];
  /**
   * Whether the kernel has registered this host's process (`kernel.hosted.peer(kind) !== undefined`). A host is registered ONCE,
   * the first time it links, and its peer and listeners then live as long as the daemon: a host that never linked since boot is
   * not registered, and `onState` for it is a no-op.
   */
  readonly registered: (host: TailHostId) => boolean;
  /** Hears the state of a hosted process kind now and at every change (`kernel.hosted.onState`): the one source of up and down. */
  readonly onState: (kind: string, listener: (state: ProcessState) => void) => Cancel;
  readonly clock: Pick<Clock, 'now' | 'after' | 'every'>;
  readonly say: (line: string) => void;
}

/** The launch ledger and launch number a ferret was started on, put on every act aimed at it. */
export interface LaunchBinding {
  readonly ledger: string;
  readonly launch: number;
}

/** What a stop of a remote ferret came to; `since` is the instant an unreachable machine went away. */
export type RemoteOutcome =
  | { readonly outcome: 'done' }
  /** The machine was revoked: it will not answer again, so the caller settles the record itself. */
  | { readonly outcome: 'removed' }
  | { readonly outcome: 'unreachable'; readonly since?: Instant }
  /** Sent, and no answer in time: it may still be done there. */
  | { readonly outcome: 'late' }
  /** The host cannot do it (it does not serve the method yet, or said no): the sentence says why. */
  | { readonly outcome: 'refused'; readonly reason: string };

export interface RemoteFerrets {
  /** The machine this ferret lives on, or nothing. */
  machineOf(ferret: FerretId): TailHostId | undefined;
  /** Whether the host may speak for this ferret: only when the ferret's own record names that host. */
  claims(host: TailHostId, ferret: FerretId): boolean;
  /** One attempt for a ferret on another machine, through the host's link: handed, held while the link is down, or refused. */
  send(ferret: FerretId, request: DeliverRequest): Promise<HandOutcome>;
  /** `bound`: the ledger and launch the record says it was started on: the host stops that and nothing else. */
  stop(ferret: FerretId, how: 'polite' | 'now', bound: LaunchBinding): Promise<RemoteOutcome>;
  /** The chip for this ferret's row. */
  chip(ferret: FerretId): LinkChip;
  /**
   * Subscribes to every machine a record names that the kernel has registered, once each. While some named machine is not
   * registered yet (it never linked since boot) it looks again every second; with none left to find there is no timer. Call it
   * when records are loaded and whenever a ferret is placed on a machine. A machine with no subscription counts as down.
   */
  look(): void;
  /**
   * Makes a machine's reachability known before a FIRST ferret names it: subscribes to that host when the kernel has registered
   * it (it has linked) and waits for what it held at link-up to be applied, so a start finds it up. A host the kernel has never
   * seen, or a revoked one, stays as it is (unreachable).
   */
  ensure(host: TailHostId): Promise<void>;
  /** Gate revoked this host: its held sends are refused, its chip goes, and nothing is asked of it again. */
  revoked(host: TailHostId): Promise<void>;
  /** The daemon is stopping. */
  close(): void;
}

/** How often a machine that never linked is looked for, and how a host that is up but silent is asked again. */
const LOOK_MS = 1_000;
const RETURN_RETRY_MS = 2_000;
const RETURN_TRIES = 4;

export function createRemoteFerrets(deps: RemoteDeps): RemoteFerrets {
  const subscribed = new Map<TailHostId, Cancel>();
  let timer: Cancel | undefined;
  /** The pause before the one more try of a host that is up but could not say what it holds, and how many tries it gets. */
  const retrying = new Map<TailHostId, Cancel>();
  const tries = new Map<TailHostId, number>();
  /** What link-state was last told per host, so a repeat is not told again. */
  const told = new Map<TailHostId, boolean>();
  /** One host's changes are applied one at a time, in the order they were heard. */
  const chains = new Map<TailHostId, Promise<void>>();
  const removed = new Set<TailHostId>();

  /** What the host holds, cut down to the ferrets its own record claims: it cannot report on any other. */
  const claimed = (host: TailHostId, back: HostReturn): HostReturn => {
    const resume = back.resume.filter(item => deps.machineOf(item.ferretId) === host);
    // One line however many: a host may name thousands of ferrets in one answer, on every link.
    const foreign = back.resume.find(item => deps.machineOf(item.ferretId) !== host);
    if (foreign !== undefined)
      deps.say(
        `remote: host ${host} reported on ${back.resume.length - resume.length} ferrets that are not its own (first: ${foreign.ferretId}); dropped`,
      );
    return { boot: back.boot, resume };
  };

  const apply = async (host: TailHostId, up: boolean): Promise<void> => {
    if (removed.has(host)) return;
    if (!up) return await deps.link.linkDown(host);
    const back = await deps.bus.returned(host);
    // A revoke that landed while the host was answering stands: the answer must not make it a link again.
    if (removed.has(host)) return;
    // A host that is up but cannot say what it holds is not yet a link: it is asked again a few times, then left down until the
    // next word from its state.
    if (back === undefined) {
      told.delete(host);
      const tried = (tries.get(host) ?? 0) + 1;
      tries.set(host, tried);
      if (tried >= RETURN_TRIES) {
        tries.delete(host);
        return deps.say(
          `remote: host ${host} is up but did not say what it holds; it stays unreachable until it changes state`,
        );
      }
      retrying.set(
        host,
        deps.clock.after(milliseconds(RETURN_RETRY_MS), () => {
          retrying.delete(host);
          if (told.get(host) === undefined && !removed.has(host)) change(host, true);
        }),
      );
      return;
    }
    tries.delete(host);
    await deps.link.linkUp(host, claimed(host, back));
  };

  /**
   * Subscribes to each registered machine a record names, once (the listener is told the state now and at every change after).
   * Answers how many named machines are not registered yet.
   */
  const subscribe = (): number => {
    let unseen = 0;
    for (const host of new Set(deps.machines())) {
      if (removed.has(host) || subscribed.has(host)) continue;
      if (!deps.registered(host)) unseen += 1;
      else follow(host);
    }
    return unseen;
  };

  const follow = (host: TailHostId): void => {
    subscribed.set(
      host,
      deps.onState(kindOfHost(host), state => change(host, state === 'up')),
    );
  };

  /** Tells link-state one change of one host, after the changes already heard for it; a repeat is not told. */
  const change = (host: TailHostId, up: boolean): void => {
    if (told.get(host) === up) return;
    told.set(host, up);
    if (!up) {
      retrying.get(host)?.();
      retrying.delete(host);
      tries.delete(host);
    }
    chains.set(
      host,
      (chains.get(host) ?? Promise.resolve())
        .then(async () => await apply(host, up))
        .catch(error => deps.say(`remote: host ${host}: ${error instanceof Error ? error.message : String(error)}`)),
    );
  };

  const stop = async (ferret: FerretId, how: 'polite' | 'now', bound: LaunchBinding): Promise<RemoteOutcome> => {
    const host = deps.machineOf(ferret);
    if (host === undefined) return { outcome: 'refused', reason: 'this ferret is on this machine' };
    if (removed.has(host)) return { outcome: 'removed' };
    if (deps.link.reach(host).state !== 'up') return unreachable(host);
    const answer = await deps.bus.control(host, 'tails.stop', { ferretId: ferret, how, ...bound });
    if (answer.outcome === 'done' || answer.outcome === 'late') return { outcome: answer.outcome };
    if (answer.outcome === 'unreachable') return unreachable(host);
    if (answer.outcome === 'unsupported')
      return { outcome: 'refused', reason: 'that machine cannot run or stop ferrets yet' };
    return { outcome: 'refused', reason: answer.reason };
  };

  const unreachable = (host: TailHostId): RemoteOutcome => {
    const chip = deps.link.chip(host);
    return chip.show === 'unreachable' ? { outcome: 'unreachable', since: chip.since } : { outcome: 'unreachable' };
  };

  return {
    machineOf: deps.machineOf,
    claims: (host, ferret) => deps.machineOf(ferret) === host,
    send: async (ferret, request) => {
      const host = deps.machineOf(ferret);
      if (host === undefined) return { outcome: 'refused', reason: 'this ferret is on this machine' };
      return await deps.link.deliver(host, ferret, request);
    },
    stop,
    chip: ferret => {
      const host = deps.machineOf(ferret);
      return host === undefined ? { show: 'none' } : deps.link.chip(host);
    },
    ensure: async host => {
      if (removed.has(host)) return;
      if (!subscribed.has(host) && deps.registered(host)) follow(host);
      // What it held at link-up is applied in order after every change already heard: wait for that, so "up" is known.
      await chains.get(host);
    },
    look: () => {
      if (subscribe() === 0 || timer !== undefined) return;
      timer = deps.clock.every(milliseconds(LOOK_MS), () => {
        if (subscribe() > 0) return;
        timer?.();
        timer = undefined;
      });
    },
    revoked: async host => {
      removed.add(host);
      subscribed.get(host)?.();
      subscribed.delete(host);
      retrying.get(host)?.();
      retrying.delete(host);
      told.delete(host);
      await deps.link.forget(host);
    },
    close: () => {
      timer?.();
      timer = undefined;
      for (const cancel of [...subscribed.values(), ...retrying.values()]) cancel();
      subscribed.clear();
      retrying.clear();
    },
  };
}
