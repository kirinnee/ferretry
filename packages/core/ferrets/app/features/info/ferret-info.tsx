/**
 * Info for one ferret, as two tabs of the ferret page's side panel (Setup › Info and Setup › Runtime) and the one row of
 * the header menu that brings them on screen. Each tab is bound to the reads that own its facts: the ferret record, the
 * managed worktrees and the ferret list (lineage) for Info; the relaunch dial for Runtime. Every read goes through the one
 * client by route key (`info-wire.ts`), so this file never reaches a daemon and a test hands it exactly the rows a reader
 * sees.
 *
 * There is no frame of its own any more: the side panel's column (a sheet's chip row on a phone) is the frame, so a tab is
 * only its rows. A tab is mounted once the column first opens and stays mounted behind another tab, so it reads again each
 * time it comes back on screen instead of keeping the answer it first read.
 */

import { daemonOfClient, requestSidePanel, useSlotPanels } from '@ferretry/app';
import { Info } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef } from 'react';
import { endHasLastWords, lastWordsOf } from '../../../contract/index.ts';
import { displayCallsign } from '../../lib/callsign.ts';
import type { FerretsClient } from '../../lib/client.ts';
import { browserClipboardWriter, type ClipboardWriter, Loading, useDismissSurface } from '../../ui.ts';
import { newRestartRequestId, restartWithResume } from '../header/ferret-operations.ts';
import { useRestartRefusal } from '../header/restart-refusal.tsx';
import { InfoNote } from './info-parts.tsx';
import { InfoOverview } from './info-overview.tsx';
import type { InfoRelaunchRead } from './info-relaunch.tsx';
import { InfoRuntime } from './info-runtime.tsx';
import { readFerret, readFerrets, readLastScreen, readRelaunchSettings, readWorktrees } from './info-wire.ts';
import { type InfoRead, useInfoRead } from './use-info-read.ts';

/** The side panel id of Setup › Info (Ferrets' manifest), the one the menu row opens. */
const INFO_PANEL = 'ferret-info';

interface InfoTabProps {
  readonly client: FerretsClient;
  readonly ferretId: string;
  readonly write?: ClipboardWriter;
  readonly onRename?: () => void;
  readonly onOpenFerret?: (ferretId: string) => void;
  /** The model and effort pickers, when the host has them (another surface owns them). */
  readonly runtimeControls?: ReactNode;
  readonly now?: () => number;
}

const relaunchRead = (
  read: InfoRead<{ current: boolean; reasons: readonly ('arguments' | 'settings')[] }>,
): InfoRelaunchRead =>
  read.kind === 'ready'
    ? { kind: 'ready', settings: { current: read.value.current, reasons: [...read.value.reasons] } }
    : read.kind === 'failed'
      ? { kind: 'failed', reason: read.reason }
      : { kind: 'loading' };

/** Reads again each time the tab's root goes from hidden (a closed column, another tab) to drawn. */
function useReloadWhenShown(reload: () => void): (element: HTMLElement | null) => void {
  const observer = useRef<ResizeObserver | null>(null);
  const hidden = useRef(false);
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => () => observer.current?.disconnect(), []);
  return useCallback((element: HTMLElement | null): void => {
    observer.current?.disconnect();
    if (element === null || typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(entries => {
      const drawn = (entries.at(-1)?.contentRect.height ?? 0) > 0;
      if (drawn && hidden.current) latest.current();
      hidden.current = !drawn;
    });
    observer.current.observe(element);
  }, []);
}

/** The ferret record, and the Restart both tabs offer: the same move as Actions, paused ones held by the refusal panel. */
function useFerretRestart(client: FerretsClient, ferretId: string, extraReload: () => void) {
  const ferret = useInfoRead(() => readFerret(client, ferretId), true);
  const record = ferret.read.kind === 'ready' ? ferret.read.value : null;
  const refusal = useRestartRefusal(() => {
    ferret.reload();
    extraReload();
  }, ferretId);
  const restart = useCallback(async (): Promise<boolean> => {
    if (record === null) return false;
    try {
      await restartWithResume(client, record, newRestartRequestId());
    } catch (reason) {
      if (refusal.capture(reason)) return false;
      throw reason;
    }
    ferret.reload();
    extraReload();
    return true;
  }, [client, record, refusal.capture, ferret.reload, extraReload]);
  return { ferret, record, refusal, restart };
}

function Shell({
  label,
  children,
  root,
}: {
  label: string;
  children: ReactNode;
  root: (e: HTMLElement | null) => void;
}) {
  return (
    <div className="fy-info" data-info-panel="" data-info-tab={label} ref={root}>
      <div className="fy-info__body">{children}</div>
    </div>
  );
}

const reading = (read: InfoRead<unknown>): ReactNode =>
  read.kind === 'failed' ? (
    <InfoNote>{`Couldn’t read this ferret: ${read.reason}`}</InfoNote>
  ) : (
    <Loading kind="panel" label="Reading this ferret…" />
  );

/** Setup › Info: what this ferret IS: its name, task, state, folder, worktree, lineage and times. */
export function InfoOverviewTab({
  client,
  ferretId,
  write,
  onRename,
  onOpenFerret,
  now = () => globalThis.Date.now(),
}: InfoTabProps) {
  const worktrees = useInfoRead(() => readWorktrees(client), true);
  const ferrets = useInfoRead(() => readFerrets(client), true);
  const reloadOthers = useCallback(() => {
    worktrees.reload();
    ferrets.reload();
  }, [worktrees.reload, ferrets.reload]);
  const { ferret, record, refusal, restart } = useFerretRestart(client, ferretId, reloadOthers);
  // What a ferret that ended on its own said last: its stored last screen, read through the gated, re-masked route.
  const screen = useInfoRead(
    () => readLastScreen(client, ferretId),
    record?.state === 'stopped' && endHasLastWords(record.cause),
  );
  const root = useReloadWhenShown(
    useCallback(() => {
      ferret.reload();
      reloadOthers();
      screen.reload();
    }, [ferret.reload, reloadOthers, screen.reload]),
  );
  const lastWords =
    screen.read.kind === 'ready' && screen.read.value !== null ? lastWordsOf(screen.read.value) : undefined;
  if (record === null)
    return (
      <Shell label="info" root={root}>
        {reading(ferret.read)}
      </Shell>
    );
  const name = displayCallsign(record.name) || record.id;
  return (
    <Shell label="info" root={root}>
      <InfoOverview
        about={{ onRestart: restart, overlayKey: client }}
        daemon={daemonOfClient(client)}
        ferret={record}
        name={name}
        now={now()}
        worktrees={worktrees.read.kind === 'ready' ? worktrees.read.value : null}
        write={write ?? browserClipboardWriter()}
        {...(lastWords === undefined ? {} : { lastWords })}
        {...(ferrets.read.kind === 'ready' ? { ferrets: ferrets.read.value } : {})}
        {...(onRename === undefined ? {} : { onRename })}
        {...(onOpenFerret === undefined ? {} : { onOpenFerret })}
      />
      {refusal.panel}
    </Shell>
  );
}

/** Setup › Runtime: what this ferret runs as: the CLI, the runtime and login, the model, and whether Restart would change it. */
export function InfoRuntimeTab({ client, ferretId, runtimeControls }: InfoTabProps) {
  const relaunch = useInfoRead(() => readRelaunchSettings(client, ferretId), true);
  const { ferret, record, refusal, restart } = useFerretRestart(client, ferretId, relaunch.reload);
  const root = useReloadWhenShown(
    useCallback(() => {
      ferret.reload();
      relaunch.reload();
    }, [ferret.reload, relaunch.reload]),
  );
  if (record === null)
    return (
      <Shell label="runtime" root={root}>
        {reading(ferret.read)}
      </Shell>
    );
  return (
    <Shell label="runtime" root={root}>
      <InfoRuntime
        ferret={record}
        relaunch={relaunchRead(relaunch.read)}
        onRestart={restart}
        {...(runtimeControls === undefined ? {} : { controls: runtimeControls })}
      />
      {refusal.panel}
    </Shell>
  );
}

/**
 * The header menu's Info row: it brings Setup › Info on screen (opening the side column when it is shut, or moving a phone's
 * chip) and closes the menu. The header is drawn beside the workspace, not in it, so the row asks by id
 * (`requestSidePanel`). A page whose layout does not place the tab offers no row.
 */
export function InfoMenuRow({ client, ferretId }: { readonly client: FerretsClient; readonly ferretId: string }) {
  const dismissSurface = useDismissSurface();
  const placed = useSlotPanels('ferret.side');
  if (!placed.some(panel => panel.id === INFO_PANEL)) return null;
  return (
    <button
      aria-label="Info"
      className="fy-actions-menu__row"
      data-info-toggle=""
      onClick={() => {
        requestSidePanel({ daemon: daemonOfClient(client), ferret: ferretId, panelId: INFO_PANEL });
        dismissSurface();
      }}
      title="Info"
      type="button"
    >
      <Info aria-hidden="true" size={16} />
      <span className="fy-actions-menu__label">Info</span>
    </button>
  );
}
