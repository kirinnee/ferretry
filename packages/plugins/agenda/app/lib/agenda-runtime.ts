/**
 * THE AGENDA'S RUNTIME for one daemon: the client the shell built this half with (§9.6), the device's one ask store and
 * answer outbox, and the machine's ferret names, kept live by Asks' `asks.v2.changed`. The shell builds the half once per
 * daemon, so this is built once per half and shared by every view: the Agenda page, the ask page, a ferret's agenda panel
 * and the Settings tab all read the same lists, and an answer still on its way survives a navigation between them.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { daemonOfClient, ListRefresh, browserListRefreshEnvironment, type ListRefreshEnvironment } from '../shell.ts';
import type { AgendaCall } from './agenda-call.ts';
import type { ClearPort } from './agenda-clear-agents.ts';
import type { AgendaAnswers } from './ask-answers.ts';
import type { AskStore } from './ask-store.ts';
import { FerretNames } from './ferret-names.ts';
import { type DaemonConnection, daemonConnection, THIS_MACHINE } from './machine.ts';
import { putAside } from './put-aside.ts';

/**
 * The harness fallback for the machine's name. A machine's real name comes from `useEveryDaemon()`, so this is only what a
 * runtime built with no shell says.
 */
const THIS_MACHINE_NAME = 'This machine';

/** How soon a change is read again: quick enough to feel live, slow enough that a burst is one read. */
const REFRESH_MIN_MS = 1_000;
/** A connection that drops and returns several times in a row tells the open page ONCE, a moment after the first return (the rest are the same burst). */
const BACK_COALESCE_MS = 250;

/** The machine's client, with its events where the shell hands them. */
export type RuntimeClient = AgendaCall & Partial<Pick<PluginClient, 'subscribe' | 'feed'>>;

export interface AgendaRuntime {
  readonly client: RuntimeClient;
  readonly connection: DaemonConnection;
  readonly name: string;
  readonly store: AskStore;
  readonly answers: AgendaAnswers;
  readonly names: FerretNames;
  readonly clearPort: ClearPort;
  /** Reads this machine's lists again (what an `asks.v2.changed`, a reconnect and a given answer do). Coalesced. */
  readonly refresh: () => void;
  /**
   * Says it when the connection of this machine is BACK after it was away (the event stream came live again): what changed meanwhile was never
   * heard, so a page that is open reads what it shows once more. Returns what lets go.
   */
  readonly onBack?: (listener: () => void) => () => void;
  /** Lets go of the transport events this runtime listens to. A disposed runtime does not read again. */
  readonly dispose: () => void;
}

/** One machine's runtime over its client, the device's store and its answers. */
export const createAgendaRuntime = (
  client: RuntimeClient,
  store: AskStore,
  answers: AgendaAnswers,
  environment: ListRefreshEnvironment = browserListRefreshEnvironment,
): AgendaRuntime => {
  const id = daemonOfClient(client);
  const connection = id === undefined ? THIS_MACHINE : daemonConnection({ daemonId: id });
  // The feed coming live for the FIRST time is the page opening: a first read that is out does for it. Anything else was a change.
  let told = false;
  const read = new ListRefresh(
    () => {
      const changed = told;
      told = false;
      return store.refresh(connection.daemonId, client, changed);
    },
    environment,
    REFRESH_MIN_MS,
  );
  const again = (): void => void read.invalidate().catch(() => undefined);
  const refresh = (): void => {
    told = true;
    again();
  };
  const transport = [
    client.subscribe?.(AsksChangedV2, refresh),
    // The items of a ferret that is being stopped go at the press; once it is over the machine says what is open.
    putAside.subscribe((daemon, back) => {
      if (daemon !== connection.daemonId) return;
      if (back) refresh();
      else store.asideChanged(daemon);
    }),
  ];
  // The bus has no memory: when the feed comes live after being away, what it said meanwhile is re-read.
  let wasLive = client.feed?.isLive() ?? false;
  let everLive = wasLive;
  const backListeners = new Set<() => void>();
  let cancelBack: (() => void) | undefined;
  const notifyBack = (): void => {
    if (cancelBack !== undefined) return;
    cancelBack = environment.schedule(() => {
      cancelBack = undefined;
      for (const listener of [...backListeners]) listener();
    }, BACK_COALESCE_MS);
  };
  const feed = client.feed?.subscribeLive(live => {
    const reopened = live && !wasLive;
    const wasAway = everLive;
    wasLive = live;
    if (reopened) (everLive ? refresh : again)();
    everLive ||= live;
    // The page that is open learns it only when this was a RETURN: the first coming live is the page opening.
    if (reopened && wasAway) notifyBack();
  });
  return {
    onBack: listener => {
      backListeners.add(listener);
      return () => void backListeners.delete(listener);
    },
    dispose: () => {
      backListeners.clear();
      cancelBack?.();
      cancelBack = undefined;
      feed?.();
      for (const off of transport.splice(0)) off?.();
      read.stop();
    },
    client,
    connection,
    name: THIS_MACHINE_NAME,
    store,
    answers,
    names: new FerretNames(),
    clearPort: { clientFor: target => (target.daemonId === connection.daemonId ? client : undefined) },
    refresh,
  };
};
