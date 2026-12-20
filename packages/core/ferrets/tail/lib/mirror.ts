/**
 * THE DAEMON'S MIRROR of the Tail hosts' logs (FT-7b "Tail Sync"). The log lives in the Tail host's own store, on its own
 * machine; the daemon keeps only this window per ferret, filled over the link, and serves the TailFeed from it.
 *
 * RESUME BY VERSION. When a link comes up (again) the mirror asks the host what it holds (`tails.resume`), then follows each
 * ferret's stream FROM THE VERSION IT ALREADY HAS. The host answers with what is newer, or with one reset page when its window
 * no longer reaches back that far; either way a subscriber hears records it has not seen, or a `reset` that says to drop what
 * it holds. A drop and a return therefore cost exactly the records written meanwhile: none lost, none twice (H17).
 *
 * The mirror is memory only on purpose: a daemon that restarts has nothing to lose, and its first resume rebuilds every
 * window from the host in one reset page each.
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import type { BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import { milliseconds } from '@ferretry/std';
import type { RegisterSnapshot, TailFeed } from '../../contract/index.ts';
import { parseSavedRegisters } from '../../daemon/lib/tail/registers.ts';
import { type HeadWire, type TailsApi, WireRecordSchema, fromWire, tailTopic } from './api.ts';
import { createTailFeed } from './feed.ts';
import { type TailWindow, type WindowLimits, createTailWindow } from './window.ts';
import { z } from 'zod';

/** How long a stream the host ended on a live link waits before it is followed again. */
export const REFOLLOW_MS = 1_000;

export interface TailMirrorDeps {
  /** A request id nobody has used on this bus: every call here is `none`, and a repeated id would be answered from memory. */
  readonly newId: () => BusRequestId;
  readonly clock: Pick<Clock, 'after'>;
  readonly window?: WindowLimits;
  /** A ferret's registers changed (or were first learned on a return). */
  readonly onRegisters?: (ferret: string, registers: RegisterSnapshot) => void;
}

export interface TailMirror {
  readonly feed: TailFeed;
  /** A link is up: ask what the host holds and follow every ferret from the version held. `false`: the host did not answer. */
  link(peer: BusPeer<TailsApi>): Promise<boolean>;
  /** The link is down. What was mirrored stays readable. */
  unlink(): void;
  /** Tell the host to tail a ferret's transcript, now and after every return of its link. */
  attach(ferret: string, harness: string, file: string): Promise<HeadWire | null | undefined>;
  detach(ferret: string): Promise<void>;
  registers(ferret: string): RegisterSnapshot | undefined;
  linked(): boolean;
}

interface Followed {
  readonly window: TailWindow;
  attach?: { readonly harness: string; readonly file: string };
  registers?: RegisterSnapshot;
  stream?: Cancel;
  retry?: Cancel;
}

const EventShape = z.object({ ferretId: z.string(), registers: z.string() });
const PageShape = z.object({ records: z.array(WireRecordSchema) });

export function createTailMirror(deps: TailMirrorDeps): TailMirror {
  const ferrets = new Map<string, Followed>();
  let peer: BusPeer<TailsApi> | undefined;
  let stops: Cancel[] = [];

  const entryOf = (ferret: string): Followed => {
    const held = ferrets.get(ferret);
    if (held !== undefined) return held;
    const entry: Followed = { window: createTailWindow(deps.window) };
    ferrets.set(ferret, entry);
    return entry;
  };

  const learn = (ferret: string, entry: Followed, saved: string): void => {
    entry.registers = parseSavedRegisters(saved);
    deps.onRegisters?.(ferret, entry.registers);
  };

  const quiet = (entry: Followed): void => {
    entry.stream?.();
    entry.retry?.();
    entry.stream = undefined;
    entry.retry = undefined;
  };

  const follow = async (via: BusPeer<TailsApi>, ferret: string, entry: Followed): Promise<void> => {
    quiet(entry);
    const warmed = await via.call(deps.newId(), 'tails.warm', { ferretId: ferret });
    if (peer !== via) return;
    if (!warmed.ok) {
      // The host holds its records back while it cannot mask them (`masks-unavailable`) and answers again once it can.
      entry.retry = deps.clock.after(milliseconds(REFOLLOW_MS), () => void follow(via, ferret, entry));
      return;
    }
    const head = entry.window.head();
    entry.stream = via.open(
      tailTopic(ferret),
      head === undefined ? 'none' : { epoch: head.epoch, seq: head.seq },
      event => {
        if (event.kind === 'item') {
          const parsed = WireRecordSchema.safeParse(event.body);
          if (parsed.success) entry.window.push(fromWire(parsed.data));
        } else if (event.kind === 'reset') {
          const parsed = PageShape.safeParse(event.page);
          if (parsed.success) entry.window.reset(parsed.data.records.map(fromWire));
        } else {
          entry.stream = undefined;
          // The host ended the stream on a link that is still up (busy): follow again, from the version held then. A host
          // that does not serve this ferret at all (unknown-method) is not asked again until the next return of the link.
          if (peer === via && event.error?.code !== 'unknown-method')
            entry.retry = deps.clock.after(milliseconds(REFOLLOW_MS), () => void follow(via, ferret, entry));
        }
      },
    );
  };

  const attachOn = async (
    via: BusPeer<TailsApi>,
    ferret: string,
    entry: Followed,
  ): Promise<HeadWire | null | undefined | 'held'> => {
    if (entry.attach === undefined) return undefined;
    const attached = await via.call(deps.newId(), 'tails.attach', { ferretId: ferret, ...entry.attach });
    if (attached.ok) return attached.value;
    // The host would not start this tail because it cannot mask yet: that passes, so it is asked again. Any other refusal stands.
    return attached.error.code === 'refused' && attached.error.reason === 'masks-unavailable' ? 'held' : undefined;
  };

  const reattach = async (via: BusPeer<TailsApi>, ferret: string, entry: Followed): Promise<void> => {
    if (peer !== via || ferrets.get(ferret) !== entry) return;
    const head = await attachOn(via, ferret, entry);
    if (peer !== via) return;
    if (head === 'held')
      entry.retry = deps.clock.after(milliseconds(REFOLLOW_MS), () => void reattach(via, ferret, entry));
    else if (head !== undefined) await follow(via, ferret, entry);
  };

  return {
    feed: createTailFeed({ get: ferret => ferrets.get(ferret)?.window }),
    link: async via => {
      for (const stop of stops) stop();
      for (const entry of ferrets.values()) quiet(entry);
      peer = via;
      stops = [
        via.onEvent('tails.registers', body => {
          const parsed = EventShape.safeParse(body);
          const entry = parsed.success ? ferrets.get(parsed.data.ferretId) : undefined;
          if (parsed.success && entry !== undefined) learn(parsed.data.ferretId, entry, parsed.data.registers);
        }),
      ];
      const resumed = await via.call(deps.newId(), 'tails.resume', null);
      if (!resumed.ok || peer !== via) return false;
      const held = new Map(resumed.value.ferrets.map(item => [item.ferretId, item]));
      // A ferret the host no longer holds (it restarted and lost its roster) is attached again from what is remembered.
      const waiting = new Set<string>();
      await Promise.all(
        [...ferrets]
          .filter(([ferret]) => !held.has(ferret))
          .map(async ([ferret, entry]) => {
            if ((await attachOn(via, ferret, entry)) === 'held') {
              waiting.add(ferret);
              entry.retry = deps.clock.after(milliseconds(REFOLLOW_MS), () => void reattach(via, ferret, entry));
            }
          }),
      );
      for (const item of held.values()) learn(item.ferretId, entryOf(item.ferretId), item.registers);
      await Promise.all(
        [...ferrets].filter(([ferret]) => !waiting.has(ferret)).map(([ferret, entry]) => follow(via, ferret, entry)),
      );
      return true;
    },
    unlink: () => {
      peer = undefined;
      for (const stop of stops) stop();
      stops = [];
      for (const entry of ferrets.values()) quiet(entry);
    },
    attach: async (ferret, harness, file) => {
      const entry = entryOf(ferret);
      entry.attach = { harness, file };
      const via = peer;
      if (via === undefined) return undefined;
      const head = await attachOn(via, ferret, entry);
      // A host that would not start this tail (it could not mask yet) is asked again until it does.
      if (head === 'held' && peer === via) {
        entry.retry?.();
        entry.retry = deps.clock.after(milliseconds(REFOLLOW_MS), () => void reattach(via, ferret, entry));
      }
      // A link's return already follows what the host held; only a ferret not yet streamed is followed here.
      if (head === 'held') return undefined;
      if (head !== undefined && peer === via && entry.stream === undefined) await follow(via, ferret, entry);
      return head;
    },
    detach: async ferret => {
      const entry = ferrets.get(ferret);
      if (entry === undefined) return;
      quiet(entry);
      ferrets.delete(ferret);
      if (peer !== undefined) await peer.call(deps.newId(), 'tails.detach', { ferretId: ferret });
    },
    registers: ferret => ferrets.get(ferret)?.registers,
    linked: () => peer !== undefined,
  };
}
