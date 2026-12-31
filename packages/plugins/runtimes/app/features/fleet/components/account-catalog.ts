/**
 * The three catalogue reads the Profiles tab and the Model sets tab share: components, profile stacks and runtimes
 * (docs/design/account-model.md §7), made through the client bound to this machine.
 *
 * One read of all three, because every page on these tabs needs at least two of them — a component's
 * "Used by" names profiles, a profile's "Where it is used" names runtimes — and a pair of reads that
 * disagreed would count the same thing twice differently. After any change — made here, or anywhere
 * the machine says its configuration moved — the whole catalogue is read again; nothing is patched in
 * place, so what the page shows is always what the daemon answered.
 */

import { LoginListSchema, type LoginView } from '@ferretry/plugin-logins/contract';
import { keptFirst, sameAnswer, useReadTickets } from '@ferretry/app';
import { type ReadPress, readPress } from '@ferretry/app/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  type ComponentCatalog,
  ComponentCatalogSchema,
  type ComponentView,
  type LayeredProfileCatalog,
  LayeredProfileCatalogSchema,
  type RuntimeCatalog,
  RuntimeCatalogSchema,
  WITH_NAMES,
} from '../../../../contract/index.ts';
import { useMachineChanges } from '../../../hooks/use-machine-changes.ts';
import { type CallFailure, callFailure, type LiveRuntimesClient, type RuntimesClient } from '../../../lib/client.ts';

const COMPONENTS_ROUTE = 'GET /v1/runtimes/components' as const;
const PROFILES_ROUTE = 'GET /v1/runtimes/profiles' as const;
const RUNTIMES_ROUTE = 'GET /v1/runtimes' as const;
const LOGINS_ROUTE = 'GET /v1/logins' as const;

/** The six kinds, each component with its badges and "used by". */
export const readComponents = async (client: RuntimesClient, press: ReadPress = {}): Promise<ComponentCatalog> =>
  ComponentCatalogSchema.parse(await client.call(COMPONENTS_ROUTE, press));

/** Every profile with its layers, its stack per harness and its conflicts. */
export const readProfiles = async (client: RuntimesClient, press: ReadPress = {}): Promise<LayeredProfileCatalog> =>
  LayeredProfileCatalogSchema.parse(await client.call(PROFILES_ROUTE, press));

/** Each runtime with its resolved stack, model set, fixed layer and whether it can launch. */
export const readRuntimeCatalog = async (client: RuntimesClient, press: ReadPress = {}): Promise<RuntimeCatalog> =>
  RuntimeCatalogSchema.parse(await client.call(RUNTIMES_ROUTE, { ...press, query: WITH_NAMES }));

export interface AccountCatalog {
  readonly components: ComponentCatalog;
  readonly profiles: LayeredProfileCatalog;
  readonly runtimes: RuntimeCatalog;
  /** The logins the runtimes are named by; none when Logins did not answer, and then a runtime is named from what it says itself. */
  readonly logins?: readonly LoginView[];
}

export type AccountCatalogRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly catalog: AccountCatalog }
  /** It answered with a refusal, or did not answer: the sentence says which. */
  | { readonly kind: 'failed'; readonly reason: string };

/** The daemon answered with a refusal: a status and a code, which the shell's client puts on what it throws. */
const refusal = (error: unknown): (CallFailure & { readonly message: string }) | null => {
  const failure = callFailure(error);
  return failure !== null && typeof failure.status === 'number' && typeof failure.message === 'string'
    ? (failure as CallFailure & { readonly message: string })
    : null;
};

/** One read of all three; never throws. */
async function readAccountCatalog(client: RuntimesClient, press: ReadPress = {}): Promise<AccountCatalogRead> {
  try {
    const [components, profiles, runtimes, logins] = await Promise.all([
      readComponents(client, press),
      readProfiles(client, press),
      readRuntimeCatalog(client, press),
      client
        .call(LOGINS_ROUTE, press)
        .then(answer => LoginListSchema.parse(answer).logins)
        .catch(() => []),
    ]);
    return { kind: 'ready', catalog: { components, profiles, runtimes, logins } };
  } catch (error) {
    const refused = refusal(error);
    return {
      kind: 'failed',
      reason:
        refused !== null
          ? `This machine answered but did not share its setup: ${refused.message}`
          : 'This machine did not answer, so its setup cannot be shown right now.',
    };
  }
}

/** Every component, across the six kinds. */
export const allComponents = (catalog: AccountCatalog): readonly ComponentView[] =>
  catalog.components.kinds.flatMap(group => group.components);

export interface UseAccountCatalog {
  readonly read: AccountCatalogRead;
  /** Read again; answers the new read so a caller can pick what it just made. */
  readonly reload: () => Promise<AccountCatalogRead>;
  /** The Try again button: reads again as the person's own press, so the passkey prompt can open. */
  readonly press: () => Promise<AccountCatalogRead>;
}

/**
 * The catalogue for one machine, read on mount and on demand. A read counts when it LANDS WELL: a later read (a press, a reload)
 * retires the earlier ones, and a background read that fails changes nothing, so the first read still on its way is not thrown away.
 */
export function useAccountCatalog(client: LiveRuntimesClient): UseAccountCatalog {
  const [read, setRead] = useState<AccountCatalogRead>({ kind: 'loading' });
  const tickets = useReadTickets();
  const load = useCallback(
    async (press: ReadPress): Promise<AccountCatalogRead> => {
      const mine = tickets.start({ restart: true });
      const next = await keptFirst(
        client,
        from => readAccountCatalog(from, press),
        kept => kept.kind === 'ready' && setRead(drawn => (drawn.kind === 'loading' ? kept : drawn)),
      );
      if (tickets.land(mine)) setRead(drawn => (sameAnswer(drawn, next) ? drawn : next));
      return next;
    },
    [client, tickets],
  );
  const reload = useCallback((): Promise<AccountCatalogRead> => load({}), [load]);
  const press = useCallback((): Promise<AccountCatalogRead> => load(readPress(true)), [load]);
  useEffect(() => {
    void reload();
  }, [reload]);
  // Changed anywhere else and read again; a re-read that fails keeps the catalogue on screen.
  // The logins' names are in it (who a runtime belongs to), so a login added, removed or renamed counts; a login's `status` does not.
  useMachineChanges(client, ['runtimes', 'catalogue', 'loginList'], () => {
    const mine = tickets.start();
    // A background read: never the passkey dialog. One that fails changes nothing.
    void readAccountCatalog(client, { quiet: true }).then(next => {
      if (next.kind === 'ready' && tickets.land(mine)) setRead(next);
    });
  });
  return { read, reload, press };
}
