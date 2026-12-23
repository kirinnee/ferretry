import { type AppComponent, type PanelProps, endpointsClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type PackTable, PacksEndpoints } from '../../contract/index.ts';
import { CardActionsContext, type CardActions } from '../features/pack-graph/helper-card.tsx';
import { TreeCanvas } from '../features/pack-tree/tree-canvas.tsx';
import { PackCard, PackChip, PackMore } from '../features/pack-graph/pack-card.tsx';
import { PackGraph } from '../features/pack-graph/pack-graph.tsx';
import { LastReported } from '../features/pack-tree/last-reported.tsx';
import { CostNote, costLegend, PackLedger } from '../features/pack-tree/pack-ledger.tsx';
import { HideEndedButton, OpenAllButton, ViewSwitch } from '../features/pack-tree/pack-toolbar.tsx';
import { DetailsBody, DetailsSheet } from '../features/pack-graph/pack-details.tsx';
import { MessagesSection } from '../features/pack-messages/messages-section.tsx';
import { type EventsRead, StateLog } from '../features/pack-tree/state-log.tsx';
import { useShown } from '../features/pack-tree/use-shown.ts';
import { useWidth } from '../features/pack-tree/use-width.ts';
import { type PacksClient, refusalSentence } from '../lib/client.ts';
import { branchesOf, openAll, packTree, startOpen, withToggled } from '../lib/pack-fold.ts';
import {
  ancestorsOf,
  CANVAS_NODE_LIMIT,
  defaultHideEnded,
  depthsOf,
  formatTotalCost,
  hiddenNote,
  totalWhy,
  membersOf,
  totalIsFloor,
  totalsOf,
  type ViewMode,
  visibleMembers,
} from '../lib/pack-model.ts';
import { useFerretLink } from '../lib/ferret-link.ts';
import { oneAtATime } from '../lib/one-at-a-time.ts';
import { Button, daemonOfClient, Loading, requestSidePanel, useDocumentVisible, useShellClock } from '../ui.ts';

/** How long after one read finishes the next starts, while the panel is on screen, in milliseconds. */
const REFRESH_MS = 10_000;
/** Below this width the pack is the List; at or above it the Graph can be drawn. */
const TREE_MIN_WIDTH = 560;
/** At or above this width the feed and the log sit beside the tree instead of under it. */
const WIDE_MIN_WIDTH = 900;

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly table: PackTable; readonly stale?: string }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * THE PACK VIEW (`ferret.side`, id `pack`): one ferret and its family as one page — who started it above, "You are here", and the
 * ferrets it started as cards, each folding the ones it started — with a ledger of what each spent, what each last reported
 * and the state changes. The page is a Graph (a tree drawn downwards, in as many columns as the canvas is wide, one column on a
 * phone) or the same cards as a List; the Graph is the default at every width. It stands in the default side panels
 * (`layouts/default.yaml`) and also opens from "+" and from the ferret's menu.
 *
 * It makes two reads for the whole pack (the table and the state-changes log), never one per ferret, and re-reads both every
 * ten seconds. A pack with many members starts with its ended ferrets hidden and says how many; every long list is paged.
 */
export const createPanel = (client: PacksClient): AppComponent<PanelProps> => {
  const api = endpointsClient(PacksEndpoints, client);
  return function PackPanel({ subject }: PanelProps) {
    const clock = useShellClock();
    const root = useRef<HTMLElement>(null);
    const width = useWidth(root, 1_000);
    const [read, setRead] = useState<Read>({ kind: 'loading' });
    const [events, setEvents] = useState<EventsRead>({ kind: 'loading' });
    const [nowMs, setNowMs] = useState(() => clock.now());
    const [hideEnded, setHideEnded] = useState<boolean | undefined>(undefined);
    const [mode, setMode] = useState<ViewMode | undefined>(undefined);
    const [report, setReport] = useState<string | undefined>(undefined);
    const [unlinked, setUnlinked] = useState(false);
    /**
     * Which branches are open once the reader has pressed one. It lives here, not in the table, so a branch stays open when the
     * pack is read again. Until then the tree is as it starts: the ferrets above and "You are here" open, nothing deeper.
     */
    const [chosenOpen, setChosenOpen] = useState<ReadonlySet<string> | undefined>(undefined);
    const daemon = daemonOfClient(client);
    const link = useFerretLink(daemon);
    /** Opens a ferret's chat on THIS machine through the shell's own route table; says so when the shell has no such page. */
    const openChat = useCallback(
      (id: string): void => {
        // The chat of THIS ferret is on this very page (an expanded column covers it): ask the shell to take the column back to it.
        if (id === subject) requestSidePanel({ daemon, ferret: id, panelId: 'chat' });
        setUnlinked(!link.open(id));
      },
      [link, daemon, subject],
    );

    // Reads happen only while this panel is the one on screen and the page is visible, one request at a time, and the next one is
    // armed only when the last has finished: a slow machine is never asked again before it has answered.
    const onScreen = useShown(root);
    const pageVisible = useDocumentVisible();
    const live = onScreen && pageVisible && subject !== undefined;
    const oneRequest = useRef(oneAtATime()).current;
    useEffect(() => {
      if (!live || subject === undefined) return undefined;
      let stopped = false;
      let cancel: () => void = () => {};
      const refresh = async (): Promise<void> => {
        // A request sent before a hide cannot be taken back: this run waits for it to settle before it sends its own.
        const table = await oneRequest(
          () => api.table({ params: { ferretId: subject } }),
          () => stopped,
        );
        if (stopped || table === undefined) return;
        const log = await oneRequest(
          () => api.events({ params: { ferretId: subject } }),
          () => stopped,
        );
        if (stopped || log === undefined) return;
        setNowMs(clock.now());
        setRead(previous =>
          table.ok
            ? { kind: 'ready', table: table.value }
            : previous.kind === 'ready'
              ? { kind: 'ready', table: previous.table, stale: refusalSentence(table.reason) }
              : { kind: 'failed', message: refusalSentence(table.reason) },
        );
        setEvents(previous =>
          log.ok
            ? { kind: 'ready', events: log.value }
            : previous.kind === 'ready'
              ? previous
              : { kind: 'failed', message: refusalSentence(log.reason) },
        );
        cancel = clock.after(REFRESH_MS, () => void refresh());
      };
      void refresh();
      return () => {
        stopped = true;
        cancel();
      };
    }, [live, subject, clock, oneRequest]);

    const table = read.kind === 'ready' ? read.table : undefined;
    const members = useMemo(() => (table === undefined ? [] : membersOf(table)), [table]);
    const hide = hideEnded ?? (table === undefined ? false : defaultHideEnded(table));
    const { shown, hidden } = useMemo(() => visibleMembers(members, hide), [members, hide]);
    // The ferrets above the asked one hang above it as a chain; they are drawn and listed, never counted in the pack's totals.
    const above = useMemo(() => (table === undefined ? [] : ancestorsOf(table)), [table]);
    /** The ferrets whose folded waiting helpers the reader asked to see (their "+6 waiting" chip was pressed). */
    const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
    const tree = useMemo(() => packTree(above, shown, unfolded), [above, shown, unfolded]);
    const openSet = useMemo(() => chosenOpen ?? startOpen(tree), [chosenOpen, tree]);
    const folded = useMemo(() => branchesOf(shown, openSet, CANVAS_NODE_LIMIT), [shown, openSet]);
    const branches = useMemo(() => openAll(shown), [shown]);
    const everyBranch = useMemo(() => new Set([...startOpen(tree), ...branches]), [branches, tree]);
    /** The parents whose waiting helpers are folded into a "+N waiting" chip: "Open all" unfolds them too. */
    const chipParents = useMemo(
      () => new Set([...tree.nodes.values()].flatMap(node => (node.more === undefined ? [] : [node.more.parent]))),
      [tree],
    );
    const allOpen =
      everyBranch.size + chipParents.size > 0 &&
      [...everyBranch].every(id => openSet.has(id)) &&
      [...chipParents].every(id => unfolded.has(id));
    const depths = useMemo(() => depthsOf(shown), [shown]);
    const totals = useMemo(() => totalsOf(shown), [shown]);
    const cost = formatTotalCost(totals);
    const wide = width >= WIDE_MIN_WIDTH;
    const canDrawTree = width >= TREE_MIN_WIDTH;
    const chosen: ViewMode = mode ?? 'graph';
    const asGraph = chosen === 'graph';
    // The cards ask the page for a link, an open, a fold and a report through one stable value, so a read draws none of them again.
    const openRef = useRef<ReadonlySet<string>>(openSet);
    openRef.current = openSet;
    const latest = useRef({ link, openChat });
    latest.current = { link, openChat };
    const actions = useMemo<CardActions>(
      () => ({
        hrefOf: id => latest.current.link.hrefOf(id),
        open: id => latest.current.openChat(id),
        toggle: id => {
          if (id.startsWith('more:')) setUnfolded(current => withToggled(current, id.slice('more:'.length)));
          else setChosenOpen(current => withToggled(current ?? openRef.current, id));
        },
        report: setReport,
        select: setReport,
      }),
      [],
    );
    // The band under "You are here" when it has nothing to show: no helpers at all, or every one ended and hidden.
    const emptyBand =
      folded.first.length > 0 ? undefined : table === undefined ? undefined : table.rows.length === 0 ? (
        <NoHelpers />
      ) : (
        <AllEnded count={hidden}>
          <HideEndedButton count={hidden} hidden={hide} onToggle={() => setHideEnded(!hide)} />
        </AllEnded>
      );
    /** Closing the wide details gives the focus back to that card's Details button, not to the page body. */
    const returnTo = useRef<string | undefined>(undefined);
    const closeDetails = () => {
      returnTo.current = report;
      setReport(undefined);
    };
    useEffect(() => {
      if (report !== undefined || returnTo.current === undefined) return;
      const id = returnTo.current;
      returnTo.current = undefined;
      for (const button of document.querySelectorAll<HTMLElement>('.fy-tc-details'))
        if (button.closest('[data-pack-card]')?.getAttribute('data-pack-card') === id) button.focus();
    }, [report]);
    useEffect(() => {
      if (!wide || report === undefined) return;
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        // Another field of the app (the chat's, say) keeps its Escape: only from this page, or from nowhere in particular.
        const at = document.activeElement;
        if (at !== null && at !== document.body && at.closest('[data-pack-panel]') === null) return;
        returnTo.current = report;
        setReport(undefined);
      };
      document.addEventListener('keydown', onKey);
      return () => document.removeEventListener('keydown', onKey);
    }, [wide, report]);
    const reported = report === undefined ? undefined : [...above, ...members].find(member => member.id === report);

    if (subject === undefined) return null;
    return (
      <section
        aria-label="Pack"
        className="fy-pk"
        data-layout={wide ? 'wide' : canDrawTree ? 'mid' : 'narrow'}
        data-pack-panel=""
        ref={root}
      >
        {/* A panel nobody is looking at reads nothing, so it is not waiting: a bar here would stay up for as long as the tab is hidden. */}
        {read.kind === 'loading' && live ? (
          <Loading kind={table === undefined ? 'panel' : 'bar'} label="Reading the pack…" />
        ) : null}
        {read.kind === 'failed' ? (
          <p className="fy-pk-empty" role="alert">
            The pack could not be read: {read.message}
          </p>
        ) : null}
        {table === undefined ? null : (
          <>
            <div className="fy-pk-summary" data-pack-summary="">
              <b>{totals.members === 1 ? '1 ferret' : `${totals.members} ferrets`}</b>
              <span className="fy-pk-total" data-pack-total-cost="">
                {cost === undefined ? (
                  <>
                    <b>No total yet</b>
                    <span className="fy-pk-floor" data-pack-unavailable="">
                      {' '}
                      · {totalWhy(shown)}
                    </span>
                  </>
                ) : (
                  <>
                    <b>{cost}</b> so far
                  </>
                )}
                {cost !== undefined && totalIsFloor(totals) ? (
                  <span className="fy-pk-floor"> · {totals.unpriced + totals.floors} not fully priced</span>
                ) : null}
                {totals.hidden > 0 ? (
                  <span className="fy-pk-floor" data-pack-hidden="">
                    {' '}
                    · {hiddenNote(totals)}
                  </span>
                ) : null}
              </span>
              {above.length === 0 ? null : (
                <span className="fy-pk-above-note" data-pack-above-note="">
                  {above.length === 1 ? '1 ferret above is' : `${above.length} ferrets above are`} not counted
                </span>
              )}
              <span className="fy-pk-counts" data-pack-counts="">
                {totals.needsYou > 0 ? (
                  <span className="fy-pk-needs">
                    <i className="fy-pk-dot" data-tone="needs" />
                    {totals.needsYou} {totals.needsYou === 1 ? 'needs' : 'need'} you
                  </span>
                ) : null}
              </span>
              <span className="fy-pk-grow" />
              {table.rows.some(row => row.state === 'ended') ? (
                <HideEndedButton count={hidden} hidden={hide} onToggle={() => setHideEnded(!hide)} />
              ) : null}
              {branches.size === 0 && chipParents.size === 0 ? null : (
                <OpenAllButton
                  allOpen={allOpen}
                  onToggle={() => {
                    setChosenOpen(allOpen ? startOpen(tree) : everyBranch);
                    setUnfolded(allOpen ? new Set() : chipParents);
                  }}
                />
              )}
              <ViewSwitch onChange={setMode} value={chosen} />
            </div>
            {read.kind === 'ready' && read.stale !== undefined ? (
              <p className="fy-pk-note" role="status">
                Showing the last reading: it could not be refreshed ({read.stale}).
              </p>
            ) : null}
            {unlinked ? (
              <p className="fy-pk-note" data-pack-unlinked="" role="status">
                This machine has no chat page to open, so the chat could not be opened from here.
              </p>
            ) : null}
            <div className="fy-pk-cols">
              <div className="fy-pk-main">
                <div className="fy-pk-overview">
                  {folded.here === undefined ? null : (
                    <CardActionsContext.Provider value={actions}>
                      {asGraph ? (
                        <>
                          <TreeCanvas
                            here={tree.here}
                            limit={CANVAS_NODE_LIMIT}
                            nodes={tree.nodes}
                            onSelect={setReport}
                            onToggle={actions.toggle}
                            open={openSet}
                            renderCard={(id, info) => {
                              const node = tree.nodes.get(id);
                              if (node === undefined) return null;
                              if (node.more !== undefined)
                                return (
                                  <PackMore
                                    count={node.more.count}
                                    open={node.more.open === true}
                                    word={node.more.word}
                                  />
                                );
                              return info.chip ? (
                                <PackChip member={node.member} />
                              ) : (
                                <PackCard here={id === tree.here} narrow={info.narrow} member={node.member} />
                              );
                            }}
                            root={tree.root}
                            selected={report}
                          />
                          {emptyBand}
                        </>
                      ) : (
                        <PackGraph
                          above={above}
                          empty={emptyBand}
                          first={folded.first}
                          here={folded.here}
                          view="list"
                        />
                      )}
                    </CardActionsContext.Provider>
                  )}
                  {asGraph || costLegend(totals) === '' ? null : (
                    <div className="fy-pk-note" data-pack-price-note="">
                      <CostNote members={shown} totals={totals} />
                    </div>
                  )}
                  {folded.held === 0 ? null : (
                    <p className="fy-pk-note" data-pack-held="" role="status">
                      {folded.held === 1 ? '1 more ferret is' : `${folded.held} more ferrets are`} not drawn here: fold
                      a branch to see the rest, or find it in the ledger below.
                    </p>
                  )}
                  <MessagesSection api={api} live={live} phone={!canDrawTree} subject={subject} />
                </div>
                <section className="fy-pk-sec fy-pk-sec-ledger">
                  <h2 className="fy-pk-h">
                    Ledger <span>measured from each ferret's own turns</span>
                  </h2>
                  <PackLedger
                    compact={!canDrawTree}
                    explained={!asGraph}
                    depths={depths}
                    hiddenEnded={hidden}
                    members={shown}
                    onOpen={openChat}
                    totals={totals}
                  />
                </section>
              </div>
              <aside className="fy-pk-side">
                {wide && reported !== undefined ? (
                  <section aria-label="Details" className="fy-pk-sec fy-pk-sec-details" data-pack-details-panel="">
                    <h2 className="fy-pk-h">
                      Details
                      <Button onClick={closeDetails} size="sm" variant="quiet">
                        Close
                      </Button>
                    </h2>
                    <DetailsBody member={reported} nowMs={nowMs} onOpenChat={openChat} />
                  </section>
                ) : null}
                <section className="fy-pk-sec fy-pk-sec-feed">
                  <h2 className="fy-pk-h">
                    Last reported <span>newest first</span>
                  </h2>
                  <LastReported members={shown} nowMs={nowMs} />
                </section>
                <section className="fy-pk-sec fy-pk-sec-log">
                  <h2 className="fy-pk-h">State changes</h2>
                  <StateLog nowMs={nowMs} read={events} />
                </section>
              </aside>
            </div>
          </>
        )}
        {wide ? null : (
          <DetailsSheet member={reported} nowMs={nowMs} onClose={() => setReport(undefined)} onOpenChat={openChat} />
        )}
      </section>
    );
  };
};

/** Every ferret it started has ended, and the page hides ended ones: say so, with the way to see them. */
function AllEnded({ count, children }: { readonly count: number; readonly children: React.ReactNode }) {
  return (
    <div className="fy-pg-empty" data-pack-all-ended="">
      <b>{count === 1 ? 'The helper it started has ended' : `All ${count} helpers it started have ended`}</b>
      {children}
    </div>
  );
}

/** What a Pack is for, in the band where the ferrets it started would be. */
function NoHelpers() {
  return (
    <div className="fy-pg-empty" data-pack-empty="">
      <b>No helpers yet</b>
      <p>Pack shows this ferret’s family: who started it, and the helpers it starts for parts of its work.</p>
      <p>Each helper shows here with what it last said, how it is doing and what it costs.</p>
      <p>Ask the ferret to split the work. Pack mode, in its Modes menu, must be on.</p>
    </div>
  );
}
