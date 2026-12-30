/**
 * (The file is named `screen.tsx` so the package's knip entry pattern for lazily loaded views covers it.)
 * The Project panel beside a ferret's chat (slot `ferret.side`, the ferret as its `subject`): the project's open pull requests, and every
 * pull request, CI run and issue opened beside this chat, EACH IN A TAB OF ITS OWN, as a file is. The panel's own tab ("Project") is the
 * list. A thing is opened in the list, on another thing's page, or by a link pressed anywhere beside the chat (the host's `show-pull`
 * request). The chat stays; "Quote" on a pull request goes into THIS ferret's message box. Loaded only when the panel is first drawn.
 */
import {
  useFerretWorkspace,
  usePanelIntent,
  useRouter,
  useViewPlace,
  useWorkspaceInstanceList,
  useWorkspaceInstances,
} from '@ferretry/app';
import { useBackDismiss } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type KeyboardEvent, useCallback, useRef, useState, useSyncExternalStore } from 'react';
import type { PullsClient } from '../../lib/client.ts';
import { type Thing, thingId, thingLabel, thingOfPath, thingPath } from '../../lib/thing.ts';
import { CiRunSide } from '../ci-run/ci-run-side.tsx';
import { useFerretPull } from '../ferret-pr/use-ferret-pull.ts';
import { IssuePageView } from '../issues/issue-page.tsx';
import { PullPageView } from '../pr-page/pr-page.tsx';
import { escapeClosesPr } from './escape.ts';
import { askedThing, closeThing, openThing } from './open-things.ts';
import { usePanelShown } from './panel-shown.ts';
import { ProjectSideList } from './side-list.tsx';
import { useFerretProject } from './use-ferret-project.ts';
import { useOpenThings } from './use-open-things.ts';

/** Said when the project of the ferret could not be read and the ferret's own PR answer has no sentence of its own. */
export const PROJECT_NOT_READ = 'Could not read this ferret’s project. It is tried again.';

const PANEL_ID = 'project-side';
/** The shell's name for this panel, and so the first part of every tab it owns. */
const PANEL = `pulls.${PANEL_ID}`;
const never = (): (() => void) => () => undefined;

/**
 * Which thing is on show (its id; `''`: the list), and how to choose one. Beside a chat the shell's tab row decides; a panel drawn with no
 * workspace around it decides for itself.
 */
function useChosen(): { readonly chosen: string; readonly choose: (id: string) => void } {
  const store = useWorkspaceInstances();
  const actions = useFerretWorkspace();
  const active = useSyncExternalStore(store?.subscribe ?? never, store?.active ?? (() => ''));
  const [own, setOwn] = useState('');
  // Another panel's tab on show leaves this one as it was: it is hidden, not changed.
  const last = useRef('');
  if (active === PANEL) last.current = '';
  else if (active.startsWith(`${PANEL}:`)) last.current = active.slice(PANEL.length + 1);
  const choose = useCallback(
    (id: string): void => {
      if (store === null) setOwn(id);
      else if (id !== '') store.select(`${PANEL}:${id}`);
      else if (actions === null) store.select(PANEL);
      else actions.showPanel(PANEL_ID);
    },
    [store, actions],
  );
  return { chosen: store === null ? own : last.current, choose };
}

export const createPanel = (client: PullsClient): AppComponent<PanelProps> =>
  function ProjectSidePanel({ subject, intent }: PanelProps) {
    const daemon = useViewPlace()?.daemon;
    const { navigate } = useRouter();
    const answer = useFerretPull(client, subject);
    // The ferret's PR names its project only when its folder is one repository on a branch; the folder above the repositories has the project too.
    const { project: placed, failed: placedFailed } = useFerretProject(client, subject);
    const { things, asked, from } = useOpenThings(daemon, subject);
    const { chosen, choose } = useChosen();
    const open = things.find(thing => thingId(thing) === chosen);
    const openId = open === undefined ? '' : chosen;

    /** What a run's tab is called once its page was read. */
    const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
    const named = useCallback(
      (id: string, name: string) => setNames(now => (now.get(id) === name ? now : new Map(now).set(id, name))),
      [],
    );
    useWorkspaceInstanceList(
      PANEL,
      things.map(thing => ({ id: thingId(thing), label: names.get(thingId(thing)) ?? thingLabel(thing) })),
      {
        select: () => undefined,
        close: id => {
          if (daemon !== undefined && subject !== undefined) closeThing(daemon, subject, id);
        },
      },
    );

    const show = useCallback(
      (thing: Thing, on?: string): void => {
        if (daemon !== undefined && subject !== undefined) choose(openThing(daemon, subject, thing, on));
      },
      [daemon, subject, choose],
    );
    // A link pressed beside this chat: the shell has chosen the tab already, the panel is told which thing it is.
    usePanelIntent(intent, 'show-pull', () => {
      const thing = intent?.target === undefined ? undefined : askedThing(intent.target);
      if (thing !== undefined) show(thing);
    });
    /** A press inside the panel: a thing opens as a tab, anything else (the project's page) is gone to. */
    const go = (to: string): void => {
      const thing = thingOfPath(to);
      if (thing === undefined) navigate(to);
      else show(thing, openId);
    };

    // Back leads from a thing pressed in the panel to where it was pressed (one step, taken away again when the panel goes); one pressed in
    // the chat or restored after a reload adds none. Escape is heard only where the focus stands in the panel, and is marked used so
    // nothing else takes it too. Only while this panel is the one on show: behind another phone tab its step would move what nobody sees.
    const way = from.get(openId);
    const back = useCallback(() => choose(way ?? ''), [choose, way]);
    const [frame, setFrame] = useState<HTMLElement | null>(null);
    const shown = usePanelShown(frame);
    useBackDismiss(open !== undefined && way !== undefined && shown, back);
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
      if (open === undefined || !escapeClosesPr(event)) return;
      event.preventDefault();
      back();
    };

    if (daemon === undefined || subject === undefined)
      return (
        <p className="m-panel text-meta text-muted" role="status">
          Open a paired daemon to see this ferret’s project.
        </p>
      );
    if (open !== undefined) {
      const side = { onBack: back, whole: thingPath(daemon, open) };
      const count = asked.get(openId) ?? 0;
      return (
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape bubbles up from the panel's own controls; this wrapper adds no control
        <div className="h-full min-h-0 min-w-0" key={`${subject}:${openId}`} onKeyDown={onKeyDown} ref={setFrame}>
          {open.kind === 'pull' ? (
            <PullPageView
              address={open}
              asked={count}
              at={open.at}
              client={client}
              daemon={daemon}
              onNavigate={go}
              // The ferret is read at the moment of the press: this closure is rebuilt with every ferret.
              side={{ ...side, chat: { daemonId: daemon, ferretId: subject } }}
              tab={open.tab ?? 'conversation'}
            />
          ) : open.kind === 'run' ? (
            <CiRunSide
              asked={count}
              client={client}
              daemon={daemon}
              onNamed={name => named(openId, name)}
              side={side}
              thing={open}
            />
          ) : (
            <IssuePageView
              address={open}
              asked={count}
              at={open.at}
              client={client}
              daemon={daemon}
              onNavigate={go}
              side={side}
            />
          )}
        </div>
      );
    }
    const project =
      answer !== undefined && answer.outcome !== 'unavailable'
        ? answer.project
        : placed?.outcome === 'project'
          ? placed.project
          : undefined;
    if (project === undefined)
      return (
        <p className="m-panel text-meta text-muted" data-project-side="none" role="status">
          {placed?.outcome === 'unavailable'
            ? placed.message
            : placedFailed
              ? answer?.outcome === 'unavailable'
                ? answer.message
                : PROJECT_NOT_READ
              : 'Reading this ferret’s project…'}
        </p>
      );
    return (
      <div className="min-w-0 p-xs" data-project-side="list" ref={setFrame}>
        <ProjectSideList client={client} daemon={daemon} onNavigate={go} project={project} shown={shown} />
      </div>
    );
  };
