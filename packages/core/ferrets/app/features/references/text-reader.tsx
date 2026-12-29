/**
 * THE READERS OF THE SIGNS IN A TEXT, lent to any page that has none of its own (`ferrets.text-reader`): the kinds every plugin proves
 * (`useReferenceProofs`), `:ferret` against Ferrets' one fleet reader, and `@file` in the folder of the ferret whose words they are. A press shows a
 * thing beside that ferret's chat (`useOpenBeside`). NOTHING IS TAKEN FROM A SURFACE AROUND IT: the page may stand beside the chat of another
 * ferret, whose files and terminals are not the ones these words name.
 */
import {
  LinkPlaceProvider,
  ReferenceSurfaceProvider,
  requestSidePanel,
  useOpenBeside,
  useReferenceProofs,
  useRouter,
} from '@ferretry/app';
import { heldRead } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo, useSyncExternalStore } from 'react';
import { type FleetClient, fleetOf, fleetReferenceFields, type FerretsTextReader } from '../../../contract/index.ts';
import type { FerretsClient } from '../../lib/client.ts';
import { createFileOpen } from '../files/file-open-hook.ts';

const createTextReferences = (client: FerretsClient, daemon: string) => {
  const store = fleetOf(client as unknown as FleetClient, {
    read: route => heldRead(client as unknown as Parameters<typeof heldRead>[0], route, { quiet: true }),
    now: () => Date.now(),
  });
  const fileOpen = createFileOpen(client);
  return function TextReferences({
    ferret,
    children,
  }: {
    readonly ferret?: string | undefined;
    readonly children: ReactNode;
  }) {
    const { navigate } = useRouter();
    const proofs = useReferenceProofs(daemon, ferret, navigate);
    const beside = useOpenBeside(daemon, ferret);
    const fleet = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
    const surface = useMemo(
      () => ({
        onNavigate: navigate,
        ...fleetReferenceFields({
          daemonId: daemon,
          ferret,
          store,
          fleet,
          client: client as unknown as FleetClient,
          fileOpen,
          showFiles: () =>
            ferret === undefined ? undefined : beside(() => requestSidePanel({ daemon, ferret, panelId: 'files' })),
        }),
        ...proofs.props,
        referenceAnswers: proofs.answers,
      }),
      [navigate, ferret, fleet, beside, proofs],
    );
    return (
      <ReferenceSurfaceProvider surface={surface}>
        <LinkPlaceProvider ferret={ferret}>{children}</LinkPlaceProvider>
      </ReferenceSurfaceProvider>
    );
  };
};

export const createTextReader = (client: FerretsClient, daemon: string): FerretsTextReader => {
  const TextReferences = createTextReferences(client, daemon);
  return {
    render: ({ ferret, children }) => <TextReferences ferret={ferret}>{children as ReactNode}</TextReferences>,
  };
};
