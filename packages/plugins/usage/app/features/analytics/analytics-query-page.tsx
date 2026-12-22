/** INSIGHTS › QUERY: ask the ledger any question. The text is the source of truth (`?q=` mirrors it); the protocol grammar parses it. */
import { useRead, viewerClock } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { browserClock, type DaemonConnection, daemonFerretPath, type UsageClient } from '../../shell.ts';
import { INSIGHTS_COLUMN_CLASS } from '../../shell/insights-frame.tsx';
import { Segmented } from '../../shell/segmented.tsx';
import { fetchAnalytics } from './analytics-api.ts';
import { ANALYTICS_QUERY_DEFAULT, AnalyticsQueryEditor, type AnalyticsRequest } from './analytics-custom-query.tsx';
import { AnalyticsFleetError, asSentence, type FleetAnswer, type MachineFailure } from './analytics-fanout.ts';
import { ANALYTICS_QUERY_EXAMPLES } from './analytics-query-examples.ts';
import { readAnalyticsQuery } from './analytics-query-text.ts';
import { type QueryView, type TrendBucket, trendPlan } from './analytics-query-trend.ts';
import { queryViewPreference } from './analytics-query-view-preference.ts';
import { AnalyticsResponseView, analyticsErrorMessage } from './analytics-response-view.tsx';
import {
  addSavedQuery,
  browserSavedQueriesStorage,
  loadSavedQueries,
  persistSavedQueries,
  removeSavedQuery,
  type SavedAnalyticsQuery,
  type SavedQueriesStorage,
} from './analytics-saved-queries.ts';

export interface AnalyticsQueryPageProps {
  readonly connection: DaemonConnection;
  /** This daemon's client; the default reads go through it. */
  readonly client: UsageClient;
  /** Every connected machine; only said in the caption (fan-out belongs to `requestRun`). */
  readonly connections?: readonly DaemonConnection[];
  /** Reads one answer, for value suggestions; injectable for deterministic render and screenshot harnesses. */
  readonly requestAnalytics?: AnalyticsRequest;
  /** Runs the query asked: one answer, the machines missing from it and where each session lives. Default: this machine alone. */
  readonly requestRun?: (query: string | undefined) => Promise<FleetAnswer>;
  /** The zone the requests were made in; a change re-runs the answer on screen. */
  readonly timeZone?: string;
  /** The clock "ran at" reads. */
  readonly now?: () => Date;
  /** A query handed in by a link; it is run at once. */
  readonly initialQuery?: string | null;
  /** Called with the canonical query after each run, so the shell can mirror it into `?q=`. */
  readonly onQueryChange?: (query: string) => void;
  /** Injectable browser storage for saved queries. */
  readonly savedStorage?: SavedQueriesStorage;
}

const PANEL = 'kt-panel grid min-w-0 content-start p-3';
const ROW_BUTTON = 'grid min-h-[44px] min-w-0 content-center text-left';

/** Keyed by the daemon, so switching daemons mounts a fresh body and a late answer from the old one never reaches the screen. */
export function AnalyticsQueryPage(props: AnalyticsQueryPageProps) {
  const { connection, client, timeZone, requestAnalytics: injected } = props;
  const requestAnalytics = useMemo<AnalyticsRequest>(
    () => injected ?? ((_daemon, query) => fetchAnalytics(client, query, timeZone)),
    [client, injected, timeZone],
  );
  return (
    <main
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-thin"
      aria-label="Insights query"
      data-daemon={connection.daemonId}
    >
      <QueryBody key={connection.daemonId} {...props} requestAnalytics={requestAnalytics} />
    </main>
  );
}

/** What one run produced: the answer, or why there is no trend of the text (neither is a failed query). */
type Outcome = {
  readonly fleet?: FleetAnswer;
  readonly refusal?: string;
  readonly note?: string;
  /** The query as the answer states it, which the editor then holds. */
  readonly shown?: string;
  readonly ranAt?: string;
} | null;

function QueryBody({
  connection,
  connections,
  requestAnalytics,
  requestRun,
  timeZone,
  now = browserClock.now,
  initialQuery,
  onQueryChange,
  savedStorage,
}: AnalyticsQueryPageProps & { readonly requestAnalytics: AnalyticsRequest }) {
  const [text, setText] = useState(initialQuery || ANALYTICS_QUERY_DEFAULT);
  /** The query last submitted, in the spelling its answer gave: what a zone, view or bucket change asks again. */
  const [asked, setAsked] = useState<string | null>(null);
  const [runs, setRuns] = useState(0);
  const view = queryViewPreference.use();
  const [bucket, setBucket] = useState<TrendBucket>('day');
  const held = useRef<Outcome>(null);

  const read = useRead(async (): Promise<Outcome> => {
    if (asked === null) return null;
    const plan = view === 'trend' ? trendPlan(asked, bucket) : null;
    if (plan && !plan.ok) return { refusal: plan.reason };
    const query = (plan?.query ?? asked).trim() || undefined;
    const fleet = requestRun
      ? await requestRun(query)
      : { response: await requestAnalytics(connection, query), failed: [], daemonOf: () => connection.daemonId };
    // A trend asks a DERIVED query; the editor keeps the reader's own, in its canonical spelling.
    const parsed = plan && readAnalyticsQuery(asked);
    return {
      fleet,
      shown: parsed?.ok ? parsed.parsed.canonical : plan ? asked : fleet.response.query,
      ranAt: viewerClock(now()),
      ...(plan?.ok && plan.addedRange !== undefined
        ? {
            note: `No range was given, so this trend covers the last ${plan.addedRange}. Add a range such as [90d] to change it.`,
          }
        : {}),
    };
  }, [runs, timeZone, view, bucket]);
  const outcome = read.value;
  const querying = asked !== null && outcome === undefined && read.error === undefined;
  // The answer on screen stays while the next is asked for, and goes when a run fails.
  if (outcome !== undefined) held.current = outcome;
  if (read.error !== undefined) held.current = null;
  const shown = outcome ?? (querying ? held.current : null);

  // A rerun the reader did not ask for never overwrites a draft they are still typing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new answer applies
  useEffect(() => {
    if (outcome?.shown === undefined) return;
    if (text === asked) setText(outcome.shown);
    setAsked(outcome.shown);
    onQueryChange?.(outcome.shown);
  }, [outcome]);

  const submit = useCallback((source: string) => {
    setAsked(source);
    setRuns(count => count + 1);
  }, []);
  // A link's query runs when it arrives, not each time the page renders.
  useEffect(() => {
    if (initialQuery) submit(initialQuery);
  }, [initialQuery, submit]);
  const runText = (source: string) => {
    setText(source);
    submit(source);
  };

  const loadValues = useCallback(
    async (label: string): Promise<readonly string[]> => {
      const previous = held.current?.fleet?.response;
      const response = (previous?.parsed.groupBy as readonly string[] | undefined)?.includes(label)
        ? previous
        : await requestAnalytics(connection, `count by (${label})`);
      if (response?.kind !== 'aggregate') return [];
      const values = response.results.map(row => row.labels[label]);
      return [
        ...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0)),
      ].sort();
    },
    [connection, requestAnalytics],
  );

  // The controls describe the submitted query, never the draft being typed.
  const trend = view === 'trend' ? trendPlan(asked ?? text, bucket) : null;
  const fleet = shown?.fleet;
  const machines = connections?.length ?? 1;
  return (
    <div className={`${INSIGHTS_COLUMN_CLASS} grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 pb-8 pt-3`}>
      <p className="m-0 text-meta text-muted">
        Ask any question of the session ledger · {machines > 1 ? `across ${machines} machines` : 'this machine'}
      </p>
      <AnalyticsQueryEditor
        value={text}
        onValueChange={setText}
        onRun={() => submit(text)}
        querying={querying}
        loadValues={loadValues}
      />
      <ResultView
        view={view}
        // The plan is the source of truth for the bucket: a time label the query already names wins.
        bucket={trend?.ok ? trend.bucket : bucket}
        fixed={trend?.ok === true && trend.fixed}
        onBucket={setBucket}
      />
      <div aria-live="polite" aria-busy={querying} className="grid min-w-0 gap-4" data-analytics-query-result="">
        {querying && (
          <p role="status" className="m-0 py-3 text-cell text-muted">
            Running the query…
          </p>
        )}
        {read.error !== undefined && <RunFailureNotice error={read.error} />}
        {!querying && shown?.refusal && (
          <p role="status" className="m-0 text-cell text-muted" data-analytics-trend-refusal="">
            {shown.refusal}
          </p>
        )}
        {!querying && read.error === undefined && !shown?.fleet && !shown?.refusal && (
          <p className="m-0 text-cell text-muted">Run a query, or start from an example below.</p>
        )}
        {fleet && (
          <>
            {shown?.note && (
              <p className="m-0 text-meta text-muted" data-analytics-trend-note="">
                {shown.note}
              </p>
            )}
            <MissingMachines failed={fleet.failed} />
            <AnalyticsResponseView
              response={fleet.response}
              chart
              sessionHref={row => daemonFerretPath(fleet.daemonOf(row.id) ?? connection.daemonId, row.id)}
            />
            {shown?.ranAt && <p className="m-0 text-2xs text-faint">Ran at {shown.ranAt}</p>}
          </>
        )}
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-stretch gap-4 sm:grid-cols-2">
        <SavedQueries text={text} onRun={runText} storage={savedStorage} />
        <Examples onRun={runText} />
      </div>
    </div>
  );
}

/** With several machines, EACH ONE NAMED with its own reason: the first machine's alone hid a readable refusal behind another's bare 500. */
function RunFailureNotice({ error }: { readonly error: unknown }) {
  const box = 'm-0 rounded-panel border border-err-border bg-err-bg px-panel py-2 text-cell text-err';
  if (!(error instanceof AnalyticsFleetError && error.failed.length > 1))
    return (
      <p role="alert" className={box}>
        The query failed: {analyticsErrorMessage(error)}
      </p>
    );
  return (
    <div role="alert" className={`${box} grid gap-xs`} data-analytics-run-failed="">
      <p className="m-0">The query failed on every machine:</p>
      <ul className="m-0 grid list-disc gap-xs pl-5">
        {error.failed.map(outcome => (
          <li key={outcome.machine.connection.daemonId} className="break-words">
            {outcome.machine.name}: {asSentence(outcome.error)}
          </li>
        ))}
      </ul>
    </div>
  );
}

const VIEW_OPTIONS = [
  { id: 'single', label: 'Single', title: 'One result for the whole query' },
  { id: 'trend', label: 'Trend', title: 'The same result over time' },
] as const;

const BUCKET_OPTIONS = [
  { id: 'day', label: 'Daily' },
  { id: 'week', label: 'Weekly' },
] as const;

/** Single result or trend; a trend also says how finely it is cut. `fixed`: the query itself groups by the bucket. */
function ResultView({
  view,
  bucket,
  fixed,
  onBucket,
}: {
  readonly view: QueryView;
  readonly bucket: TrendBucket;
  readonly fixed: boolean;
  readonly onBucket: (bucket: TrendBucket) => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-md gap-y-sm" data-analytics-result-view="">
      <div className="w-44">
        <Segmented<QueryView>
          label="Result view"
          name="analytics-result-view"
          options={VIEW_OPTIONS}
          value={view}
          onChoose={queryViewPreference.write}
        />
      </div>
      {view === 'trend' && (
        <>
          <div className="w-44">
            <Segmented<TrendBucket>
              label="Trend bucket"
              name="analytics-trend-bucket"
              options={BUCKET_OPTIONS.map(option =>
                fixed && option.id !== bucket
                  ? { ...option, disabled: true, title: `The query groups by ${bucket} itself` }
                  : option,
              )}
              value={bucket}
              onChoose={onBucket}
            />
          </div>
          {fixed && (
            <p className="m-0 text-meta text-muted" data-analytics-bucket-locked="">
              The query groups by {bucket} itself.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** The machines a result leaves out, named under it: never a silent zero for them. */
function MissingMachines({ failed }: { readonly failed: readonly MachineFailure[] }) {
  if (failed.length === 0) return null;
  return (
    <ul role="status" className="m-0 grid list-none gap-xs p-0 text-meta text-warn" data-analytics-failed="">
      {failed.map(outcome => (
        <li key={outcome.machine.connection.daemonId}>
          {outcome.machine.name} did not answer: {asSentence(outcome.error)} Its sessions are not in this result.
        </li>
      ))}
    </ul>
  );
}

function SavedQueries({
  text,
  onRun,
  storage,
}: {
  readonly text: string;
  readonly onRun: (query: string) => void;
  readonly storage: SavedQueriesStorage | undefined;
}) {
  const nameId = useId();
  const store = useMemo(() => storage ?? browserSavedQueriesStorage(), [storage]);
  const [saved, setSaved] = useState<readonly SavedAnalyticsQuery[]>(() => loadSavedQueries(store));
  const [name, setName] = useState('');
  const [kept, setKept] = useState(true);
  const valid = readAnalyticsQuery(text).ok && text.trim() !== '' && name.trim() !== '';
  const commit = (next: readonly SavedAnalyticsQuery[]) => {
    setSaved(next);
    setKept(persistSavedQueries(store, next));
  };
  return (
    <section aria-labelledby={`${nameId}-title`} className={`${PANEL} gap-3`} data-analytics-saved="">
      <h3 id={`${nameId}-title`} className="m-0 text-cell font-semibold text-fg">
        Saved queries
      </h3>
      <form
        className="flex min-w-0 gap-2"
        onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          commit(addSavedQuery(saved, name, text, () => globalThis.crypto.randomUUID()));
          setName('');
        }}
      >
        <label htmlFor={nameId} className="sr-only">
          Name for the current query
        </label>
        <input
          id={nameId}
          className="kt-input min-h-[44px] min-w-0 flex-1"
          value={name}
          maxLength={80}
          placeholder="Name this query"
          onChange={event => setName(event.currentTarget.value)}
        />
        <Button type="submit" variant="outline" disabled={!valid} className="min-h-[44px] shrink-0">
          Save
        </Button>
      </form>
      {!kept && (
        <p role="status" className="m-0 text-2xs text-warn">
          This browser would not keep the list; it lasts until the page closes.
        </p>
      )}
      {saved.length === 0 ? (
        <p className="m-0 text-cell text-muted">Nothing saved yet. Name the query above and save it.</p>
      ) : (
        <ul className="m-0 grid list-none gap-1 p-0">
          {saved.map(item => (
            <li key={item.id} className="flex min-w-0 items-center gap-2" data-analytics-saved-item={item.name}>
              <button
                type="button"
                onClick={() => onRun(item.query)}
                className={`${ROW_BUTTON} flex-1`}
                title={item.query}
              >
                <span className="truncate text-cell font-medium text-fg">{item.name}</span>
                <span className="mono truncate text-2xs text-muted">{item.query}</span>
              </button>
              <button
                type="button"
                aria-label={`Delete saved query ${item.name}`}
                onClick={() => commit(removeSavedQuery(saved, item.id))}
                className="kt-btn kt-btn--sm min-h-[44px] min-w-[44px] shrink-0 text-muted"
                data-variant="ghost"
              >
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Examples({ onRun }: { readonly onRun: (query: string) => void }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={`${PANEL} gap-2`} data-analytics-examples="">
      <h3 id={titleId} className="m-0 text-cell font-semibold text-fg">
        Examples
      </h3>
      <ul className="m-0 grid list-none gap-1 p-0">
        {ANALYTICS_QUERY_EXAMPLES.map(example => (
          <li key={example.id}>
            <button
              type="button"
              onClick={() => onRun(example.query)}
              title={example.hint}
              className={`${ROW_BUTTON} w-full`}
            >
              <span className="truncate text-cell font-medium text-fg">{example.title}</span>
              <span className="mono truncate text-2xs text-muted">{example.query}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
