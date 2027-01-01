/**
 * ONE LOOP'S PAGE, where a `~L4` leads (a tab beside the chat, `loops-panel.tsx`; `loop/:loop` under its machine where there is none):
 * what it is for, whether it is on, when it runs next, and its last runs with their ferrets and reports. It only shows: a loop is made, changed and stopped where it is today (`fy loop`, a ferret's command).
 */
import {
  daemonHomeHref,
  daemonOfClient,
  useAppHook,
  useRead,
  useRouter,
  useScreenHref,
  WorkProse,
} from '@ferretry/app';
import { Button, RouteLink, useNow } from '@ferretry/app/ui';
import { FERRETS_PLUGIN, FERRETS_TEXT_READER_HOOK, isFerretsTextReader } from '@ferretry/core-ferrets/contract';
import { endpointsClient, type PluginClient, type ScreenProps } from '@ferretry/kernel/manifest';
import { formatLoopRef, type LoopId, type LoopRow, LoopIdSchema, type RunRow } from '@ferretry/plugin-loops/contract';
import type { Instant } from '@ferretry/std';
import { type ReactNode, useEffect } from 'react';
import { LoopsEndpoints } from '../../contract/index.ts';
import { ageLabel } from '../lib/detail-view.ts';
import { haltedWhy, loopState, loopTrigger, runTone, runWhy, runWords } from '../lib/loop-view.ts';

/** Loops says nothing when a run begins or ends, so the page asks again while it is on screen. */
const PAGE_EVERY_MS = 15_000;
/** The runs shown: enough to see whether it works. */
const RUNS_SHOWN = '10';

/** "Tue, Dec 29, 9:00 AM", on the reader's own clock. */
const at = (instant: Instant): string =>
  new Date(instant).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

/** The words of one ferret (or of the loop itself) with the signs in them proved and pressed as in the chat. */
type Reader = (ferret: string | undefined, words: ReactNode) => ReactNode;

function Run({
  run,
  now,
  chat,
  reader,
}: {
  readonly run: RunRow;
  readonly now: number;
  readonly chat: string | undefined;
  readonly reader: Reader;
}) {
  const { navigate } = useRouter();
  const why = runWhy(run);
  const when = run.endedAt ?? run.startedAt;
  const age = when === null ? null : ageLabel(when, now);
  return (
    <li data-loop-run={run.runId}>
      <p className="fy-loop__run">
        <span className="kt-badge" data-tone={runTone(run)}>
          {runWords(run)}
        </span>
        {when === null ? null : (
          <time className="fy-loop__quiet" dateTime={when} title={at(when)}>
            {age === 'now' ? 'just now' : `${age} ago`}
          </time>
        )}
        {chat === undefined ? null : (
          <RouteLink className="fy-loop__chat" onNavigate={navigate} to={chat}>
            Open its chat
          </RouteLink>
        )}
      </p>
      {why === undefined ? null : <p>{why}</p>}
      {run.report === null || run.report.trim() === ''
        ? null
        : reader(run.ferret ?? undefined, <WorkProse by="ferret" docKey={`loop:${run.runId}`} text={run.report} />)}
    </li>
  );
}

function LoopFacts({ loop, now }: { readonly loop: LoopRow; readonly now: number }) {
  const { word, tone } = loopState(loop.state);
  const why = haltedWhy(loop);
  const { card } = loop.definition;
  const next = loop.state === 'on' ? loop.nextAt : null;
  return (
    <>
      <header className="fy-loop__head">
        <h1>
          {loop.title} <span className="fy-item-number">{formatLoopRef(loop.id)}</span>
        </h1>
        <span className="kt-badge" data-loop-state={loop.state} data-tone={tone}>
          {word}
        </span>
      </header>
      {why === undefined ? null : <p role="note">{why}</p>}
      <WorkProse docKey={`loop:${loop.id}:goal`} text={loop.goal} />
      <dl className="fy-loop__facts">
        <div>
          <dt>Runs</dt>
          <dd>{loopTrigger(loop.definition)}</dd>
        </div>
        {next === null ? null : (
          <div>
            <dt>Next</dt>
            <dd>{Date.parse(next) <= now ? 'Now' : at(next)}</dd>
          </div>
        )}
        {card === undefined ? null : (
          <div>
            <dt>Task</dt>
            <dd>
              <WorkProse docKey={`loop:${loop.id}:task`} text={card} />
            </dd>
          </div>
        )}
      </dl>
    </>
  );
}

export interface LoopPageProps {
  /** Absent: the address named no loop. */
  readonly loopId: LoopId | undefined;
  /** The loop's title once it was read: the name of its tab. */
  readonly onTitle?: ((title: string) => void) | undefined;
  /** The page is behind another tab: it asks for nothing until it is on show again. */
  readonly hidden?: boolean;
}

export function createLoopPage(client: PluginClient) {
  const api = endpointsClient(LoopsEndpoints, client);
  const daemon = daemonOfClient(client);
  return function LoopPage({ loopId, onTitle, hidden = false }: LoopPageProps): ReactNode {
    const { navigate } = useRouter();
    const hrefOf = useScreenHref();
    const now = useNow();
    const read = useRead(
      async call => {
        if (loopId === undefined) return undefined;
        const [loop, runs] = await Promise.all([
          api.showLoop({ params: { loopId }, ...call }),
          api.loopRuns({ params: { loopId }, query: { limit: RUNS_SHOWN }, ...call }),
        ]);
        return { loop, runs: runs.rows };
      },
      [api, loopId],
      { every: hidden ? undefined : PAGE_EVERY_MS },
    );
    const lent = useAppHook(daemon, FERRETS_TEXT_READER_HOOK, FERRETS_PLUGIN);
    const reader: Reader = (ferret, words) =>
      isFerretsTextReader(lent) ? (lent.render({ ferret, children: words }) as ReactNode) : words;
    const held = read.value;
    const title = held?.loop.title;
    useEffect(() => {
      if (title !== undefined) onTitle?.(title);
    }, [title, onTitle]);
    const missing = loopId === undefined || (read.error as { readonly status?: number } | undefined)?.status === 404;
    return (
      <main className="fy-loop" data-loop={loopId ?? ''}>
        {missing ? (
          <>
            <p role="status">This machine has no such loop.</p>
            <Button
              onClick={() => navigate(daemon === undefined ? '/' : daemonHomeHref(daemon))}
              size="sm"
              type="button"
            >
              Go to this machine
            </Button>
          </>
        ) : held === undefined ? (
          read.error === undefined ? (
            <p role="status">Reading…</p>
          ) : (
            <p role="alert">
              The loop could not be read.{' '}
              <Button onClick={() => void read.reload()} size="sm" type="button" variant="quiet">
                Try again
              </Button>
            </p>
          )
        ) : (
          <>
            {reader(undefined, <LoopFacts loop={held.loop} now={now} />)}
            <section aria-label="Last runs">
              <h2>Last runs</h2>
              {held.runs.length === 0 ? <p className="fy-loop__quiet">It has not run yet.</p> : null}
              <ul className="fy-loop__runs">
                {held.runs.map(run => (
                  <Run
                    chat={
                      run.ferret === null || daemon === undefined
                        ? undefined
                        : hrefOf(daemon, 'conversation', 'chat', { ferret: run.ferret })
                    }
                    key={run.runId}
                    now={now}
                    reader={reader}
                    run={run}
                  />
                ))}
              </ul>
            </section>
          </>
        )}
      </main>
    );
  };
}

export function createLoopScreen(client: PluginClient) {
  const LoopPage = createLoopPage(client);
  return function LoopScreen({ params }: ScreenProps): ReactNode {
    return <LoopPage loopId={LoopIdSchema.safeParse(params.loop).data} />;
  };
}
