// SESSION COST — the side pane's answer to "what has this session cost so far?".
//
// Answer first: two numbers (this session, and this session with its children), then the split by
// model, then the context, turns and cache share. No table and no query box: every row is a label, a
// bar and an amount, so the amount is on screen at any pane width down to 320px. The query language is
// one link away — "Open in Insights" arrives at the Insights page with this session's tree already
// in Custom query.
//
// Two reads, both through the paired connection the pane was given. The session's own row goes through
// the session-scoped read, where the DAEMON enforces the id, so nothing in this pane can widen into a
// fleet query. Its children come from one read of the session's tree, filtered to its descendants here.
// A daemon or session switch remounts the body (it is keyed), so a late answer for the previous session
// lands in an unmounted instance and is never shown.

import {
  type AnalyticsRawSession,
  type AnalyticsResponse,
  costFloorReason,
  costFloorSentence,
  notCountedAgainLine,
  InsightsChanged,
} from '../../../contract/index.ts';
import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { requestSidePanel, useOptionalRouter, useSlotPanels } from '@ferretry/app';
import { isGrantRefusal } from '@ferretry/kernel/manifest';
import { DataViewSwitch, Loading, RouteLink, useDataView, useDocumentVisible } from '@ferretry/app/ui';
import { FerretsChanged, FerretStateSchema } from '@ferretry/core-ferrets/contract';
import type { LiveUsageClient } from '../../hooks/use-config-file-changes.ts';
import { fetchLiveCost } from '../../lib/live-cost.ts';
import { useContextPanelVisible } from '../context/use-context.ts';
import { childrenWords, readAgainMs, routeWithOwn, type SessionMoney, sessionMoney } from './session-live-money.ts';

import {
  browserClock,
  type DaemonConnection,
  type DaemonSessionScope,
  daemonInsightsQueryPath,
  type UsageClient,
} from '../../shell.ts';
import { fetchAnalytics, fetchSessionAnalytics } from './analytics-api.ts';
import { CostSplit, UnpricedChip } from './analytics-cost-rows.tsx';
import { CostDonut, TokensDonut } from './analytics-cool.tsx';
import { formatTokens, formatUsd } from './analytics-overview.ts';
import { analyticsErrorMessage } from './analytics-response-view.tsx';
import { analyticsIdQuery } from './session-analytics-query.ts';
import { type SessionCost, sessionCost, sessionTreeMatcher } from './session-cost.ts';

/** What a read asks beyond its query: `running` adds the ferrets running now, as rows made when it is asked. */
interface SessionAnalyticsAsk {
  readonly running?: boolean;
}

/** Injectable request seam for the session-scoped read. */
export type SessionAnalyticsRequest = (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  query?: string,
  ask?: SessionAnalyticsAsk,
) => Promise<AnalyticsResponse>;

/** Injectable read of the session's tree (a fleet query), used only when the cost route cannot answer. */
export type SessionFleetRequest = (daemon: DaemonConnection, query?: string) => Promise<AnalyticsResponse>;

/** Shows this ferret's Time panel beside its chat: `daemon` is the machine, `ferret` the one this pane is about. */
type OpenTime = (target: { readonly daemon: string; readonly ferret: string }) => void;

const openTimePanel: OpenTime = ({ daemon, ferret }) => requestSidePanel({ daemon, ferret, panelId: 'time' });

/** The query "Open in Insights" carries: cost by model across this session's whole tree. */
export const sessionAnalyticsLinkQuery = (session: Pick<AnalyticsRawSession, 'id'>): string =>
  `sum by (model) ${sessionTreeMatcher(session)}`;

export interface SessionAnalyticsSurfaceProps {
  readonly connection: DaemonConnection;
  /** This daemon's client; the default reads go through it. */
  readonly client: UsageClient;
  readonly scope: DaemonSessionScope;
  /** Injectable for deterministic render and screenshot harnesses. */
  readonly requestAnalytics?: SessionAnalyticsRequest;
  /** Injectable fleet read used for the session's tree. */
  readonly requestFleetAnalytics?: SessionFleetRequest;
  /** Injectable: opens this ferret's Time panel. Defaults to the workspace's own side-panel request. */
  readonly openTime?: OpenTime;
  /** Injectable: whether the layout places Time beside this ferret. Defaults to the layout's own answer. */
  readonly timePlaced?: boolean;
  /** Injectable: the least wait between two reads made on events (many events at once are one read). */
  readonly rereadMs?: number;
  /** Injectable: how often a ferret that is running is read again (the Time panel's own live rhythm). */
  readonly liveMs?: number;
}

/** At most one read per this long on events: a burst of them is one read. */
const REREAD_MS = 2_500;
/** A ferret that is running is read again this long AFTER the last read ended; one that is only settling (ended, children pending), three times as long (30 s). */
const LIVE_POLL_MS = 10_000;
/** The ended rows below a ferret are asked again at least this often, whatever happened (an event or a changed member asks sooner). */
const TREE_KEEP_MS = 120_000;

/** The scrolling content only; the side pane owns the titlebar and close chrome. */
export function SessionAnalyticsSurface({
  connection,
  client,
  scope,
  requestAnalytics: injected,
  requestFleetAnalytics: injectedFleet,
  openTime = openTimePanel,
  timePlaced,
  rereadMs = REREAD_MS,
  liveMs = LIVE_POLL_MS,
}: SessionAnalyticsSurfaceProps) {
  // Time is offered only where the layout places it: a link to a panel that is not there would do nothing.
  const placed = useSlotPanels('ferret.side').some(panel => panel.plugin === 'usage' && panel.id === 'time');
  // Through the shell's per-daemon client by default.
  const requestAnalytics = useMemo<SessionAnalyticsRequest>(
    () => injected ?? ((daemon, target, query, ask) => fetchSessionAnalytics(daemon, client, target, query, ask)),
    [client, injected],
  );
  const requestFleet = useMemo<SessionFleetRequest>(
    () => injectedFleet ?? ((_daemon, query) => fetchAnalytics(client, query)),
    [client, injectedFleet],
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-panel pb-4 pt-3 scroll-thin">
      <SessionCostBody
        key={`${scope.daemonId}\u0000${scope.sessionId}`}
        connection={connection}
        daemonId={scope.daemonId}
        sessionId={scope.sessionId}
        client={client}
        requestAnalytics={requestAnalytics}
        requestFleet={requestFleet}
        openTime={openTime}
        timePlaced={timePlaced ?? placed}
        rereadMs={rereadMs}
        liveMs={liveMs}
      />
    </div>
  );
}

type CostState =
  | { readonly status: 'loading' }
  /** `refused`: a right was taken away (403): not a failed read, so it is not read again by itself. */
  | { readonly status: 'error'; readonly error: string; readonly refused?: true }
  /** Not in the index and no figure from the cost route. `ferret`: running, ended, or that this page could not tell. */
  | {
      readonly status: 'not-counted';
      readonly ferret: 'running' | 'ended' | 'unknown';
      /** The cost route answered (it is reading this ferret now), so the page can say its cost is being read. */
      readonly routeAnswered: boolean;
    }
  /**
   * Counted. `row` is the ferret's own row of the index (its tokens, model split and context; absent while it has none).
   * `money` is the money of the ferret and everything under it, ONE source per id (see `sessionMoney`); absent only when the
   * cost route could not answer, and then the figures are the row's and the tree's, as before. `live`: something of it still runs.
   */
  | {
      readonly status: 'ready';
      readonly cost: SessionCost | undefined;
      readonly money: SessionMoney | undefined;
      readonly live: boolean;
      /** The page took its figures from the rows alone because a read FAILED (the cost route, or any read after it): the sum is a floor and is read again. */
      readonly routeFailed?: true;
    };

/**
 * What the registry says of this ferret: running (any state but stopped), ended, or unknown when the read fails or the
 * answer is not one this page knows. Never a guess: the page claims a state only when it was told.
 */
const ferretStateOf = async (client: UsageClient, ferretId: string): Promise<'running' | 'ended' | 'unknown'> => {
  try {
    const answer = await client.call('GET /v1/ferrets/:ferretId', { params: { ferretId }, quiet: true });
    const state = FerretStateSchema.safeParse((answer as { readonly state?: unknown } | null)?.state);
    if (!state.success) return 'unknown';
    return state.data === 'stopped' ? 'ended' : 'running';
  } catch {
    return 'unknown';
  }
};

/** The daemon's word for a cost it could not state because the transcript was not read to its end. */
const NOT_READ_GAP = 'transcript_incomplete';

/** Machines whose daemon refused the `running` question (an old one): not asked again for the life of this page. */
const refusesRunning = new Set<string>();

/** The cost route's answer, or undefined when it could not be read. A right taken away is not "could not be read": it throws. */
const readMoney = async (client: UsageClient, ferretId: string) => {
  try {
    return await fetchLiveCost(client, ferretId);
  } catch (reason) {
    if (isGrantRefusal(reason)) throw reason;
    return undefined;
  }
};

const rawRows = (response: AnalyticsResponse): readonly AnalyticsRawSession[] =>
  response.kind === 'raw' ? response.results : [];

/** The ids of the tree's rows that `mark` holds for. */
const idsOf = (tree: AnalyticsResponse | undefined, mark: (row: AnalyticsRawSession) => boolean): ReadonlySet<string> =>
  new Set((tree === undefined ? [] : rawRows(tree)).filter(mark).map(row => row.id));

function SessionCostBody({
  connection,
  daemonId,
  sessionId,
  client,
  requestAnalytics,
  requestFleet,
  openTime,
  timePlaced,
  rereadMs,
  liveMs,
}: {
  readonly connection: DaemonConnection;
  readonly liveMs: number;
  readonly client: UsageClient;
  readonly openTime: OpenTime;
  readonly timePlaced: boolean;
  readonly rereadMs: number;
  readonly daemonId: DaemonSessionScope['daemonId'];
  readonly sessionId: string;
  readonly requestAnalytics: SessionAnalyticsRequest;
  readonly requestFleet: SessionFleetRequest;
}) {
  const [state, setState] = useState<CostState>({ status: 'loading' });
  const router = useOptionalRouter();

  // WHEN IT READS: on an event for this ferret or the index (at most one per `rereadMs`: a burst is one read), and while something
  // runs, `liveMs` after the LAST READ ENDED. One read at a time; an event that comes during one is read once it has ended.
  // Nothing is read while the browser tab is hidden or the side pane is closed or on another tab (one read when it is shown again).
  const [round, setRound] = useState(0);
  const [settled, setSettled] = useState(0);
  const visible = useDocumentVisible();
  const pane = useContextPanelVisible(sessionId);
  const onScreen = visible && (pane.ref.current === null || pane.shown);
  const onScreenNow = useRef(onScreen);
  onScreenNow.current = onScreen;
  const missed = useRef(false);
  const wasHidden = useRef(false);
  const waiting = useRef<(() => void) | undefined>(undefined);
  const reading = useRef(false);
  const again = useRef(false);
  const readAgain = useCallback(() => {
    if (!onScreenNow.current) {
      missed.current = true;
      return;
    }
    if (reading.current) {
      again.current = true;
      return;
    }
    setRound(previous => previous + 1);
  }, []);
  const wake = useCallback(() => {
    if (!onScreenNow.current) {
      missed.current = true;
      return;
    }
    if (waiting.current !== undefined) return;
    waiting.current = browserClock.after(() => {
      waiting.current = undefined;
      readAgain();
    }, rereadMs);
  }, [readAgain, rereadMs]);
  useEffect(() => {
    if (!onScreen) {
      wasHidden.current = true;
      return;
    }
    // Shown again after being hidden: read at once, not after another wait.
    if (!missed.current && !wasHidden.current) return;
    missed.current = false;
    wasHidden.current = false;
    treeDirty.current = true;
    readAgain();
  }, [onScreen, readAgain]);
  useEffect(() => {
    const live = client as LiveUsageClient;
    const stopFerret = live.subscribe?.(FerretsChanged, change => {
      if (change.ferret === sessionId) {
        treeDirty.current = true;
        wake();
      }
    });
    const stopIndex = live.subscribe?.(InsightsChanged, () => {
      treeDirty.current = true;
      wake();
    });
    return () => {
      stopFerret?.();
      stopIndex?.();
      waiting.current?.();
      waiting.current = undefined;
    };
  }, [client, sessionId, wake]);

  const pollMs =
    state.status === 'ready'
      ? readAgainMs(
          {
            running: state.live,
            notCounted: state.money?.settling === true,
            failed: state.routeFailed === true,
          },
          liveMs,
        )
      : state.status === 'not-counted'
        ? state.ferret === 'running'
          ? liveMs
          : state.ferret === 'ended'
            ? liveMs * 3
            : undefined
        : state.status === 'error' && state.refused !== true
          ? liveMs * 3
          : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `settled` is the trigger: the timer starts again from the END of every read.
  useEffect(() => {
    if (pollMs === undefined || !onScreen) return;
    return browserClock.after(readAgain, pollMs);
  }, [pollMs, settled, onScreen, readAgain]);

  // What the page showed last, so a figure never falls to nothing when a read cannot state it (said as "at least").
  const lastRow = useRef<AnalyticsRawSession | undefined>(undefined);
  const lastMicros = useRef(new Map<string, number>());
  const lastReady = useRef<Extract<CostState, { status: 'ready' }> | undefined>(undefined);
  // The ended rows below this ferret change only when a ferret ends or the index is written, so they are kept between looks (3,000 of them cost
  // the daemon about 0.1 s a look) and asked again on an event, when the members or their states differ, or after TREE_KEEP_MS.
  const treeHeld = useRef<{ tree: AnalyticsResponse | undefined; signature: string; at: number } | undefined>(
    undefined,
  );
  const treeDirty = useRef(true);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is the trigger: a new round asks for a new read.
  useEffect(() => {
    let current = true;
    reading.current = true;
    const load = async (): Promise<CostState> => {
      const target = { daemonId, sessionId };
      const query = analyticsIdQuery(sessionId);
      // The ferret's own row of the index. Ask for the ferrets running now unless this machine's daemon refused that once.
      // The ended rows below this ferret (archived ones too, once the daemon fills the tree label): one query by its tree.
      const readTree = async (): Promise<AnalyticsResponse | undefined> => {
        try {
          return await requestFleet(connection, sessionTreeMatcher({ id: sessionId }));
        } catch (reason) {
          if (isGrantRefusal(reason)) throw reason;
          return undefined;
        }
      };
      const readOwnRow = async (): Promise<AnalyticsRawSession | undefined> => {
        if (!refusesRunning.has(daemonId)) {
          try {
            return rawRows(await requestAnalytics(connection, target, query, { running: true })).find(
              row => row.id === sessionId,
            );
          } catch (reason) {
            if ((reason as { readonly status?: unknown } | null)?.status !== 400) throw reason;
            refusesRunning.add(daemonId);
          }
        }
        return rawRows(await requestAnalytics(connection, target, query)).find(row => row.id === sessionId);
      };
      const [row, cost] = await Promise.all([readOwnRow(), readMoney(client, sessionId)]);
      const signature =
        cost === undefined
          ? ''
          : cost.sessions
              .map(member => `${String(member.id)}:${member.state === 'stopped' ? 'stopped' : 'live'}`)
              .sort()
              .join(',');
      const held = treeHeld.current;
      const askTree =
        held === undefined ||
        treeDirty.current ||
        held.tree === undefined ||
        held.signature !== signature ||
        browserClock.now().getTime() - held.at >= TREE_KEEP_MS;
      // The flag is cleared BEFORE the read: an event that comes while the tree is being read sets it again and the next look asks again.
      if (askTree) treeDirty.current = false;
      const tree = askTree ? await readTree() : held.tree;
      if (askTree) treeHeld.current = { tree, signature, at: browserClock.now().getTime() };
      const below = new Map(
        (tree === undefined ? [] : rawRows(tree))
          .filter(each => each.id !== sessionId && each.state !== 'running')
          .map(each => [each.id, each.equivalentApiCostUsdMicros] as const),
      );
      // An ended row that was read (it has tokens) and has no price: counted, with no price to count with. It is not "not counted yet".
      const unpricedRows = new Set(
        (tree === undefined ? [] : rawRows(tree))
          .filter(each => each.id !== sessionId && each.state !== 'running' && each.equivalentApiCostUsdMicros === null)
          .filter(each => (each.tokens ?? 0) > 0)
          .map(each => each.id),
      );
      // Ended and not indexed yet: a row stands for it with its figures unknown. It is no figure: the last one stays.
      const ending = row?.state === 'ended' && row.tokens === null && row.costGap === NOT_READ_GAP;
      const usable = row !== undefined && !ending ? row : undefined;
      if (usable !== undefined) lastRow.current = usable;
      const shown = usable ?? lastRow.current;
      // ONE SOURCE PER ID: this ferret's final row of the index when it has one, else the cost route's total, else the last figure.
      // A ferret the cost route says runs again (a resume) has an old ended row in the index until its next pass: that row is not final.
      const resumed =
        cost?.sessions.some(member => String(member.id) === sessionId && member.state !== 'stopped') === true;
      const final = usable !== undefined && usable.state !== 'running' && !resumed;
      // The route answered without this ferret (archived): it gets its own row in its place, as an ended ferret. ONE way to add up.
      const priced =
        cost === undefined || shown === undefined
          ? cost
          : routeWithOwn(cost, sessionId, shown.equivalentApiCostUsdMicros);
      const routeMoney =
        priced === undefined
          ? undefined
          : sessionMoney(priced, sessionId, {
              ...(final || (cost !== undefined && cost !== priced && usable !== undefined)
                ? {
                    own:
                      // Not counted again yet: the cost route's figure is the right one. One that KEEPS its older count is the best there is.
                      waits(usable)
                        ? { micros: null, floor: false }
                        : {
                            micros: usable?.equivalentApiCostUsdMicros ?? null,
                            floor: usable !== undefined && costFloorReason(usable) !== undefined,
                          },
                  }
                : {}),
              previous: lastMicros.current,
              finalRows: below,
              floorRows: idsOf(tree, row => costFloorReason(row) !== undefined),
              oldRows: idsOf(tree, waits),
              unpricedRows,
              treeIncomplete: tree === undefined || (tree.kind === 'raw' && tree.truncated),
            });
      // A tree read that FAILED (not one that was cut) is read again soon: the sum is a floor until it answers.
      const money = routeMoney === undefined || tree !== undefined ? routeMoney : { ...routeMoney, settling: true };
      if (money !== undefined)
        // A 0 is never remembered: it would come back as a floor of "at least $0.00".
        for (const [id, micros] of money.micros) if (micros !== null && micros > 0) lastMicros.current.set(id, micros);
      if (money === undefined) {
        // The cost route FAILED: the row and its tree, as the page always read them.
        // The route failed for a round: money shown before stays, said as "at least", and the page goes on reading as it did. The
        // rows and their tree are the fallback only when the route never answered.
        const before = lastReady.current;
        if (before?.money !== undefined)
          return {
            ...before,
            money: {
              ...before.money,
              ownFloor: before.money.ownMicros !== null,
              totalFloor: true,
              childrenPartial: true,
              settling: true,
            },
          };
        if (shown === undefined)
          return { status: 'not-counted', ferret: await ferretStateOf(client, sessionId), routeAnswered: false };
        return {
          status: 'ready',
          // The cost route FAILED: whatever the rows sum to is a floor (a helper the tree does not name, a tree that failed), so the children
          // are said as "N+" and the sum as "at least", and the page reads again until the route answers.
          cost: sessionCost(shown, tree === undefined ? [] : rawRows(tree), true),
          money: undefined,
          live: shown.state === 'running',
          routeFailed: true,
        };
      }
      if (shown === undefined && money.ownMicros === null)
        return { status: 'not-counted', ferret: money.ownRunning ? 'running' : 'ended', routeAnswered: true };
      const ready = {
        status: 'ready',
        // An ended row of a ferret that has been resumed describes the run before: its split, tokens and context are not shown beside the live money.
        cost:
          shown === undefined || (money.ownRunning && shown.state !== 'running')
            ? undefined
            : sessionCost(shown, [], false),
        money,
        live: money.running || shown?.state === 'running',
      } as const;
      lastReady.current = ready;
      return ready;
    };
    load()
      .then(
        next => {
          if (current) setState(next);
        },
        (reason: unknown) => {
          if (!current) return;
          // A right TAKEN AWAY removes the figures (as the Time panel does). Any other failure leaves what is on screen; only a
          // first read that fails says so.
          if (isGrantRefusal(reason)) {
            lastRow.current = undefined;
            lastReady.current = undefined;
            lastMicros.current.clear();
            treeHeld.current = undefined;
            setState({ status: 'error', error: analyticsErrorMessage(reason), refused: true });
            return;
          }
          // A read that fails leaves what is on screen, but as a floor ("at least") and read again soon.
          setState(shown =>
            shown.status === 'ready'
              ? shown.money !== undefined
                ? {
                    ...shown,
                    money: {
                      ...shown.money,
                      ownFloor: shown.money.ownMicros !== null,
                      totalFloor: true,
                      childrenPartial: true,
                      settling: true,
                    },
                  }
                : { ...shown, routeFailed: true }
              : shown.status === 'not-counted'
                ? shown
                : { status: 'error', error: analyticsErrorMessage(reason) },
          );
        },
      )
      .finally(() => {
        reading.current = false;
        if (current) setSettled(previous => previous + 1);
        if (current && again.current) {
          again.current = false;
          setRound(previous => previous + 1);
        }
      });
    return () => {
      current = false;
      reading.current = false;
    };
  }, [client, connection, daemonId, requestAnalytics, requestFleet, round, sessionId]);

  // The link opens THIS ferret and everything below it, whichever pack it belongs to (never the whole pack of a helper).
  const link = daemonInsightsQueryPath(daemonId, sessionAnalyticsLinkQuery({ id: sessionId }));

  return (
    <section ref={pane.ref} aria-label="Session cost" className="grid min-w-0 gap-md" data-session-cost={state.status}>
      <div className="justify-self-end">
        <DataViewSwitch />
      </div>
      <div
        aria-live={state.status === 'ready' ? 'off' : 'polite'}
        aria-busy={state.status === 'loading'}
        className="grid min-w-0 gap-md"
      >
        {state.status === 'loading' && <Loading kind="panel" label="Reading this session's cost…" />}
        {state.status === 'error' && (
          <p role="alert" className="m-0 text-meta text-err">
            Cost could not load: {state.error} Nothing was assumed to be zero.
          </p>
        )}
        {state.status === 'not-counted' && (
          <>
            <p className="m-0 text-cell text-muted" data-not-counted={state.ferret}>
              {state.ferret === 'running'
                ? state.routeAnswered
                  ? 'This ferret is still running. Its cost is being read. Time counts live.'
                  : 'This ferret is still running. Its cost comes here when it ends. Time counts live.'
                : state.ferret === 'ended'
                  ? 'Not counted yet. It comes with the next read.'
                  : 'Not counted yet. Whether this ferret is still running could not be read.'}
            </p>
            {state.ferret === 'running' && timePlaced && (
              <button
                type="button"
                onClick={() => openTime({ daemon: daemonId, ferret: sessionId })}
                className="inline-flex min-h-[44px] items-center gap-xs justify-self-start text-meta text-accent hover:underline"
                data-open-time=""
              >
                See its Time
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            )}
          </>
        )}
        {state.status === 'ready' && (
          <SessionCostFigures
            cost={state.cost}
            money={state.money}
            live={state.live}
            routeFailed={state.routeFailed === true}
          />
        )}
      </div>
      <RouteLink
        to={link}
        {...(router ? { onNavigate: router.navigate } : {})}
        className="inline-flex min-h-[44px] items-center gap-xs justify-self-start text-meta text-accent hover:underline"
        data-open-analytics=""
      >
        Open in Insights
        <ChevronRight size={14} aria-hidden="true" />
      </RouteLink>
    </section>
  );
}

function CostFigure({
  label,
  value,
  note,
  unpriced,
}: {
  readonly label: string;
  readonly value: string;
  readonly note: string;
  readonly unpriced: number;
}) {
  return (
    <div className="grid min-w-0 content-start gap-xs bg-surface px-sm py-sm" data-cost-figure={label}>
      <span className="text-meta text-muted">{label}</span>
      <span className="flex flex-wrap items-center gap-xs">
        <span className="mono text-title font-semibold tabular-nums text-fg">{value}</span>
        <UnpricedChip count={unpriced} />
      </span>
      <span className="text-2xs text-muted">{note}</span>
    </div>
  );
}

/** Whether a row still waits to be counted again; one that was tried and keeps its older count does not. */
const waits = (row: Pick<AnalyticsRawSession, 'countedOldWay' | 'keepsOldPrice'> | undefined): boolean =>
  row?.countedOldWay === true && row.keepsOldPrice !== true;

/** A sum of money in words: "At least" when it leaves something out, "Not known yet" when no priced call stands behind it. */
const moneyWords = (micros: number | null, floor: boolean, noPrice = false): string => {
  // A floor below one cent says nothing ("at least" can be much more): it is no figure. Calls with no price are said as that.
  if (micros === null || (floor && micros < 10_000)) return noPrice ? 'No price known' : 'Not known yet';
  return `${floor ? 'At least ' : ''}${formatUsd(micros)}`;
};

function SessionCostFigures({
  cost,
  money,
  live,
  routeFailed,
}: {
  /** The page took the rows alone because a read failed: the sum is a floor. */
  readonly routeFailed: boolean;
  /** The ferret's own row, with the model split and context. Absent while the index has no row for it. */
  readonly cost: SessionCost | undefined;
  /** The money of the ferret and everything under it, one source per id. Absent when the cost route could not answer. */
  readonly money: SessionMoney | undefined;
  readonly live: boolean;
}) {
  const cool = useDataView() === 'cool';
  const session = cost?.session;
  // "So far" while anything of the tree runs. "At least" whenever a member has no figure yet, in part or none, running or not.
  const ownSo = money === undefined ? live : money.ownRunning;
  const treeSo = money === undefined ? live : money.running;
  const own = money === undefined ? (session?.equivalentApiCostUsdMicros ?? null) : money.ownMicros;
  const childrenCount = money?.children ?? cost?.children ?? 0;
  const childrenPartial = money?.childrenPartial ?? cost?.childrenPartial ?? false;
  const unseen = money?.unseen ?? 0;
  // Why this ferret's own ended cost is "at least" (which model has no price, a long prompt, a count that is not exact).
  const floor = session === undefined || ownSo || own === null ? undefined : costFloorReason(session);
  const facts = [
    ...(session === undefined || session.contextEndPercent === null
      ? []
      : [`Context at ${Math.round(session.contextEndPercent)}%`]),
    ...(session === undefined || session.turns === null ? [] : [`${session.turns} turns`]),
    ...(cost === undefined || cost.cacheReadPercent === null
      ? []
      : [`cache reads ${Math.round(cost.cacheReadPercent)}%`]),
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-border bg-border">
        <CostFigure
          label={`This session${ownSo ? ' so far' : ''}`}
          value={
            money === undefined
              ? own === null
                ? live
                  ? 'Not known yet'
                  : 'No list price'
                : moneyWords(own, floor !== undefined)
              : moneyWords(own, money.ownFloor, money.ownNoPrice)
          }
          note={
            session === undefined || session.tokens === null
              ? 'Tokens not counted'
              : `${formatTokens(session.tokens)} tokens${ownSo ? ' so far' : ''}`
          }
          unpriced={0}
        />
        <CostFigure
          label={`With children${treeSo ? ' so far' : ''}`}
          value={
            money === undefined
              ? moneyWords(cost?.withChildrenMicros ?? 0, routeFailed || cost?.childrenPartial === true, false)
              : moneyWords(money.totalMicros, money.totalFloor, money.totalNoPrice)
          }
          note={`${childrenWords(childrenCount, childrenPartial)}${
            unseen > 0 ? `${childrenCount === 0 ? '' : ', '}${unseen} not counted yet` : ''
          }`}
          unpriced={money === undefined ? (cost?.unpriced ?? 0) : 0}
        />
      </div>
      {/* The split is made from the rows: one still to be counted again would name dollars the figure above does not. */}
      {cost !== undefined &&
        cost.session.equivalentApiCostUsdMicros !== null &&
        !waits(cost.session) &&
        (cool ? (
          <>
            <CostDonut
              childrenPartial={cost.childrenPartial}
              label="This ferret by model"
              shares={cost.models}
              unpriced={cost.unpriced}
            />
            <TokensDonut
              parts={[
                { key: 'input', label: 'Input', value: cost.session.inputTokens },
                { key: 'output', label: 'Output', value: cost.session.outputTokens },
                { key: 'cacheRead', label: 'Cache read', value: cost.session.cachedInputTokens },
                { key: 'cacheWrite', label: 'Cache write', value: cost.session.cacheWriteInputTokens },
              ]}
            />
          </>
        ) : (
          <CostSplit label="This ferret by model" shares={cost.models} unpriced={cost.unpriced} />
        ))}
      {treeSo && (
        <p className="m-0 text-meta text-muted" data-live-note="">
          {ownSo
            ? 'This ferret is still running, so these figures grow. They are read again by themselves.'
            : 'A ferret under this one is still running, so the total grows. It is read again by itself.'}
        </p>
      )}
      {session?.countedOldWay === true && !waits(session) && (
        <p className="m-0 text-meta text-muted" data-cost-older="">
          {notCountedAgainLine({ waiting: 0, kept: 1 })}
        </p>
      )}
      {floor !== undefined && (
        <p className="m-0 text-meta text-muted" data-cost-floor="">
          {costFloorSentence(floor, { model: session?.pricingModel })}
        </p>
      )}
      {facts.length > 0 && <p className="m-0 text-meta text-muted">{facts.join(' · ')}</p>}
      <p className="m-0 text-2xs text-muted">
        Equivalent API cost: what these tokens cost at API rates, never billed spend.
      </p>
    </>
  );
}
