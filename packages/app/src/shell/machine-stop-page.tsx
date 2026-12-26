import { useEffect, useRef, useState } from 'react';
import { browserClipboardWriter, type ClipboardWriter, CopyButton } from '../ui/copy-button.tsx';
import { EmptyFerret } from '../ui/empty-ferret.tsx';
import { HOME_HREF, pairAgainHref } from '../router/routes.ts';
import { useRouter } from '../router/router.tsx';
import { useRuntimeVersion, useShell } from './context.tsx';
import { PAIR_SCREEN } from './first-run.ts';
import { DeadWays, silentLine } from './dead-computer.tsx';
import { Link } from './link.tsx';
import {
  describeStop,
  mayBeBehind,
  STOP_SETTINGS_HREF,
  type StopFacts,
  waitsForNewerApp,
  waysOfDoor,
} from './machine-stop.ts';
import { type AppSite, browserAppSite, type NewerApp, type NewerAppWatch, watchForNewerApp } from './newer-app.ts';
import { UpdateNow, type UpdateDoorCalls, useUpdateDoor } from './update-now.tsx';
import './machine-stop-page.css';

/**
 * THE ONE FULL-PAGE SCREEN for a machine this browser cannot use at all (`machine-stop.ts` says which states and in what
 * words). It replaces the whole frame, never a line over a drawer and nav that could do nothing: a headline in plain words,
 * one sentence of why, one main button, and quieter ways out. The headline takes focus when the page appears (a screen reader
 * reads it once, from the focus: the page adds no live region of its own), and a reference line is for a person helping.
 */
/** The stops that are nobody's trouble (a first visit, a reload or an update away): a calm ferret, not a worried one. */
const RESTS: ReadonlySet<StopFacts['kind']> = new Set(['not-paired', 'needs-reload', 'needs-update', 'ferretry-4']);

/** A fresh document: pressed, or after this machine was updated from here. */
const reload = (): void => window.location.reload();

export function MachineStopPage({
  daemon,
  facts,
  site = browserAppSite,
  write = browserClipboardWriter(),
}: {
  readonly daemon: string | undefined;
  readonly facts: StopFacts;
  readonly site?: AppSite;
  /** The clipboard the command's copy button writes to (injected in tests, like every other copy button). */
  readonly write?: ClipboardWriter;
}) {
  const { runtime, views, routes } = useShell();
  useRuntimeVersion(runtime);
  const { navigate } = useRouter();
  const headline = useRef<HTMLHeadingElement>(null);
  const waits = waitsForNewerApp(facts);
  const [newerApp, setNewerApp] = useState<NewerApp>('unknown');
  const watch = useRef<NewerAppWatch>(undefined);
  useEffect(() => {
    if (!waits) return;
    const watching = watchForNewerApp(site, setNewerApp);
    watch.current = watching;
    return () => watching.stop();
  }, [waits, site]);
  // The machine's own door is asked once per page: the one route that answers across builds.
  const [calls] = useState((): UpdateDoorCalls | undefined => {
    const connection = daemon === undefined || !mayBeBehind(facts) ? undefined : runtime.connection(daemon);
    return connection?.kind === 'connected' ? connection.client.forPackage('updates') : undefined;
  });
  const hold = useUpdateDoor(calls);
  const updated = hold.view.phase === 'done';
  useEffect(() => {
    if (updated) reload();
  }, [updated]);
  const stop = waysOfDoor(
    describeStop(waits && newerApp !== 'unknown' ? { ...facts, newerApp } : facts),
    facts.machine,
    hold.view.door,
  );
  // Focus follows the headline, not every render: a machine that moves from one stop to another is a new page, and so is
  // "needs a reload" that turns into "not here yet" once the site has answered.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stop.headline` IS the trigger.
  useEffect(() => {
    headline.current?.focus({ preventScroll: true });
  }, [stop.headline]);
  const pair = views.screens.get(PAIR_SCREEN);
  const main = (): void => {
    switch (stop.primary.action) {
      case 'pair-again':
        if (daemon !== undefined) navigate(pairAgainHref(daemon, stop.kind === 'replaced' ? 'replaced' : 'refused'));
        return;
      case 'look':
        watch.current?.lookNow();
        return;
      case 'reload':
        reload();
        return;
      case 'retry':
        if (daemon !== undefined) runtime.tryAgain(daemon);
        return;
      case 'pair-new':
        navigate(pair === undefined ? HOME_HREF : routes.href(pair, {}));
        return;
    }
  };
  return (
    <section className="fy-stop" data-machine-stop={stop.kind} aria-labelledby="fy-stop-headline">
      <div className="fy-stop__card">
        <EmptyFerret pose={RESTS.has(stop.kind) ? 'sit' : 'worried'} start />
        <h1 id="fy-stop-headline" ref={headline} tabIndex={-1} className="fy-stop__headline">
          {stop.headline}
        </h1>
        <p className="fy-stop__why">{stop.why}</p>
        {stop.next === undefined ? null : <p className="fy-stop__why">{stop.next}</p>}
        {hold.view.door?.can === 'press' ? <UpdateNow hold={hold} /> : null}
        {stop.command === undefined ? null : (
          // ONE copy button copies ALL of the line, exactly (the text is the same string the code shows). The line wraps inside the card
          // (`.fy-stop__command`), so the page never scrolls sideways.
          <div className="fy-stop__commandrow" data-stop-command-row="">
            <code className="fy-stop__command" data-stop-command="">
              {stop.command}
            </code>
            <CopyButton label="Copy command" text={stop.command} touch write={write} />
          </div>
        )}
        {stop.check === undefined ? null : (
          <p className="fy-stop__why" data-stop-check="">
            {stop.check}
          </p>
        )}
        {stop.ways === undefined
          ? null
          : stop.ways.map(way => (
              // Each way has its OWN line and its OWN copy button, which copies exactly that line.
              <div className="fy-stop__way" data-stop-way={way.id} key={way.id}>
                <h2 className="fy-stop__wayhead">{way.heading}</h2>
                <p className="fy-stop__why">{way.note}</p>
                {way.command === undefined ? null : (
                  <div className="fy-stop__commandrow" data-stop-command-row="">
                    <code className="fy-stop__command" data-stop-command="">
                      {way.command}
                    </code>
                    <CopyButton
                      label={way.id === 'nix' ? 'Copy Nix line' : 'Copy install line'}
                      text={way.command}
                      touch
                      write={write}
                    />
                  </div>
                )}
                {way.after === undefined ? null : <p className="fy-stop__why">{way.after}</p>}
              </div>
            ))}
        <button
          type="button"
          className="kt-btn fy-stop__main"
          data-variant={hold.view.door?.can === 'press' ? undefined : 'primary'}
          data-device-refused-pair={stop.primary.action === 'pair-again' ? '' : undefined}
          onClick={main}
        >
          {stop.primary.label}
        </button>
        {facts.since === undefined || facts.machine === undefined ? null : (
          <p className="fy-stop__since" data-stop-since="">
            {silentLine(facts.machine, facts.since, Date.now())}
          </p>
        )}
        {/* THE THREE WAYS ON, on every stop of a machine this device holds: try again, another computer (a living one is offered), remove. */}
        {daemon === undefined || facts.machine === undefined ? null : (
          <DeadWays
            daemon={daemon}
            machine={facts.machine}
            again={reload}
            showTry={stop.primary.action === 'pair-again'}
          />
        )}
        <p className="fy-stop__ways" data-whole-daemon-connection="">
          <Link to={STOP_SETTINGS_HREF}>Connection settings</Link>
        </p>
        <p className="fy-stop__reference">{stop.reference}</p>
      </div>
    </section>
  );
}
