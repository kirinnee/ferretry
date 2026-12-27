import { useAppHook } from '@ferretry/app';
import { RouteLink, useLayoutMode } from '@ferretry/app/ui';
import { createElement, useEffect, useState, useSyncExternalStore } from 'react';
import {
  isProjectsOverviewParts,
  type ProjectInfo,
  type ProjectNeedItem,
  PROJECTS_OVERVIEW_PARTS_HOOK,
} from '../../../contract/index.ts';
import type { FerretRow } from '../../lib/ferrets.ts';
import { ferretPath } from '../../lib/paths.ts';
import { startFerretHref } from '../../lib/start-href.ts';
import type { FerretsPhase } from './ferrets-tab.tsx';
import { NeedsStrip } from './needs-strip.tsx';
import {
  askingFerrets,
  type DoingProvider,
  doingProvider,
  FERRETS_DOING_NAME,
  FERRETS_NEEDS_YOU_NAME,
  needsYouProvider,
  type NeedsYouProvider,
} from './overview-ferrets-model.ts';
import { OverviewRepositoriesStandIn } from './overview-repositories-stand-in.tsx';

/** How many ferrets the Overview names; the rest are one press away in the Ferrets tab. */
export const OVERVIEW_FERRETS = 4;

const BLOCK = 'min-w-0 overflow-hidden rounded-panel border border-border-strong bg-surface-2';

/**
 * THE OVERVIEW (first tab, built for several repositories). It answers three questions from top to bottom: does something need me,
 * how do the repositories stand, what moves. Nothing on it is a bar over the full width with one word in it.
 *
 * WHO DRAWS WHAT: Projects draws the page, "Needs you" and the ferrets. The repositories, the open PRs and the latest come from PRs &
 * CI through ONE hook (`projects.overview-parts`), because the panel beside a chat draws the same parts. With no provider the page
 * has no such parts. Wide: PRs on the left (3 parts), ferrets and latest on the right (2 parts). Phone: one column, in the order
 * needs you, repositories, open PRs, ferrets, latest. The sections stand on the page with 16 px at the sides.
 */
export function OverviewTab({
  daemon,
  project,
  phase,
  active,
  onNavigate,
}: {
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly phase: FerretsPhase;
  readonly active: readonly FerretRow[];
  readonly onNavigate: (to: string) => void;
}) {
  const provided = useAppHook(daemon, PROJECTS_OVERVIEW_PARTS_HOOK);
  const parts = isProjectsOverviewParts(provided) ? provided : undefined;
  const props = {
    project: project.id,
    daemon,
    layout: (useLayoutMode() === 'drawer' ? 'narrow' : 'wide') as 'wide' | 'narrow',
    onNavigate,
  };
  const needing = useNeedsYou(needsYouProvider(useAppHook(daemon, FERRETS_NEEDS_YOU_NAME)));
  // A ferret that asks is named ONCE in "Needs you" ("Tansy asks you"); the ferrets part below shows it first without repeating the words.
  const asking: readonly ProjectNeedItem[] = active
    .filter(ferret => needing.has(ferret.id))
    .map(ferret => ({ id: `ask-${ferret.id}`, words: `${ferret.name} asks you`, to: ferretPath(daemon, ferret.id) }));
  const draw = (part: ((p: typeof props) => unknown) | undefined, key: string) =>
    part === undefined ? null : createElement(part as never, { key, ...props });
  return (
    <div className="grid min-w-0 content-start gap-panel px-[16px] md:px-0" data-project-overview="">
      <NeedsStrip extra={asking} key={project.id} daemon={daemon} project={project.id} onNavigate={onNavigate} />
      {parts === undefined ? <OverviewRepositoriesStandIn /> : draw(parts.repositories, 'repositories')}
      <div className="grid min-w-0 gap-panel lg:grid-cols-5">
        <div className="grid min-w-0 content-start gap-panel lg:col-span-3">{draw(parts?.openPulls, 'open-pulls')}</div>
        <div className="grid min-w-0 content-start gap-panel lg:col-span-2">
          <OverviewFerrets
            active={active}
            daemon={daemon}
            folder={project.path}
            needing={needing}
            onNavigate={onNavigate}
            phase={phase}
          />
          {draw(parts?.latest, 'latest')}
        </div>
      </div>
    </div>
  );
}

/** FERRETS: name and what it does (or "asks you"); four, those that ask first. A press opens its chat. Nothing open says so, with Start a ferret. */
function OverviewFerrets({
  folder,
  daemon,
  phase,
  active,
  needing,
  onNavigate,
}: {
  readonly folder: string;
  readonly daemon: string;
  readonly phase: FerretsPhase;
  readonly active: readonly FerretRow[];
  readonly needing: ReadonlyMap<string, { readonly count: number; readonly ask: string }>;
  readonly onNavigate: (to: string) => void;
}) {
  const doing = doingProvider(useAppHook(daemon, FERRETS_DOING_NAME));
  const shown = askingFerrets(active, needing, OVERVIEW_FERRETS);
  const lines = useDoingLines(doing, shown.map(each => each.ferret.id).join(' '));
  return (
    <section aria-label="Ferrets" className="grid min-w-0 gap-xs" data-overview-part="ferrets">
      <h2 className="m-0 text-title font-semibold text-fg">Ferrets</h2>
      {phase === 'unread' ? (
        <p className="m-0 text-meta text-muted">Reading the ferrets…</p>
      ) : phase === 'failed' ? (
        <p className="m-0 text-meta text-warn" role="status">
          Could not read the ferrets.
        </p>
      ) : shown.length === 0 ? (
        <>
          <p className="m-0 text-meta text-muted">No ferret works here.</p>
          <RouteLink
            className="kt-btn kt-btn--sm min-h-[44px] w-fit no-underline"
            onNavigate={onNavigate}
            to={startFerretHref(daemon, folder, undefined)}
          >
            Start a ferret
          </RouteLink>
        </>
      ) : (
        <ul className={`m-0 list-none divide-y divide-border-soft p-0 ${BLOCK}`}>
          {shown.map(({ ferret, asks }) => (
            <li className="flex min-w-0" key={ferret.id}>
              <RouteLink
                className="flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-sm px-panel py-xs no-underline"
                onNavigate={onNavigate}
                to={ferretPath(daemon, ferret.id)}
              >
                <span className="grid min-w-0 gap-0.5">
                  <span className="min-w-0 truncate text-ui font-medium text-fg">{ferret.name}</span>
                  {(asks !== undefined || lines.get(ferret.id) !== undefined) && (
                    <span className="min-w-0 truncate text-meta text-muted">
                      {asks === undefined ? lines.get(ferret.id) : asks === '' ? 'asks you' : `asks you: ${asks}`}
                    </span>
                  )}
                </span>
                <span className="mono shrink-0 text-2xs text-muted">
                  {asks === undefined ? ferret.state : 'asks you'}
                </span>
              </RouteLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const NOBODY: ReadonlyMap<string, { readonly count: number; readonly ask: string }> = new Map();

/** Which ferrets wait on the owner, live from the Ferrets plugin; nobody when there is no provider (nothing is guessed). */
function useNeedsYou(provider: NeedsYouProvider | undefined) {
  useEffect(() => provider?.watch(), [provider]);
  return useSyncExternalStore(
    listener => provider?.subscribe(listener) ?? (() => {}),
    () => provider?.needing() ?? NOBODY,
    () => NOBODY,
  );
}

/** One line of "what it does now" per ferret shown, asked once per set of ferrets; a ferret with nothing worth a line has none. */
function useDoingLines(provider: DoingProvider | undefined, ids: string): ReadonlyMap<string, string> {
  const [lines, setLines] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (provider === undefined || ids === '') return undefined;
    let stale = false;
    void Promise.all(
      ids.split(' ').map(async id => [id, await provider.doing(id).catch(() => undefined)] as const),
    ).then(pairs => {
      if (!stale) setLines(new Map(pairs.flatMap(([id, line]) => (line === undefined ? [] : [[id, line] as const]))));
    });
    return () => {
      stale = true;
    };
  }, [provider, ids]);
  return lines;
}
