/**
 * The runtimes on THIS machine, as Add skills needs them to pick a ferret's place: Runtimes' own registry
 * (`GET /v1/runtimes`, read through the client the shell built this half with), reduced to the id and profile an
 * install names and the wrapper a ferret is known by. A list that cannot be read (Runtimes off, a refusal) offers none,
 * and the page then asks for the place in the install sheet, as it does for a ferret outside every project.
 */
import { type RereadClient, useReadTickets, useReread, whenEvent } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { RuntimeCatalogSchema, RuntimesChanged } from '@ferretry/plugin-runtimes/contract';
import { useEffect, useState } from 'react';
import type { RuntimeChoice } from '../features/add-skills/add-skills-model.ts';

const NONE: readonly RuntimeChoice[] = [];

export const readRuntimeChoices = async (
  client: Pick<PluginClient, 'call'>,
  call: { readonly quiet?: true; readonly signal?: AbortSignal } = {},
): Promise<readonly RuntimeChoice[]> =>
  RuntimeCatalogSchema.parse(await client.call<unknown>('GET /v1/runtimes', call)).runtimes.map(runtime => ({
    id: runtime.id,
    wrapper: runtime.wrapper,
    profile: runtime.profile,
    harness: runtime.harness,
  }));

export function useRuntimeChoices(client: Pick<PluginClient, 'call'> & RereadClient): readonly RuntimeChoice[] {
  const [runtimes, setRuntimes] = useState<readonly RuntimeChoice[]>(NONE);
  /** A read counts when it LANDS WELL (a higher number than the last one drawn): the first read and the event reads share it. */
  const tickets = useReadTickets();
  useEffect(() => {
    let live = true;
    const mine = tickets.start({ restart: true });
    readRuntimeChoices(client).then(
      list => {
        if (live && tickets.land(mine)) setRuntimes(list);
      },
      () => {
        if (live && tickets.land(mine)) setRuntimes(NONE);
      },
    );
    return () => {
      live = false;
    };
  }, [client, tickets]);
  // A runtime that appears (a login added, a tool that came later) is offered at once: read again when the machine says so.
  useReread(client, [whenEvent(RuntimesChanged, changed => changed.runtimes.length > 0)], async call => {
    const mine = tickets.start();
    // A read that fails throws here and changes nothing: the first read, still on its way, is not thrown away for it.
    const list = await readRuntimeChoices(client, call);
    // The answer of a computer the page has left is never drawn.
    if (!call.signal.aborted && tickets.land(mine)) setRuntimes(list);
  });
  return runtimes;
}
