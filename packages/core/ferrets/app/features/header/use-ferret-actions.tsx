/**
 * EVERYTHING A SURFACE NEEDS TO DO THINGS TO ONE FERRET — shared by the header's Actions ▾ and a list row's menu, so the
 * two cannot disagree about what a ferret offers.
 *
 * It builds the {@link CoreActionContext} (every Ferrets act, each through the half's own client by route key), holds a
 * paused restart ({@link useRestartRefusal}), says what came of an act on the page's own line (`pageLines`), collects the
 * rows other plugins offer through `ferrets.actions-row` ({@link useOfferedRows}) and answers the registry's sections for
 * that ferret. A surface draws what it is handed; WHO MAY DO an act is the daemon's, and a 403 or a step-up reaches the
 * person as that line: it outlives the menu, the drawer and the page the act was started from.
 */

import { daemonOfClient, useOptionalRouter, usePluginMenuItems } from '@ferretry/app';
import { pageLines } from '@ferretry/app/ui';
import { Puzzle } from 'lucide-react';
import type { ActionsRowOffer } from '@ferretry/core-ferrets/contract';
import { type ReactNode, useCallback, useMemo } from 'react';
import type { FerretSummary } from '../../../contract/index.ts';
import { displayCallsign } from '../../lib/callsign.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';
import { browserClipboardWriter } from '../../ui.ts';
import { CORE_FERRET_ACTIONS, type CoreActionContext, FERRET_ACTION_IDS } from './core-actions.ts';
import {
  newRestartRequestId,
  changeFerretTags,
  renameFerret,
  restartWithResume,
  resumeFerret,
  setFerretPinned,
} from './ferret-operations.ts';
import { tagTallies } from '../list/list-model.ts';
import { readFerretList } from '../list/list-wire.ts';
import { daemonOfRoute, movePath } from './header-paths.ts';
import { useOfferedRows } from './offered-rows.ts';
import { RenameForm } from './rename-form.tsx';
import { TagsForm } from './tags-form.tsx';
import {
  type FerretActionContribution,
  type FerretActionFormHost,
  type FerretActionSection,
  ferretActionSections,
} from './registry.ts';
import { useRestartRefusal } from './restart-refusal.tsx';
import { useStopFerret } from './stop-ferret.tsx';
import { type ActionFailure, failureSentence } from './use-action-menu.ts';

/** How the page's line goes on after the ferret's name when one of these acts was refused; any other says its own sentence. */
const REFUSED: Readonly<Record<string, string>> = {
  [FERRET_ACTION_IDS.rename]: 'was not renamed',
  [FERRET_ACTION_IDS.restart]: 'was not restarted',
  [FERRET_ACTION_IDS.resume]: 'was not resumed',
};

export interface FerretActionsOptions {
  /** What this connection may change. Always yes today, as in today's PWA, which never computed it: the daemon refuses an act this device may not do. */
  readonly canControl?: boolean;
  /** More actions, from features that add them (same shape as the core ones). */
  readonly contributions?: readonly FerretActionContribution<CoreActionContext>[];
  /** Extra entries that belong to one surface only (a list row's Open and Copy name), built with the same context. */
  readonly extra?: (
    fail: (sentence: string, detail?: string) => void,
  ) => readonly FerretActionContribution<CoreActionContext>[];
}

export interface FerretActions {
  /** The ferret's display name, for the words. */
  readonly name: string;
  /** The daemon the page is under, or `undefined` when the route has none. */
  readonly daemon: string | undefined;
  readonly canControl: boolean;
  readonly context: CoreActionContext;
  readonly sections: readonly FerretActionSection[];
  /** The rows other plugins have offered so far, and the `offer` a mounted `ferrets.actions-row` panel is handed. */
  readonly offer: (id: string, row: ActionsRowOffer | null) => void;
  /** Says what a settled form came to, on the page's own line. */
  readonly notify: (sentence: string) => void;
  /** The panel a paused restart leaves, and the window that asks before a stop; draw it wherever the surface keeps what it floats. */
  readonly panel: ReactNode;
  /** Hands an act's failure to the right place: a paused restart is held by {@link panel}; anything else is the page's line. */
  readonly report: ActionFailure;
}

export function useFerretActions(
  client: LiveFerretsClient,
  ferret: FerretSummary,
  reload: () => Promise<unknown>,
  { canControl = true, contributions = [], extra }: FerretActionsOptions = {},
): FerretActions {
  canControl = canControl && ferret.movedTo === undefined;
  const router = useOptionalRouter();
  const daemon = router === null ? undefined : daemonOfRoute(router.route);
  const name = displayCallsign(ferret.name) || ferret.id;
  const machine = daemonOfClient(client) ?? daemon;
  const about = useCallback((act: string) => ({ daemon: machine, ferret: ferret.id, act }), [machine, ferret.id]);
  const answer = useCallback(
    (act: string, sentence: string | undefined): void => {
      if (sentence === undefined) pageLines.drop(about(act));
      else pageLines.say(about(act), { kind: 'answer', name, says: `: ${sentence}` });
    },
    [about, name],
  );
  // Stable: a plugin's row may name it among what its own offer hangs on, and an offer draws this menu again.
  const notify = useCallback((sentence: string): void => answer('form', sentence), [answer]);
  const refused = (act: string, reason: unknown): void =>
    pageLines.say(about(act), { kind: 'refused', name, says: ` ${REFUSED[act]}: ${failureSentence(reason)}` });
  const refusal = useRestartRefusal(
    view => {
      answer(FERRET_ACTION_IDS.restart, view.notice);
      void reload();
    },
    ferret.id,
    reason => refused(FERRET_ACTION_IDS.restart, reason),
  );
  const stopping = useStopFerret(client, ferret, name, reload);
  const clipboard = useMemo(() => browserClipboardWriter(), []);
  const offered = useOfferedRows();
  // The rows the plugins of THIS ferret's machine added for a ferret (`ferret` menu target): the app draws them under its own
  // "From plugins" heading with the plugin's id on each, and a click only tells that plugin which ferret.
  const pluginRows = usePluginMenuItems(daemon, 'ferret', ferret.id);
  const pluginContributions = useMemo<readonly FerretActionContribution<CoreActionContext>[]>(
    () =>
      pluginRows.map((item, index) => ({
        group: 'plugins',
        order: index,
        build: () => ({
          kind: 'run',
          id: item.key,
          label: item.label,
          icon: Puzzle,
          ...(typeof item.detail === 'string' ? { detail: item.detail } : {}),
          run: item.onSelect,
        }),
      })),
    [pluginRows],
  );

  const fail = useCallback(
    (sentence: string, detail?: string): void =>
      pageLines.say(about('other'), { kind: 'refused', name, says: `: ${sentence}`, detail }),
    [about, name],
  );

  const act = async (id: string, work: () => Promise<unknown>): Promise<void> => {
    pageLines.drop(about(id));
    await work();
    await reload();
  };
  const restart = async (run: () => Promise<FerretSummary>): Promise<void> => {
    pageLines.drop(about(FERRET_ACTION_IDS.restart));
    try {
      const restarted = await run();
      answer(FERRET_ACTION_IDS.restart, restarted.notice);
      await reload();
    } catch (reason) {
      // A restart the daemon paused is held by the panel below; anything else is the caller's to report.
      if (!refusal.capture(reason)) throw reason;
    }
  };

  const context: CoreActionContext = {
    ferret,
    name,
    canControl,
    copyId: () => {
      void clipboard(ferret.id).catch(() => fail('Copying the id was blocked — select it instead.'));
    },
    openMove: () => {
      if (router === null || daemon === undefined) fail('This page has no daemon to move the ferret on.');
      else router.navigate(movePath(daemon, ferret.id));
    },
    restart: async () => await restart(async () => await restartWithResume(client, ferret, newRestartRequestId())),
    setPinned: async pinned =>
      await act(FERRET_ACTION_IDS.pin, async () => await setFerretPinned(client, ferret.id, pinned)),
    askStop: stopping.ask,
    resume: async () =>
      await act(FERRET_ACTION_IDS.resume, async () =>
        answer(FERRET_ACTION_IDS.resume, (await resumeFerret(client, ferret.id)).notice),
      ),
    renderRename: (host: FerretActionFormHost) => (
      <RenameForm
        ferret={ferret}
        gone={reason => refused(FERRET_ACTION_IDS.rename, reason)}
        host={host}
        rename={async patch => {
          pageLines.drop(about(FERRET_ACTION_IDS.rename));
          const renamed = await renameFerret(client, ferret.id, patch);
          await reload();
          return renamed;
        }}
      />
    ),
    renderTags: (host: FerretActionFormHost) => (
      <TagsForm
        change={async change => {
          const tagged = await changeFerretTags(client, ferret.id, change);
          // The list hears of it by itself; a reload that fails does not make the change a refusal.
          void reload().catch(() => undefined);
          return tagged;
        }}
        ferret={ferret}
        host={host}
        known={async () => tagTallies(await readFerretList(client)).map(({ tag }) => tag)}
      />
    ),
  };
  const sections = ferretActionSections(
    [
      ...CORE_FERRET_ACTIONS,
      ...(extra?.(fail) ?? []),
      ...contributions,
      ...offered.contributions,
      ...pluginContributions,
    ],
    context,
  );
  const report: ActionFailure = (sentence, detail, reason, action) => {
    if (refusal.capture(reason)) return;
    if (action !== undefined && REFUSED[action] !== undefined && detail === undefined) refused(action, reason);
    else pageLines.say(about(action ?? 'other'), { kind: 'refused', name, says: `: ${sentence}`, detail });
  };

  return {
    name,
    daemon,
    canControl,
    context,
    sections,
    offer: offered.offer,
    notify,
    panel:
      refusal.panel === null && stopping.window === null ? null : (
        <>
          {refusal.panel}
          {stopping.window}
        </>
      ),
    report,
  };
}
