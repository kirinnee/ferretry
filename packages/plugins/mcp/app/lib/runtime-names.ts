/**
 * The plain-words name of each runtime on this machine, for "Seen by". A server's inventory names the runtimes that see it
 * by their STORED name (`claude-default`, `codex-you`), which means nothing to a person, so the details line asks
 * Runtimes' catalog (`GET /v1/runtimes`) and says each one the way every
 * other screen does (`runtimeWords`). Missing evidence stays missing: a read that fails, or a runtime that is not
 * in the answer, is named by its tool ("Claude runtime"), never by its stored name.
 */
import { isNotKept, keptFirst, type RereadClient, useReadTickets, useReread, whenEvent } from '@ferretry/app';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { useEffect, useState } from 'react';
import {
  RuntimeCatalogSchema,
  RuntimesChanged,
  WITH_NAMES,
  harnessWord,
  loginsFrom,
  runtimeWords,
} from '@ferretry/plugin-runtimes/contract';
import type { McpInventoryServer } from '../../contract/index.ts';
import type { McpClient } from './client.ts';

/** Stored runtime name → its words. */
export type RuntimeNames = ReadonlyMap<string, string>;

const NONE: RuntimeNames = new Map();

/** Every runtime's words, by stored name; empty when Runtimes cannot be read (it may be off on this machine). */
const readRuntimeNames = async (
  client: McpClient,
  call: { readonly quiet?: true; readonly signal?: AbortSignal } = {},
): Promise<RuntimeNames> => {
  try {
    const runtimes = RuntimeCatalogSchema.parse(
      await client.call<unknown>('GET /v1/runtimes', { query: WITH_NAMES, ...call }),
    ).runtimes;
    // Logins' list is read here as a plain route and loosely; a read that fails names every runtime from the runtime itself.
    const logins = await client.call<unknown>('GET /v1/logins', call).then(loginsFrom, (failure: unknown) => {
      if (isNotKept(failure)) throw failure;
      return loginsFrom(null);
    });
    const words = runtimeWords(runtimes, logins);
    // Two that read alike say whose account each is beside the name (a sentence has one line for both).
    return new Map(
      runtimes.map(runtime => {
        const each = words.get(runtime.name);
        return [
          runtime.name,
          each === undefined ? runtime.name : each.who === undefined ? each.name : `${each.name} (${each.who})`,
        ] as const;
      }),
    );
  } catch (failure) {
    if (isNotKept(failure)) throw failure;
    return NONE;
  }
};

/** The runtime names, read once when `enabled` first holds (a view that shows them only on demand asks for them then). */
export const useRuntimeNames = (client: McpClient & RereadClient, enabled = true): RuntimeNames => {
  const [names, setNames] = useState<RuntimeNames>(NONE);
  // A read counts when it LANDS WELL (a higher number than the last one drawn): the first read and the event reads share it.
  const tickets = useReadTickets();
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    const mine = tickets.start({ restart: true });
    // The names this device read before stand until the machine has answered.
    const early = (read: RuntimeNames): void => {
      if (live) setNames(drawn => (drawn.size === 0 ? read : drawn));
    };
    void keptFirst(client, readRuntimeNames, early).then(read => {
      if (live && tickets.land(mine)) setNames(read);
    });
    return () => {
      live = false;
    };
  }, [client, enabled, tickets]);
  // The words come from the runtimes and from who owns each login: a runtime that appeared, a login added, removed, edited or signed
  // out. A login's `status` comes much more often and changes no word here, so it is left out.
  useReread(
    client,
    enabled
      ? [
          whenEvent(RuntimesChanged, changed => changed.runtimes.length > 0),
          whenEvent(LoginChanged, changed => changed.change !== 'status'),
        ]
      : [],
    async call => {
      const mine = tickets.start();
      const read = await readRuntimeNames(client, call);
      // A failed background read says NONE and changes nothing: the names on screen, or the first read still on its way, stay.
      if (read.size > 0 && !call.signal.aborted && tickets.land(mine)) setNames(read);
    },
  );
  return names;
};

/** One runtime that sees a server, in words: its own name when known, else its tool. */
export const seenByName = (names: RuntimeNames, stored: string, harness: McpInventoryServer['harness']): string =>
  names.get(stored) ?? `${harnessWord(harness)} runtime`;
