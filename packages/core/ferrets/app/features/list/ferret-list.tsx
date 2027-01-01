/**
 * THE FERRET LIST — this daemon's ferrets, live, grouped by folder (today's left sessions bar, as the `ferrets` screen).
 *
 * Top to bottom: ONE row — Mine · All · Agents, each with the count choosing it would show, and the ⋯ menu beside them
 * (Show stopped, Group Needs you, Restart outdated); the "Pinned" group; then one group per folder. The open ferret (the route's `:ferret`) is always listed and marked
 * `aria-current="page"`. A row is one link to the ferret's chat.
 *
 * The kind, "Show stopped" (a toggle in the ⋯ menu) and the row density are kept for this device in the app's controls (`sessionsMode`,
 * `showStopped`, `density`): ticking it on the phone does not change the laptop. A ferret started by another is drawn
 * under it, collapsed behind a chevron (`list-model.ts`); every row has a pin button beside its ⋯ menu.
 *
 * NEEDS YOU. Under Pinned, a "Needs you" group gathers the ferrets with open items waiting on the owner (the Agenda says
 * which, through `ferrets.needs-you`) while the device's "Group Needs you at the top" is on; with it off they stay in
 * their folders, still bold and badged. Without a provider the list draws none of it.
 */

import {
  daemonHomeHref,
  useAppHook,
  useDeviceControls,
  useDeviceViewport,
  useFerretsAsking,
  useOptionalRouter,
  usePluginOffered,
  useScreenHref,
} from '@ferretry/app';
import { EmptyFerret, Loading, pageLines, StaleMark } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import {
  FERRETS_LIST_SCOPE_HOOK,
  FERRETS_NEEDS_YOU_HOOK,
  type FerretListScopeSnapshot,
  type FerretNeedsYou,
  type FerretsListScope,
  isFerretsListScope,
  isFerretsNeedsYou,
} from '../../../contract/index.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';
import type { ListedFerret } from '../../../contract/index.ts';
import { FERRET_ACTION_IDS } from '../header/core-actions.ts';
import { setFerretPinned } from '../header/ferret-operations.ts';
import { failureSentence } from '../header/use-action-menu.ts';
import { folderBaseName } from '../new-ferret/recent-folders.ts';
import { useListScope } from './use-list-scope.ts';
import { useNeedsYou } from './use-needs-you.ts';
import { ferretOfRoute } from '../header/header-paths.ts';
import { useListDaemon } from './use-list-daemon.ts';
import { useListOffline } from './list-offline.tsx';
import { useListFreeze, useSettledRows } from './settled-rows.ts';
import { useListExtras } from './use-list-extras.ts';
import { useLeadTitles } from './use-lead-titles.ts';
import { useListPlace } from './use-list-place.ts';
import { NewFerretButton } from '../new-ferret/new-machine-menu.tsx';
import { ListOptions } from '../restart-outdated/restart-outdated-menu.tsx';
import { restartFerrets } from '../restart-outdated/restart-outdated-api.ts';
import { useRestartOutdated } from '../restart-outdated/restart-outdated.tsx';
import { displayCallsign } from '../../lib/callsign.ts';
import { FerretRow } from './ferret-row.tsx';
import {
  emptyMessage,
  isStopped,
  type FerretListFilter,
  type FerretNode,
  ferretListView,
  MODE_SEGMENTS,
  type NeedingYou,
  nestRows,
  openByDefault,
  openingFilter,
  scopeIsStale,
  showAllOffer,
  tagTallies,
} from './list-model.ts';
import { STALE_LIST, useFerretList } from './use-ferret-list.ts';

/** The plugin that draws the first page's "What is left" card. */
const LOGINS_PLUGIN = 'logins';

export function FerretList({ client }: { readonly client: LiveFerretsClient }): ReactNode {
  const daemon = useListDaemon();
  const provided = useAppHook(daemon, FERRETS_NEEDS_YOU_HOOK);
  const needing = useNeedsYou(isFerretsNeedsYou(provided) ? provided : undefined);
  const scopeHook = useAppHook(daemon, FERRETS_LIST_SCOPE_HOOK);
  const listScope = isFerretsListScope(scopeHook) ? scopeHook : undefined;
  const snapshot = useListScope(listScope);
  return (
    <FerretListBody
      client={client}
      needing={needing}
      {...(listScope === undefined ? {} : { scope: { hook: listScope, snapshot } })}
    />
  );
}

/** The provider of the list's focus and the answer it gave: what `FerretList` hands the body once the hook is read. */
export interface ListScopeRead {
  readonly hook: FerretsListScope;
  readonly snapshot: FerretListScopeSnapshot;
}

/** The list over an answer to "who waits on the owner" and "which folder is focused": what `FerretList` draws. */
export function FerretListBody({
  client,
  needing,
  scope,
}: {
  readonly client: LiveFerretsClient;
  readonly needing: NeedingYou;
  readonly scope?: ListScopeRead;
}): ReactNode {
  const router = useOptionalRouter();
  const daemon = useListDaemon();
  const openFerret = router === null ? undefined : ferretOfRoute(router.route);
  const wanted = useMemo(
    () => [...(openFerret === undefined ? [] : [openFerret]), ...needing.keys()],
    [openFerret, needing],
  );
  const { read, locked, unlock, press, reread } = useFerretList(client, wanted);
  const extras = useListExtras(client, read);
  const freeze = useListFreeze();
  const ferrets = useSettledRows(extras.ferrets, freeze.frozen);
  // A question just asked has no line for its first minute: the row says the ferret waits for you.
  const asking = useFerretsAsking(client, read.kind === 'ready' ? ferrets : undefined);
  const { device, set } = useDeviceControls();
  const showStopped = device.showStopped;
  const leadTitle = useLeadTitles(client, ferrets, showStopped);
  // The branches the reader flipped from how they would open by themselves (`openByDefault`). Kept while the list lives.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const restart = useRestartOutdated(
    client,
    read.kind === 'ready' ? ferrets : null,
    request => restartFerrets(client, request),
    daemon,
  );
  // A focus on a folder that is gone is dropped once the list is read, so the list never sits empty under a stale scope.
  const stale = read.kind === 'ready' && scope !== undefined && scopeIsStale(ferrets, scope.snapshot);
  useEffect(() => {
    if (stale) scope?.hook.recover();
  }, [stale, scope?.hook]);
  // The phone's page list keeps its place (`use-list-place.ts`): the scroll box is a state because it is not drawn until the list is read.
  const [listBox, setListBox] = useState<HTMLDivElement | null>(null);
  useListPlace(listBox, daemon, useDeviceViewport() === 'phone');
  const offline = useListOffline(daemon, read.kind === 'loading' && !locked);
  // "What is left" stands at the top of Insights (and as a card on the first page, which a phone shows only after a scroll): the row
  // leads to Insights, to the first page where Usage has none, and exists only where Logins is on.
  const loginsOffered = usePluginOffered(daemon, LOGINS_PLUGIN);
  const screenHref = useScreenHref();
  if (daemon === undefined) return null;
  const onNavigate = router === null ? undefined : (to: string) => router.navigate(to);
  const navigation = onNavigate === undefined ? {} : { onNavigate };

  // A VISIBLE wait, not the thin top bar: the list is drawn in the phone's overlay drawer, where the bar can be covered (the test
  // instance banner, the scrim), and an empty drawer reads as "no ferrets" (owner, OB-S2). The loader keeps the one 300 ms gate.
  const lockedLine = (
    <div className="fy-sbar__empty" data-sbar-link="locked" role="status">
      <p className="m-0">Locked. Unlock to see your ferrets.</p>
      <button className="kt-btn mt-2" data-sbar-unlock="" onClick={unlock} type="button">
        Unlock
      </button>
    </div>
  );
  if (read.kind === 'loading')
    return locked ? lockedLine : (offline ?? <Loading kind="page" compact label="Reading ferrets…" />);
  if (read.kind === 'failed' && locked) return lockedLine;
  if (read.kind === 'failed')
    return (
      <div className="fy-sbar__empty" role="alert">
        <p className="m-0">{read.sentence}</p>
        <button className="kt-btn mt-2" onClick={press} type="button">
          Retry
        </button>
      </div>
    );

  const onlyTag = device.listTag;
  const held =
    onlyTag === null
      ? ferrets
      : ferrets.filter(ferret => ferret.id === openFerret || ferret.tags?.includes(onlyTag) === true);
  const filter: FerretListFilter = openingFilter(
    device.sessionsMode,
    showStopped,
    held,
    ferret => ferret.id === openFerret,
    needing,
  );
  const view = ferretListView(
    held,
    filter,
    ferret => ferret.id === openFerret,
    { needing, group: device.groupNeedsYou },
    scope?.snapshot,
  );
  const focused = scope?.snapshot.scope ?? null;
  const pin = (ferret: ListedFerret) => (pinned: boolean) => {
    const about = { daemon, ferret: ferret.id, act: FERRET_ACTION_IDS.pin };
    pageLines.drop(about);
    setFerretPinned(client, ferret.id, pinned).then(reread, (reason: unknown) =>
      pageLines.say(about, {
        kind: 'refused',
        name: displayCallsign(ferret.name) || ferret.id,
        says: ` was not ${pinned ? 'pinned' : 'unpinned'}: ${failureSentence(reason)}`,
      }),
    );
  };
  const flip = (id: string) => () =>
    setFlipped(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const node =
    (groupPath?: string) =>
    ({ ferret, children }: FerretNode): ReactNode => {
      // Said on every helper, nested or not: one whose lead is pinned, waits on the owner, ended or works in another folder stands at the top.
      const startedBy = leadTitle(ferret);
      const waiting: FerretNeedsYou | undefined = needing.get(ferret.id);
      const waits = asking.has(ferret.id);
      const branch =
        children.length === 0
          ? undefined
          : {
              count: children.length,
              open:
                openByDefault({ ferret, children }, candidate => candidate.id === openFerret, needing) !==
                flipped.has(ferret.id),
              toggle: flip(ferret.id),
            };
      return (
        <FerretRow
          active={ferret.id === openFerret}
          daemon={daemon}
          ferret={ferret}
          key={ferret.id}
          onlyTag={onlyTag}
          {...(groupPath === undefined ? {} : { groupPath })}
          {...(startedBy === undefined ? {} : { helperOf: startedBy })}
          onPin={pin(ferret)}
          overlayKey={client}
          {...(branch === undefined ? {} : { branch })}
          {...(waiting === undefined ? {} : { needsYou: waiting })}
          {...(waits ? { asking: true as const } : {})}
          {...navigation}
        >
          {children.length === 0 ? undefined : children.map(node(groupPath))}
        </FerretRow>
      );
    };
  const rows = (ferrets: readonly ListedFerret[], groupPath?: string): ReactNode =>
    nestRows(ferrets).map(node(groupPath));
  const empty = view.pinned.length === 0 && view.needsYou.length === 0 && view.groups.length === 0;
  return (
    <div className="fy-sbar__ferrets" data-ferret-list="" data-sbar-density={device.density ?? 'full'}>
      <div
        className="fy-sbar__filters"
        data-sbar-digits={Math.min(
          3,
          Math.max(...MODE_SEGMENTS.map(segment => String(view.counts[segment.mode]).length)),
        )}
      >
        <fieldset aria-label="Show ferrets" className="fy-sbar__segment">
          {MODE_SEGMENTS.map(segment => (
            <button
              aria-label={`${segment.label}, ${view.counts[segment.mode]}`}
              aria-pressed={filter.mode === segment.mode}
              className="fy-sbar__seg"
              data-sbar-filter={segment.mode}
              key={segment.mode}
              onClick={() => set({ sessionsMode: segment.mode })}
              title={`${segment.hint} (${view.counts[segment.mode]})`}
              type="button"
            >
              <span>{segment.label}</span>
              <span className="fy-sbar__count">{view.counts[segment.mode]}</span>
            </button>
          ))}
        </fieldset>
        <ListOptions
          onOpen={extras.readMarks}
          {...(loginsOffered && onNavigate !== undefined
            ? { onWhatIsLeft: () => onNavigate(screenHref(daemon, 'usage', 'insights') ?? daemonHomeHref(daemon)) }
            : {})}
          restart={restart}
          toggles={{
            showStopped,
            // A window that left stopped ferrets out cannot say how many: no number, and the line below offers the rest.
            hiddenStopped: read.more && !extras.olderLoaded ? 0 : view.hiddenStopped,
            onShowStopped: on => set({ showStopped: on }),
            groupNeedsYou: device.groupNeedsYou,
            onGroupNeedsYou: on => set({ groupNeedsYou: on }),
          }}
          tags={{
            offered: tagTallies(showStopped ? ferrets : ferrets.filter(ferret => !isStopped(ferret))),
            only: onlyTag,
            onOnly: tag => set({ listTag: tag }),
          }}
        />
      </div>
      {onlyTag === null ? null : (
        <div className="fy-sbar__scope" data-sbar-only-tag={onlyTag}>
          <span className="truncate">Only {onlyTag}</span>
          <button className="kt-btn" data-sbar-only-tag-exit="" onClick={() => set({ listTag: null })} type="button">
            Show all
          </button>
        </div>
      )}
      {scope === undefined || focused === null ? null : (
        <div className="fy-sbar__scope" data-sbar-scope="">
          <span className="truncate">{scope.snapshot.groupOf(focused)?.name ?? folderBaseName(focused)}</span>
          <button className="kt-btn" data-sbar-scope-exit="" onClick={() => scope.hook.exit()} type="button">
            Show all folders
          </button>
        </div>
      )}
      <div className="fy-sbar__list scroll-thin fy-outer-room" data-room-axis="x" ref={setListBox} {...freeze.handlers}>
        {empty ? (
          <div className="fy-sbar__empty fy-room" data-with-ferret="">
            {/* Asleep only when nothing runs: with other ferrets live behind the filter, the line stands alone. */}
            {showAllOffer(filter, view) === 0 ? <EmptyFerret aside pose="sleep" /> : null}
            <p className="m-0">{emptyMessage(filter, view.hiddenStopped, onlyTag)}</p>
            {showAllOffer(filter, view) === 0 ? null : (
              <button
                className="kt-btn mt-2"
                data-sbar-show-all=""
                onClick={() => set({ sessionsMode: 'all' })}
                type="button"
              >
                {`Show all ${showAllOffer(filter, view)} ferret${showAllOffer(filter, view) === 1 ? '' : 's'}`}
              </button>
            )}
          </div>
        ) : (
          <>
            {view.pinned.length === 0 ? null : (
              <section aria-label="Pinned" className="fy-sbar__group fy-sbar__pinned" data-sbar-pinned-group="">
                <h2 className="fy-sbar__project">
                  <span className="truncate">Pinned</span>
                  <span className="fy-sbar__count">{view.pinned.length}</span>
                </h2>
                <ul>{rows(view.pinned)}</ul>
              </section>
            )}
            {view.needsYou.length === 0 ? null : (
              <section
                aria-label="Needs you"
                className="fy-sbar__group fy-sbar__needs-you"
                data-sbar-needs-you-group=""
              >
                <h2 className="fy-sbar__project">
                  <span className="truncate">Needs you</span>
                  <span className="fy-sbar__count">{view.needsYou.length}</span>
                </h2>
                <ul>{rows(view.needsYou)}</ul>
              </section>
            )}
            {view.groups.map(group => (
              <section aria-label={group.name} className="fy-sbar__group" key={group.path || group.name}>
                <h2 className="fy-sbar__project">
                  {scope === undefined || focused !== null ? (
                    <span className="truncate">{group.name}</span>
                  ) : (
                    <button
                      className="fy-sbar__focus truncate"
                      data-sbar-focus={group.path}
                      onClick={() => scope.hook.enter(group.path)}
                      title={`Show only ${group.name}`}
                      type="button"
                    >
                      {group.name}
                    </button>
                  )}
                  <span className="fy-sbar__count">{group.rows.length}</span>
                </h2>
                <ul>{rows(group.rows, group.path)}</ul>
              </section>
            ))}
          </>
        )}
      </div>
      {read.heldAt === undefined ? null : (
        <StaleMark className="fy-sbar__empty" now={Date.now()} refreshed={false} savedAt={read.heldAt} />
      )}
      {read.link === 'lost' ? (
        <p className="fy-sbar__empty" data-sbar-link="lost" role="status">
          Can’t reach this machine. Retrying.
        </p>
      ) : null}
      {locked ? lockedLine : null}
      {read.partial === true ? (
        <p className="fy-sbar__empty" data-sbar-partial="" role="status">
          Older or other ferrets may be missing.
        </p>
      ) : null}
      {showStopped && extras.olderOffered ? (
        <div className="fy-sbar__empty" data-sbar-older="">
          <p className="m-0">Older stopped ferrets are not shown.</p>
          <button className="kt-btn mt-2" data-sbar-load-older="" onClick={extras.loadOlder} type="button">
            Show all
          </button>
        </div>
      ) : null}
      {read.stale ? (
        <p className="fy-sbar__empty" data-sbar-stale="" role="status">
          {STALE_LIST}
        </p>
      ) : null}
      {/* v4's sessions bar ended in a primary "New session" button whatever the list held: the door to start one is
          never only a command-bar entry or an empty-list message. */}
      <div className="fy-sbar__footer">
        <NewFerretButton daemon={daemon} onNavigate={onNavigate} />
      </div>
    </div>
  );
}
