import {
  LinkPlaceProvider,
  ReferenceSurfaceProvider,
  requestSidePanel,
  type ShownText,
  ShownTextProvider,
  useAppHook,
  useOpenBeside,
  useReferenceProofs,
  useViewPlace,
} from '@ferretry/app';
import {
  FERRETS_FILE_OPEN_HOOK,
  FERRETS_PLUGIN,
  type FleetClient,
  type FleetPorts,
  fleetOf,
  fleetReferenceFields,
  isFerretsFileOpen,
} from '@ferretry/core-ferrets/contract';
import { heldRead } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo, useSyncExternalStore } from 'react';
import { useTaskReferenceProof } from '../hooks/use-board.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';
import { taskPagePath } from '../lib/paths.ts';
import { boardClientOf } from './runtime.ts';

const NO_SUBSCRIBE = (): (() => void) => () => undefined;

/** The list's held read and this app's clock, handed to Ferrets' fleet reader (a contract imports neither). */
const fleetPortsOf = (client: object): FleetPorts => ({
  read: route => heldRead(client as Parameters<typeof heldRead>[0], route, { quiet: true }),
  now: () => Date.now(),
});

/**
 * WHAT A TASK'S WORDS MAY LINK TO. Syntax is not proof: `&F12` in a task's text links only when that task is one this
 * machine holds (`useTaskReferenceProof`, the same proof the agenda's reference renderer uses), and a press goes to
 * the task (`navigateTo`: a tab beside the chat, else its page). The link is a real address, `/d/<daemon>/task/F4`, so a new tab or a middle click opens the task itself; a plain
 * click is taken after the task is proved again. Every other kind is proved by its owner for the ferret of THIS task, so the one Work prose view reads a
 * task's text as it reads the chat's. Nothing is taken from a surface around it: a task may stand beside the chat of ANOTHER ferret, whose files
 * and terminals are not the ones these words name.
 */
export function TaskReferences({
  store,
  connection,
  tasks,
  onNavigate,
  ferret,
  shown,
  children,
}: {
  readonly store: DaemonBoardStore;
  readonly connection: DaemonConnection;
  /** The tasks the page already holds, so a reference to one of them proves at once. */
  readonly tasks?: readonly { readonly id: string }[];
  readonly onNavigate: (to: string) => void;
  /** The ferret that owns the task: with it the ferret's own skills, terminals and pages prove too, and open beside its chat. */
  readonly ferret?: string | undefined;
  /** What the words below show, for the words that explain them (read once for the page). */
  readonly shown?: ShownText | undefined;
  readonly children: ReactNode;
}) {
  const proves = useTaskReferenceProof(store, connection, tasks);
  // The machine this view is drawn for: its address is the task's destination, so a new tab opens THAT machine's task.
  const daemon = useViewPlace()?.daemon;
  // The chat's own readers once (`+project`, `^item`, `#topic`, and with a ferret `/skill`, `%terminal`, `%browser`).
  const proofs = useReferenceProofs(daemon, ferret, onNavigate);
  // `:ferret` and `@file`: the ferrets' list is read once, only when a text holds one of them, by Ferrets' one reader; an `@file` proves only in the
  // folder of this task's own ferret, and a press shows Files beside that ferret's chat.
  const client = boardClientOf(store);
  const fleetStore = useMemo(
    () => (client === undefined ? undefined : fleetOf(client as unknown as FleetClient, fleetPortsOf(client))),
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
  const beside = useOpenBeside(daemon, ferret);
  const fleetFields = useMemo(
    () =>
      fleetStore === undefined || client === undefined || daemon === undefined
        ? {}
        : fleetReferenceFields({
            daemonId: daemon,
            ferret,
            store: fleetStore,
            fleet,
            client: client as unknown as FleetClient,
            fileOpen,
            showFiles: () =>
              ferret === undefined ? undefined : beside(() => requestSidePanel({ daemon, ferret, panelId: 'files' })),
          }),
    [fleetStore, client, daemon, ferret, fleet, fileOpen, beside],
  );
  const surface = useMemo(
    () => ({
      onNavigate, // how a proved `:ferret` opens its chat
      ...fleetFields,
      ...proofs.props,
      referenceAnswers: proofs.answers,
      taskReferenceResolver: proves,
      taskHref: (id: string) => taskPagePath(id.toUpperCase(), daemon),
      onTaskOpen: (id: string) => onNavigate(taskPagePath(id.toUpperCase(), daemon)),
    }),
    [proves, proofs, fleetFields, onNavigate, daemon],
  );
  return (
    <ReferenceSurfaceProvider surface={surface}>
      <LinkPlaceProvider ferret={ferret}>
        <ShownTextProvider shown={shown}>{children}</ShownTextProvider>
      </LinkPlaceProvider>
    </ReferenceSurfaceProvider>
  );
}
