import {
  type FleetClient,
  type FleetPorts,
  FERRETS_FILE_OPEN_HOOK,
  FERRETS_PLUGIN,
  fleetOf,
  fleetReferenceFields,
  isFerretsFileOpen,
} from '@ferretry/core-ferrets/contract';
import { heldRead } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo, useSyncExternalStore } from 'react';
import {
  LinkPlaceProvider,
  ReferenceSurfaceProvider,
  requestSidePanel,
  useAppHook,
  useOpenBeside,
  useReferenceProofs,
  useRouter,
} from '../shell.ts';

const NO_SUBSCRIBE = (): (() => void) => () => undefined;

/** The list's held read and this app's clock, handed to Ferrets' fleet reader (a contract imports neither). */
const fleetPortsOf = (client: object): FleetPorts => ({
  read: route => heldRead(client as Parameters<typeof heldRead>[0], route, { quiet: true }),
  now: () => Date.now(),
});

/**
 * WHAT A TOPIC'S WORDS MAY LINK TO (D7: every reference can be pressed everywhere). A topic's tabs drew their words with no reader at all,
 * so every kind stayed plain text. This gives them the chat's own readers (`useReferenceProofs`: task, item, topic, project, skill,
 * terminal, page), scoped to the topic's lead, so a name proves only where its owner says the thing is there, and a press shows it
 * beside the lead's chat (`useOpenBeside`); and Ferrets' one fleet reader for `:ferret` and `@file` (`fleetReferenceFields`): the ferrets' list
 * is read once, only when a text holds one of them, and an `@file` proves only in the lead's own folder, so a topic with no lead keeps both as
 * words. Nothing is taken from a surface around it: a topic may stand beside the chat of ANOTHER ferret, or in its item, and that ferret's files
 * and terminals are not the ones these words name.
 */
export function TopicReferences({
  daemon,
  lead,
  client,
  children,
}: {
  readonly daemon: string;
  /** The ferret leading the topic; without one only the machine-wide kinds prove. */
  readonly lead: string | undefined;
  /** The topics half's client: the fleet is read through it. */
  readonly client: object | undefined;
  readonly children: ReactNode;
}) {
  const { navigate } = useRouter();
  const proofs = useReferenceProofs(daemon, lead, navigate);
  const fleetStore = useMemo(
    () => (client === undefined ? undefined : fleetOf(client as FleetClient, fleetPortsOf(client))),
    [client],
  );
  const noFleet = useMemo(() => new Map(), []);
  const fleet = useSyncExternalStore(
    fleetStore?.subscribe ?? NO_SUBSCRIBE,
    () => fleetStore?.getSnapshot() ?? noFleet,
    () => noFleet,
  );
  const provided = useAppHook(daemon, FERRETS_FILE_OPEN_HOOK, FERRETS_PLUGIN);
  const fileOpen = isFerretsFileOpen(provided) ? provided : undefined;
  const beside = useOpenBeside(daemon, lead);
  const fleetFields = useMemo(
    () =>
      fleetStore === undefined || client === undefined
        ? {}
        : fleetReferenceFields({
            daemonId: daemon,
            ferret: lead,
            store: fleetStore,
            fleet,
            client: client as FleetClient,
            fileOpen,
            showFiles: () =>
              lead === undefined
                ? undefined
                : beside(() => requestSidePanel({ daemon, ferret: lead, panelId: 'files' })),
          }),
    [fleetStore, client, daemon, lead, fleet, fileOpen, beside],
  );
  const surface = useMemo(
    // `onNavigate` is how a proved `:ferret` opens its chat.
    () => ({ onNavigate: navigate, ...fleetFields, ...proofs.props, referenceAnswers: proofs.answers }),
    [proofs, fleetFields, navigate],
  );
  return (
    <ReferenceSurfaceProvider surface={surface}>
      <LinkPlaceProvider ferret={lead}>{children}</LinkPlaceProvider>
    </ReferenceSurfaceProvider>
  );
}
