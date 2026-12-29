import { useAppHook } from '@ferretry/app';
import { RouteLink, useLayoutMode } from '@ferretry/app/ui';
import { AlertCircle, CircleDashed, Moon } from 'lucide-react';
import { createElement, useEffect, useState, useSyncExternalStore } from 'react';
import {
  isProjectsFerretPr,
  isProjectsOverviewParts,
  type ProjectsFerretPr,
  PROJECTS_FERRET_PR_HOOK,
  type ProjectInfo,
  type ProjectNeedItem,
  PROJECTS_OVERVIEW_PARTS_HOOK,
} from '../../../contract/index.ts';
import { type FerretRow, askName, ferretNames } from '../../lib/ferrets.ts';
import { ferretPath, projectPath } from '../../lib/paths.ts';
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
const OVERVIEW_FERRETS = 4;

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
    .map(ferret => {
      const ask = needing.get(ferret.id)?.ask.trim() ?? '';
      return {
        id: `ask-${ferret.id}`,
        words: ask === '' ? `${askName(ferret)} asks you` : `${askName(ferret)} asks: ${ask}`,
        to: ferretPath(daemon, ferret.id),
      };
    });
  const draw = (part: ((p: typeof props) => unknown) | undefined, key: string) =>
    part === undefined ? null : createElement(part as never, { key, ...props });
  return (
    <div className="grid min-w-0 content-start gap-[22px]" data-project-overview="">
      <NeedsStrip extra={asking} key={project.id} daemon={daemon} project={project.id} onNavigate={onNavigate} />
      {parts === undefined ? <OverviewRepositoriesStandIn /> : draw(parts.repositories, 'repositories')}
      {/* Two columns on a wide screen, three parts to two: the open PRs have the left side, and when they draw nothing (no account linked,
          nothing read) that side is empty and the ferrets take its place, instead of standing alone at the right of a hole. */}
      <div className="grid min-w-0 gap-[22px] lg:flex" data-overview-columns="">
        <div className="grid min-w-0 content-start gap-[22px] empty:hidden lg:flex-[3_1_0%]" data-overview-left="">
          {draw(parts?.openPulls, 'open-pulls')}
        </div>
        <div className="grid min-w-0 content-start gap-[22px] lg:flex-[2_1_0%]">
          <OverviewFerrets
            active={active}
            daemon={daemon}
            folder={project.path}
            projectId={project.id}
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

/** The sign of a ferret: asks (amber), runs, rests. */
function FerretSign({ asks, state }: { readonly asks: boolean; readonly state: FerretRow['state'] }) {
  if (asks) return <AlertCircle aria-hidden="true" className="shrink-0 text-warn" size={16} />;
  return state === 'working' || state === 'starting' ? (
    <CircleDashed aria-hidden="true" className="shrink-0 text-muted" size={16} />
  ) : (
    <Moon aria-hidden="true" className="shrink-0 text-faint" size={16} />
  );
}

/**
 * FERRETS: the sign at the left (asks, runs, rests), the name, under it what it does, and at the right only "asks you". Four, the one
 * that asks FIRST; "All N" at the heading's right. A press opens its chat. Nothing open says so, with Start a ferret.
 */
function OverviewFerrets({
  folder,
  daemon,
  projectId,
  phase,
  active,
  needing,
  onNavigate,
}: {
  readonly folder: string;
  readonly daemon: string;
  readonly projectId: string;
  readonly phase: FerretsPhase;
  readonly active: readonly FerretRow[];
  readonly needing: ReadonlyMap<string, { readonly count: number; readonly ask: string }>;
  readonly onNavigate: (to: string) => void;
}) {
  const doing = doingProvider(useAppHook(daemon, FERRETS_DOING_NAME));
  const shown = askingFerrets(active, needing, OVERVIEW_FERRETS);
  const given = useAppHook(daemon, PROJECTS_FERRET_PR_HOOK);
  const pr = isProjectsFerretPr(given) ? given : undefined;
  const ids = shown.map(each => each.ferret.id).join(' ');
  const lines = useLines(doing, readDoing, ids);
  const prLines = useLines(pr, readPr, ids, pr?.subscribe);
  return (
    <section aria-label="Ferrets" className="grid min-w-0 gap-[8px]" data-overview-part="ferrets">
      <div className="flex h-[24px] min-w-0 items-center justify-between gap-sm">
        <h2 className="m-0 text-title font-semibold leading-none text-fg">Ferrets</h2>
        {active.length > shown.length && (
          <RouteLink
            className="relative inline-flex items-center text-meta text-muted no-underline before:absolute before:-inset-x-2 before:-inset-y-[10px] before:content-['']"
            data-overview-all="ferrets"
            onNavigate={onNavigate}
            to={`${projectPath(daemon, projectId)}?tab=ferrets`}
          >
            All {active.length}
          </RouteLink>
        )}
      </div>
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
                className="flex min-h-[44px] min-w-0 flex-1 items-start gap-xs px-panel py-xs no-underline"
                onNavigate={onNavigate}
                to={ferretPath(daemon, ferret.id)}
              >
                <span className="mt-0.5">
                  <FerretSign asks={asks !== undefined} state={ferret.state} />
                </span>
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="min-w-0 truncate text-ui font-medium text-fg">{ferretNames(ferret).title}</span>
                  {ferretNames(ferret).ferret !== null && (
                    <span className="min-w-0 truncate text-meta text-muted" data-overview-ferret-callsign={ferret.id}>
                      {ferretNames(ferret).ferret}
                    </span>
                  )}
                  {lines.get(ferret.id) !== undefined && (
                    <span className="min-w-0 truncate text-meta text-muted">{lines.get(ferret.id)}</span>
                  )}
                  {prLines.get(ferret.id) !== undefined && (
                    <span className="min-w-0 truncate text-meta text-muted" data-overview-ferret-pr={ferret.id}>
                      {prLines.get(ferret.id)}
                    </span>
                  )}
                </span>
                {asks !== undefined && <span className="shrink-0 text-meta text-warn">asks you</span>}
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

const readDoing = (provider: DoingProvider, ferret: string) => provider.doing(ferret);
const readPr = (provider: ProjectsFerretPr, ferret: string) => provider.pr(ferret);

/** One line per ferret shown (what it does now, its PR), asked once per set of ferrets; a ferret with nothing worth a line has none. */
function useLines<Provider>(
  provider: Provider | undefined,
  read: (provider: Provider, ferret: string) => Promise<string | undefined>,
  ids: string,
  subscribe?: (listener: () => void) => () => void,
): ReadonlyMap<string, string> {
  const [lines, setLines] = useState<ReadonlyMap<string, string>>(new Map());
  // A change the provider hears makes the same ferrets be asked once more (what is drawn stays until the answer comes).
  const [round, setRound] = useState(0);
  useEffect(() => subscribe?.(() => setRound(each => each + 1)), [subscribe]);
  useEffect(() => {
    void round;
    if (provider === undefined || ids === '') return undefined;
    let stale = false;
    void Promise.all(
      ids.split(' ').map(async id => [id, await read(provider, id).catch(() => undefined)] as const),
    ).then(pairs => {
      if (!stale) setLines(new Map(pairs.flatMap(([id, line]) => (line === undefined ? [] : [[id, line] as const]))));
    });
    return () => {
      stale = true;
    };
  }, [provider, read, ids, round]);
  return lines;
}
