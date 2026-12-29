/**
 * THE "FROM ASK TO MERGE" SECTION of a task's page (`card.detail`): how long the task took from the day it was made to its merge,
 * where that time went, one timeline of the work, and the three longest waits. One shared `Fold`, closed until it is opened (its
 * body is not mounted, so a closed one reads nothing); the reads happen once, when it opens (nothing is polled). It has no closed
 * line: the figure is only known by reading. Something that jumps into it calls `revealFold('task-detail', 'ask-to-merged')`.
 * Every figure is a recorded one (see `model.ts`).
 */
import { useOptionalRouter, usePluginOffered, useRead, useViewPlace } from '@ferretry/app';
import { Fold, FoldPage, RouteLink, TimelineChart, type TimelineWindow, windowOnBar } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { durationText } from './format.ts';
import { type View, buildView } from './model.ts';
import { readFacts } from './read.ts';
import { inMachine } from '../../views/round-detail.tsx';
import './ask-to-merged.css';

type Client = Pick<PluginClient, 'call'>;

const MIN_SPAN_MS = 1_000;

function WhereItWent({ view }: { readonly view: View }): ReactNode {
  if (view.rows.length === 0) return null;
  const top = view.rows[0]?.ms ?? 1;
  return (
    <section aria-label="Where it went">
      <h4>Where it went</h4>
      <ul className="fy-a2m__rows">
        {view.rows.map(row => (
          <li key={row.key}>
            <span
              aria-hidden="true"
              className="fy-a2m__sw"
              data-striped={row.striped ? '' : undefined}
              style={{ ['--c' as string]: row.tone }}
            />
            <span>{row.word}</span>
            <span aria-hidden="true" className="fy-a2m__track">
              <span
                className="fy-a2m__fill"
                data-striped={row.striped ? '' : undefined}
                style={{ width: `${String((row.ms / top) * 100)}%`, ['--c' as string]: row.tone }}
              />
            </span>
            <span className="fy-a2m__n">{durationText(row.ms)}</span>
            <span className="fy-a2m__p">{row.share === 0 ? 'under 1%' : `${String(row.share)}%`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Body({ view }: { readonly view: View }): ReactNode {
  const router = useOptionalRouter();
  const [window, setWindow] = useState<TimelineWindow>({ from: 0, to: view.length });
  const [reveal, setReveal] = useState<{ readonly key: string; readonly n: number } | undefined>(undefined);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const bars = useMemo(
    () => new Map(view.lanes.flatMap(lane => lane.bars.map(bar => [bar.key, bar] as const))),
    [view.lanes],
  );
  const show = useCallback(
    (key: string): void => {
      const bar = bars.get(key);
      if (bar === undefined) return;
      setWindow(windowOnBar(bar, view.length, MIN_SPAN_MS));
      setReveal(previous => ({ key, n: (previous?.n ?? 0) + 1 }));
    },
    [bars, view.length],
  );
  const ferret = picked === undefined ? undefined : view.ferretOf.get(picked);
  return (
    <>
      <p className="fy-a2m__headline">{view.headline}</p>
      <WhereItWent view={view} />
      {view.lanes.length === 0 ? null : (
        <section aria-label="Timeline">
          <h4>Timeline</h4>
          <TimelineChart
            formatAxis={view.formatAxis}
            formatSpan={durationText}
            lanes={view.lanes}
            length={view.length}
            minSpan={MIN_SPAN_MS}
            onPick={bar => setPicked(bar.key)}
            onWindow={setWindow}
            reveal={reveal}
            title="Timeline of one task, from the day it was made"
            window={window}
          />
          {ferret === undefined ? null : (
            <p className="fy-a2m__cap">
              <RouteLink
                onNavigate={to => router?.navigate(to)}
                to={inMachine(`/ferrets/${encodeURIComponent(ferret)}/chat`)}
              >
                Open this ferret
              </RouteLink>
            </p>
          )}
        </section>
      )}
      {view.missing === '' ? null : <p className="fy-a2m__cap">{view.missing}</p>}
      {view.waits.length === 0 ? null : (
        <section aria-label="Longest waits">
          <h4>Longest waits</h4>
          <ol className="fy-a2m__waits">
            {view.waits.map(wait => (
              <li key={wait.key}>
                <button onClick={() => show(wait.key)} type="button">
                  <span
                    aria-hidden="true"
                    className="fy-a2m__sw"
                    data-striped=""
                    style={{ ['--c' as string]: wait.tone }}
                  />
                  <span>
                    {wait.title}
                    <small>{wait.detail}</small>
                  </span>
                  <span className="fy-a2m__n">{durationText(wait.ms)}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

/** Reads and draws; mounted only once the section is open, so a closed one asks the daemon nothing. */
function Opened({ client, task }: { readonly client: Client; readonly task: string }): ReactNode {
  const [now] = useState(() => Date.now());
  const read = useRead(async () => await readFacts(client, task, now), [client, task, now]);
  const view = useMemo(() => (read.value?.state === 'ok' ? buildView(read.value.value) : undefined), [read.value]);
  if (read.error !== undefined || read.value?.state === 'failed')
    return <p role="alert">This task’s time could not be read.</p>;
  if (read.value === undefined) return <p className="fy-a2m__cap">Reading…</p>;
  return view === undefined ? <p className="fy-a2m__cap">Not available to you.</p> : <Body view={view} />;
}

/** The fold page this section is remembered under on this device (a task's page has no fold page of its own). */
const ASK_TO_MERGED_PAGE = 'task-detail';

export const createAskToMergedPanel = (client: Client) =>
  function AskToMergedPanel({ subject }: { readonly subject?: string | undefined }): ReactNode {
    const daemon = useViewPlace()?.daemon;
    // The `dora` plugin answers the same question and more: where the machine runs it, its section stands here alone.
    const answered = usePluginOffered(daemon, 'dora') && daemon !== undefined;
    if (subject === undefined || answered) return null;
    return (
      <FoldPage page={ASK_TO_MERGED_PAGE}>
        <Fold className="fy-a2m" id="ask-to-merged" level={3} title="From ask to merge">
          <Opened client={client} task={subject} />
        </Fold>
      </FoldPage>
    );
  };
