import { heldRead } from '@ferretry/kernel/manifest';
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

const parsedOf = new WeakMap<object, { readonly value: unknown; readonly at: number }>();

export interface TaggedInit {
  readonly params: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal | undefined;
}

/**
 * `whole` is a read a person asked for (Retry, Recompute) or one that must not be answered from what is held: a plain call, no tag,
 * exactly as before. Every read keeps `quiet: true`: the page reads on its own, and a passkey prompt waits for something the person does.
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
  if (whole) return { value: schema.parse(await client.call(route, common)), unchanged: false, wholeAt: now() };
  const read = await heldRead<unknown>(client, route, common);
  const body = read.body;
  if (typeof body !== 'object' || body === null) return { value: schema.parse(body), unchanged: false, wholeAt: now() };
  const known = parsedOf.get(body);
  if (read.unchanged && known !== undefined) return { value: known.value as T, unchanged: true, wholeAt: known.at };
  const value = schema.parse(body);
  const at = now();
  parsedOf.set(body, { value, at });
  return { value, unchanged: read.unchanged, wholeAt: at };
}
