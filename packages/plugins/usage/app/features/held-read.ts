import { heldRead, holdRead } from '@ferretry/kernel/manifest';
import type { z } from 'zod';
import type { UsageClient } from '../shell.ts';

/**
 * ONE READ OF A ROUTE THAT NAMES ITS ANSWER BY A TAG (Context, and the Pack of Time). The page keeps what it last held and asks
 * "has it changed?": a `304` is the answer it already has, parsed once. Only these two routes do this; every other usage route
 * is a plain call.
 *
 * The parsed answer is remembered by the body it was parsed from, so an unchanged read gives back THE SAME OBJECT: nothing is
 * drawn again, and focus and scroll stay. That memory dies with the body (a WeakMap), so it holds nothing the held store has let
 * go of. The store itself is the kernel's per-client memory one: at most 64 reads and 4 MiB of bodies, whatever is clicked through.
 */
export interface TaggedRead<T> {
  readonly value: T;
  /** The daemon said this is the answer already held. */
  readonly unchanged: boolean;
  /** When the page got the whole answer (its own clock): a live edge grows from here, never from the daemon's. */
  readonly wholeAt: number;
}

interface Parsed {
  readonly value: unknown;
  readonly at: number;
  /** `Date.now() - performance.now()` when it was parsed: it moves only when the device's clock was set. */
  readonly skew: number;
}

const parsedOf = new WeakMap<object, Parsed>();

/** A device clock set by more than this since the answer came makes "elapsed since then" untrue: the next read is whole. */
const CLOCK_SET_MS = 5_000;

const skewOf = (now: () => number): number => now() - performance.now();

export interface TaggedInit {
  readonly params: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
  /** The query the held read is keyed by, when it differs from the one sent (a recompute sends `fresh` and is held as the plain read). */
  readonly heldQuery?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal | undefined;
}

/**
 * `whole` is a read a person asked for (Retry, Recompute) or one that must not be answered from what is held: a plain call, no tag,
 * exactly as before. Every read keeps `quiet: true`: the page reads on its own, and a passkey prompt waits for something the person does.
 *
 * A whole read REPLACES what is held for the plain read, under a tag no daemon names ("pressed"): the next poll is whole again and
 * tagged after that. Left alone, the old body and tag would stay, and a daemon that still answers the old tag after a recompute would
 * bring the old numbers back as "unchanged".
 */
export async function readTagged<T>(
  client: UsageClient,
  route: string,
  init: TaggedInit,
  schema: z.ZodType<T>,
  whole: boolean,
  now: () => number = Date.now,
): Promise<TaggedRead<T>> {
  const common = {
    params: init.params,
    ...(init.query === undefined ? {} : { query: init.query }),
    quiet: true,
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  };
  const readWhole = async (): Promise<TaggedRead<T>> => {
    const body = await client.call(route, common);
    const value = schema.parse(body);
    const at = now();
    if (typeof body === 'object' && body !== null) {
      parsedOf.set(body, { value, at, skew: skewOf(now) });
      const heldQuery = init.heldQuery ?? init.query;
      await holdRead(
        client,
        route,
        { params: init.params, ...(heldQuery === undefined ? {} : { query: heldQuery }) },
        { etag: '"pressed"', body },
      );
    }
    return { value, unchanged: false, wholeAt: at };
  };
  if (whole) return await readWhole();
  const read = await heldRead<unknown>(client, route, common);
  const body = read.body;
  if (typeof body !== 'object' || body === null) return { value: schema.parse(body), unchanged: false, wholeAt: now() };
  const known = parsedOf.get(body);
  if (read.unchanged && known !== undefined) {
    // The device clock was set since the answer came: "time since then" is not what it was, so ask for the whole answer once.
    if (Math.abs(skewOf(now) - known.skew) > CLOCK_SET_MS) return await readWhole();
    return { value: known.value as T, unchanged: true, wholeAt: known.at };
  }
  const value = schema.parse(body);
  const at = now();
  parsedOf.set(body, { value, at, skew: skewOf(now) });
  return { value, unchanged: read.unchanged, wholeAt: at };
}
