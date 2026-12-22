import { type AppComponent, type PanelProps, endpointsClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type PackTable, PacksEndpoints } from '../../contract/index.ts';
import { LastReported } from '../features/pack-tree/last-reported.tsx';
import { MessageDiagram, type MessagesRead, messagesOpenPreference } from '../features/pack-tree/message-diagram.tsx';
import { PackLedger } from '../features/pack-tree/pack-ledger.tsx';
import { HideEndedButton, ViewSwitch } from '../features/pack-tree/pack-toolbar.tsx';
import { PhoneList } from '../features/pack-tree/phone-list.tsx';
import { ReportSheet } from '../features/pack-tree/report-sheet.tsx';
import { type EventsRead, StateLog } from '../features/pack-tree/state-log.tsx';
import { TreeCanvas } from '../features/pack-tree/tree-canvas.tsx';
import { useShown } from '../features/pack-tree/use-shown.ts';
import { useWidth } from '../features/pack-tree/use-width.ts';
import { type PacksClient, refusalSentence } from '../lib/client.ts';
import {
  CANVAS_NODE_LIMIT,
  defaultHideEnded,
  depthsOf,
  formatTotalCost,
  hiddenNote,
  totalWhy,
  MANY_MEMBERS,
  membersOf,
  totalIsFloor,
  totalsOf,
  treeOf,
  type ViewMode,
  visibleMembers,
} from '../lib/pack-model.ts';
import { chatTarget } from '../lib/chat-link.ts';
import { oneAtATime } from '../lib/one-at-a-time.ts';
import {
  daemonOfClient,
  Loading,
  requestSidePanel,
  useDocumentVisible,
  useOptionalRouter,
  useScreenHref,
  useShellClock,
} from '../ui.ts';

/** How long after one read finishes the next starts, while the panel is on screen, in milliseconds. */
const REFRESH_MS = 10_000;
/** Below this width the pack is an indented list; at or above it the tree can be drawn. */
const TREE_MIN_WIDTH = 560;
/** At or above this width the feed and the log sit beside the tree instead of under it. */
const WIDE_MIN_WIDTH = 900;
/** How many messages the diagram asks for (the daemon cuts to the newest and says how many it left out). */
const MESSAGES_ASKED = 200;
/** A pack of more than this many drawn members opens as a list; the tree is one tap away. */
const TREE_DEFAULT_MAX = 30;

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly table: PackTable; readonly stale?: string }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * THE PACK VIEW (`ferret.side`, id `pack`): one ferret and its sub-ferrets as a tree — node cards on a pannable, zoomable canvas,
 * a ledger of what each spent, what each last reported and the state changes — or, in a narrow column, the same as an
 * indented list. It is an instance tab: it opens from "+" and from the ferret's menu, never from a fixed tab.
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
    const [messages, setMessages] = useState<MessagesRead>({ kind: 'loading' });
    const [showFerretry, setShowFerretry] = useState(false);
    const messagesOpen = messagesOpenPreference.use() === 'open';
    const [mode, setMode] = useState<ViewMode | undefined>(undefined);
    const [report, setReport] = useState<string | undefined>(undefined);
    const [unlinked, setUnlinked] = useState(false);
    const screenHref = useScreenHref();
    const router = useOptionalRouter();
    const daemon = daemonOfClient(client);
    /** Opens a ferret's chat on THIS machine through the shell's own route table; says so when the shell has no such page. */
    const openChat = useCallback(
      (id: string): void => {
        // The chat of THIS ferret is on this very page (an expanded column covers it): ask the shell to take the column back to it.
        if (id === subject) requestSidePanel({ daemon, ferret: id, panelId: 'chat' });
        const to = chatTarget(screenHref, daemon, id);
        setUnlinked(to === undefined);
        if (to === undefined) return;
        if (router === null) window.location.assign(to);
        else router.navigate(to);
      },
      [screenHref, daemon, router, subject],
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

    // The message diagram reads only while it is OPEN and the panel is on screen, on its own one-at-a-time loop: a closed section costs the machine nothing.
    const readMessages = live && messagesOpen;
    const messageRequest = useRef(oneAtATime()).current;
    useEffect(() => {
      if (!readMessages || subject === undefined) return undefined;
      let stopped = false;
      let cancel: () => void = () => {};
      const refresh = async (): Promise<void> => {
        const answer = await messageRequest(
          () =>
            api.messages({
              params: { ferretId: subject },
              query: { limit: String(MESSAGES_ASKED), ...(showFerretry ? { ferretry: '1' } : {}) },
            }),
          () => stopped,
        );
        if (stopped || answer === undefined) return;
        setNowMs(clock.now());
        setMessages(previous =>
          answer.ok
            ? { kind: 'ready', messages: answer.value }
            : previous.kind === 'ready'
              ? previous
              : { kind: 'failed', message: refusalSentence(answer.reason) },
        );
        cancel = clock.after(REFRESH_MS, () => void refresh());
      };
      void refresh();
      return () => {
        stopped = true;
        cancel();
      };
    }, [readMessages, subject, clock, messageRequest, showFerretry]);

    const table = read.kind === 'ready' ? read.table : undefined;
    const members = useMemo(() => (table === undefined ? [] : membersOf(table)), [table]);
    const hide = hideEnded ?? (table === undefined ? false : defaultHideEnded(table));
    const { shown, hidden } = useMemo(() => visibleMembers(members, hide), [members, hide]);
    const tree = useMemo(() => treeOf(shown), [shown]);
    const depths = useMemo(() => depthsOf(shown), [shown]);
    const totals = useMemo(() => totalsOf(shown), [shown]);
    const cost = formatTotalCost(totals);
    const wide = width >= WIDE_MIN_WIDTH;
    const canDrawTree = width >= TREE_MIN_WIDTH;
    const chosen: ViewMode = mode ?? (shown.length <= TREE_DEFAULT_MAX ? 'tree' : 'list');
    const asTree = canDrawTree && chosen === 'tree';
    const reported = report === undefined ? undefined : members.find(member => member.id === report);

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
        {read.kind === 'loading' && live ? <Loading kind="bar" label="Reading the pack…" /> : null}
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
              <span className="fy-pk-counts" data-pack-counts="">
                {totals.needsYou > 0 ? (
                  <span className="fy-pk-needs">
                    <i className="fy-pk-dot" data-tone="needs" />
                    {totals.needsYou} needs you
                  </span>
                ) : null}
                {totals.working + totals.starting > 0 ? (
                  <span>
                    <i className="fy-pk-dot" data-tone="working" />
                    {totals.working + totals.starting} working
                  </span>
                ) : null}
                {totals.idle > 0 ? (
                  <span>
                    <i className="fy-pk-dot" data-tone="idle" />
                    {totals.idle} at prompt
                  </span>
                ) : null}
                {totals.done > 0 ? (
                  <span>
                    <i className="fy-pk-dot" data-tone="done" />
                    {totals.done} done
                  </span>
                ) : null}
              </span>
              <span className="fy-pk-grow" />
              {table.rows.some(row => row.state === 'ended') ? (
                <HideEndedButton count={hidden} hidden={hide} onToggle={() => setHideEnded(!hide)} />
              ) : null}
              {canDrawTree ? <ViewSwitch onChange={setMode} value={chosen} /> : null}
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
            {table.rows.length === 0 ? (
              <p className="fy-pk-empty" data-pack-empty="">
                {table.root.name} has no sub-ferrets yet. When it starts one, the tree appears here and fills in as they
                work.
              </p>
            ) : null}
            <div className="fy-pk-cols">
              <div className="fy-pk-main">
                <div className="fy-pk-overview">
                  {table.rows.length === 0 ? null : asTree ? (
                    <TreeCanvas
                      height={shown.length > MANY_MEMBERS ? 520 : 340}
                      limit={CANVAS_NODE_LIMIT}
                      nodes={tree.nodes}
                      nowMs={nowMs}
                      onOpen={openChat}
                      root={tree.root}
                    />
                  ) : (
                    <PhoneList depths={depths} members={shown} onOpen={openChat} onReport={setReport} />
                  )}
                </div>
                <section className="fy-pk-sec fy-pk-sec-ledger">
                  <h2 className="fy-pk-h">
                    Ledger <span>measured from each ferret's own turns</span>
                  </h2>
                  <PackLedger
                    compact={!canDrawTree}
                    explained={!asTree}
                    depths={depths}
                    hiddenEnded={hidden}
                    members={shown}
                    onOpen={openChat}
                    totals={totals}
                  />
                </section>
                <MessageDiagram
                  nowMs={nowMs}
                  onFerretry={setShowFerretry}
                  onToggle={open => messagesOpenPreference.write(open ? 'open' : 'closed')}
                  open={messagesOpen}
                  phone={!canDrawTree}
                  read={messages}
                  showFerretry={showFerretry}
                />
              </div>
              <aside className="fy-pk-side">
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
        <ReportSheet member={reported} nowMs={nowMs} onClose={() => setReport(undefined)} onOpenChat={openChat} />
      </section>
    );
  };
};
