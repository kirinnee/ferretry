/**
 * ONE TASK, DRAWN: a short top that is always there (title, stage, who, then the ask, the premise and the context as small cards, each only
 * when there is one, and a question that waits for the reader), and under it one tab for each thing the task has (`lib/task-tabs.ts` says which
 * and which is open first). Spec, plans, discovery and result are documents, drawn whole (`work-document.tsx`).
 *
 * READ-ONLY but for the owner's yes on a spec: the board runs itself, and a question is answered in the agenda.
 */
import { plainWords } from '@ferretry/std';
import { PanelSlot, usePluginOffered, useViewPlace } from '@ferretry/app';
import { ItemNumber, PageTabs, pagePanelId, pageTabId, SegmentCard, TextLink } from '@ferretry/app/ui';
import { ChevronRight, Link, MessageSquare } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import {
  discoveriesOf,
  formatTaskRef,
  kindWord,
  type TaskView,
  writtenProgressParts,
} from '../../../contract/index.ts';
import { taskNumberFacts } from '../../lib/number-facts.ts';
import { livePrs } from '../../../contract/pr-selection.ts';
import { designIn, useDesign } from '../../hooks/use-design.ts';
import { useTabAsked } from '../../hooks/use-doc-place.ts';
import { useStartState } from '../../hooks/use-start-state.ts';
import { useTaskAsks } from '../../hooks/use-task-asks.ts';
import { useTaskFamily } from '../../hooks/use-task-family.ts';
import { activityText, droppedBy, hasLinks, laneCategoryOf, laneNameOf, written } from '../../lib/board-detail.ts';
import { taskAsker } from '../../lib/board-human.ts';
import { runningOn } from '../../lib/board-model.ts';
import { WORK_KIND_HINT } from '../../lib/board-work-lanes.ts';
import { taskFerretNamer } from '../../lib/board-present.ts';
import { agendaAskPath, ferretPath, taskPagePath } from '../../lib/paths.ts';
import { laneWords } from '../../lib/discovery-links.ts';
import { taskFields } from '../../lib/task-fields.ts';
import { firstTab, TASK_TABS, type TaskTabKey } from '../../lib/task-tabs.ts';
import { triageView } from '../../lib/work-detail.ts';
import { BoardIcon } from '../board-icons.tsx';
import { DesignDocument } from '../design-document.tsx';
import { OlderDesign } from './older-design.tsx';
import { taskProse, termedProse } from '../prose.tsx';
import { SpecDocument } from '../spec-document.tsx';
import { documentText, WrittenDocument } from '../task-document.tsx';
import type { BoardDetailProps } from './board-detail.tsx';
import {
  AskOrigin,
  AskSection,
  AsksList,
  Avatar,
  ChildrenList,
  DependencyChips,
  DetailSection,
  HistorySection,
  HowToTest,
  LinksSection,
  Prose,
  prIconName,
  TermsTable,
} from './board-detail-sections.tsx';
import { FromDiscovery, NextTasks, WhatItChanges } from './from-discovery.tsx';
import { Situation } from './situation.tsx';
import { TaskBringBack } from './task-bring-back.tsx';
import { CameWith, type ShowItself, WentInto } from './task-joined.tsx';
import { TaskStart } from './task-start.tsx';
import { UnreadResult } from './unread-result.tsx';
import { Facts, SpecVersions, TriageSection } from './work-sections.tsx';

/** No project order known yet: the repos of a many-repo card are told apart by name. */
const NO_ORDER: readonly string[] = [];

/** The icon of how alive the task is; one in a verify lane waits to be tried, whatever it derived. */
const activityIcon = (task: TaskView, verify: boolean) =>
  verify ? 'to-test' : task.activity === 'idle' ? 'waiting' : task.activity;

/** Title, stage, who, and what can be done with the page itself. */
function TaskHead({
  store,
  machine,
  task,
  names,
  now,
  onItself,
  onNavigate,
}: {
  readonly store: BoardDetailProps['store'];
  readonly machine: BoardDetailProps['machine']['connection'];
  readonly task: TaskView;
  readonly names: BoardDetailProps['names'];
  readonly now: number;
  readonly onItself: ShowItself;
  readonly onNavigate: BoardDetailProps['onNavigate'];
}): ReactNode {
  const { daemonId } = machine;
  const { state: holding, again } = useStartState(store, machine, task);
  const category = laneCategoryOf(task.lane);
  // What is built waits for its merge or for the owner to try it, not for a ferret.
  const nobody =
    category === 'shipped' ||
    category === 'verify' ||
    holding === null ||
    holding.state === 'held' ||
    holding.state === 'over'
      ? null
      : holding;
  const [notice, setNotice] = useState<string | null>(null);
  const worker = holding?.state === 'held' ? holding.ferret : (task.assignee ?? task.owner);
  const pr = livePrs(task)[0] ?? null;
  const copyLink = (): void => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      setNotice('This browser cannot copy the link.');
      return;
    }
    // The task's own page: beside a chat the address bar names the chat.
    void clipboard.writeText(new URL(taskPagePath(task.id), window.location.href).href).then(
      () => setNotice('Link copied.'),
      () => setNotice('The link could not be copied.'),
    );
  };
  return (
    <header className="fy-board-detail__head" data-section="header">
      <div className="fy-board-detail__headline">
        <h2 className="fy-board-detail__title">
          {plainWords(task.title)}{' '}
          <ItemNumber
            className="fy-board-detail__id"
            facts={taskNumberFacts(task)}
            kind="task"
            text={formatTaskRef({ id: task.id })}
          />{' '}
          <span className="fy-board-detail__kind" data-kind={task.work.kind} title={WORK_KIND_HINT[task.work.kind]}>
            {kindWord(task.work.kind)}
          </span>
        </h2>
        <div className="fy-board-detail__tools">
          <button
            aria-label="Open chat"
            className="kt-btn"
            data-variant="ghost"
            onClick={() => onNavigate(ferretPath(daemonId, worker))}
            title="Open chat"
            type="button"
          >
            <MessageSquare aria-hidden="true" size={14} /> <span className="fy-board-detail__tool-word">Open chat</span>
          </button>
          <button
            aria-label="Copy link"
            className="kt-btn"
            data-variant="ghost"
            onClick={copyLink}
            title="Copy link"
            type="button"
          >
            <Link aria-hidden="true" size={14} /> <span className="fy-board-detail__tool-word">Copy link</span>
          </button>
        </div>
      </div>
      {written(task.summary) ? (
        <div className="fy-board-detail__summary" data-section="summary">
          {taskProse(task.summary, 'ferret')}
        </div>
      ) : null}
      <div className="fy-board-detail__meta">
        <span className="fy-board-detail__pill" data-pill="lane" data-static="">
          {laneWords(task, laneNameOf(task.lane))}
        </span>
        {nobody !== null ? (
          <span data-meta="nobody">Nobody is on it</span>
        ) : holding?.state === 'held' ? (
          <button
            className="fy-board-detail__has"
            data-meta="held"
            onClick={() => onNavigate(ferretPath(daemonId, holding.ferret))}
            type="button"
          >
            <Avatar name={holding.name} /> <span>{holding.name} has it</span>{' '}
            <ChevronRight aria-hidden="true" size={14} />
          </button>
        ) : (
          <span className="fy-board-detail__who" data-meta="assignee">
            <Avatar name={names(worker)} /> {names(worker)}
          </span>
        )}
        {nobody !== null ? null : (
          <span className="fy-board-detail__activity" data-activity={task.activity}>
            <BoardIcon name={activityIcon(task, category === 'verify')} size={13} /> {activityText(task, category)}
          </span>
        )}
        {pr === null ? null : (
          <TextLink className="fy-board-detail__metalink" data-meta="pr" href={pr.url}>
            <BoardIcon name={prIconName(pr)} size={13} /> {pr.repo}#{pr.number}
          </TextLink>
        )}
      </div>
      {nobody === null ? null : (
        <TaskStart
          key={task.id}
          machine={machine}
          onAnswered={again}
          onNavigate={onNavigate}
          state={nobody}
          store={store}
          task={task}
        />
      )}
      {task.dropped === null ? null : (
        <>
          {task.joinedInto === undefined ? (
            <div className="fy-board-detail__quiet" data-state="dropped">
              Dropped: {taskProse(task.dropped.reason, droppedBy(task.history))}
            </div>
          ) : (
            <WentInto now={now} onItself={onItself} task={task} />
          )}
          <TaskBringBack key={task.id} machine={machine} store={store} task={task} />
        </>
      )}
      {notice === null ? null : (
        <p className="fy-board-detail__notice" role="status">
          {notice}
        </p>
      )}
    </header>
  );
}

export function TaskPage({
  store,
  task,
  machine,
  names: liveNames,
  now,
  projectName,
  onNavigate,
  tab: beside = false,
  openOn,
  onOpenedOn,
  onItself,
}: BoardDetailProps & { readonly task: TaskView; readonly onItself: ShowItself }): ReactNode {
  const names = useMemo(() => taskFerretNamer(task, liveNames), [task, liveNames]);
  const { daemonId } = machine.connection;
  const repoOrder =
    store.projectsState(daemonId).projects?.find(project => project.id === task.projectId)?.repoOrder ?? NO_ORDER;
  const { children, version } = useTaskFamily(store, machine, task.id);
  // The task's glossary reaches every text of it as Durian host inlines; nothing is marked on the page afterwards.
  const draw = useMemo(() => termedProse(task.terms), [task.terms]);
  const asks = useTaskAsks(store, machine.connection, task);
  // The SHELL's id for this machine (the view's place), not the board's own local "this" sentinel: a panel is fetched through it.
  const shellDaemon = useViewPlace()?.daemon;
  // A question opens in the Agenda only where the Agenda is offered: without it a row is plain words, never a dead link.
  const agendaOffered = usePluginOffered(shellDaemon, 'agenda');
  const openTask = (id: string): void => onNavigate(taskPagePath(id));
  const openAsk = agendaOffered
    ? { onOpen: (ferret: string, id: string) => onNavigate(agendaAskPath(ferret, id)) }
    : {};

  const design = useDesign(store, machine.connection, task);
  const read = designIn(design);
  const { asked, leave } = useTabAsked(!beside);
  // Beside a chat a press can ask for one tab of it (`openOn`): each press is taken once and then let go, so the reader's own pick after it stands.
  const [picked, setPicked] = useState<string | undefined>(openOn?.tab);
  const [taken, setTaken] = useState(openOn);
  if (taken !== openOn) {
    setTaken(openOn);
    if (openOn !== undefined) setPicked(openOn.tab);
  }
  useEffect(() => {
    if (openOn !== undefined) onOpenedOn?.();
  }, [openOn, onOpenedOn]);
  // One that cannot be read has its tab too: it says so there, and never looks like a task without a design.
  const designed =
    design.kind === 'here' || design.kind === 'failed' || ((asked ?? picked) === 'design' && design.kind === 'reading');

  const triage = useMemo(() => triageView(task.work), [task.work]);
  const texts = useMemo(
    () => ({
      plans: documentText('plans', task, children),
      discovery: documentText('discovery', task, children),
      result: documentText('result', task, children),
    }),
    [task, children],
  );
  const from = discoveriesOf(task.work);
  const mine = taskAsker(task) === 'person';
  const next = task.work.next ?? NO_ORDER;
  const nextTasks = (
    <NextTasks ids={next} machine={machine.connection} now={now} onNavigate={onNavigate} store={store} />
  );
  const progress = writtenProgressParts(task.progress);
  const depends = task.dependsOn.length + task.blocks.length > 0;
  const there: Readonly<Record<TaskTabKey, boolean>> = {
    // Always there: Loops draws the rounds of the work in it, and only Loops knows whether there are any.
    task: true,
    design: designed,
    spec: task.work.spec !== undefined,
    plans: texts.plans !== null,
    // A design begins with what its Discovery found.
    discovery: (texts.discovery !== null || next.length > 0) && !designed,
    'from-discovery': from.length > 0,
    result: texts.result !== null,
    triage: triage !== null,
    related: task.parent !== null || children.length > 0 || depends || hasLinks(task) || asks.resolved.length > 0,
    history: true,
    fields: true,
  };
  const tabs = TASK_TABS.filter(tab => there[tab.key]).map(tab => ({ key: tab.key, title: tab.title }));
  const keys = tabs.map(tab => tab.key);
  // Task is there also when the board knows of nothing in it; the page then opens on a tab that has words.
  const taskSays =
    progress.length > 0 ||
    (written(task.howToTest) && texts.result === null) ||
    written(task.brief) ||
    task.joinedFrom !== undefined ||
    task.terms.length > 0;
  const first = (): TaskTabKey =>
    firstTab(
      task.work.stage,
      keys.filter(key => key !== 'task' || taskSays),
      task.work.kind === 'find-out',
    );
  // The first tab is chosen once: a task that moves on while it is read never changes the page under the reader.
  const [begun] = useState(first);
  const chosen = picked ?? begun;
  const wanted = asked ?? (chosen === 'discovery' && designed ? 'design' : chosen);
  const current = keys.find(key => key === wanted) ?? first();
  const pick = (key: TaskTabKey): void => {
    setPicked(key);
    if (key !== asked) leave();
  };
  const base = useId();

  const bodies: Readonly<Record<TaskTabKey, () => ReactNode>> = {
    task: () => (
      <>
        {progress.length === 0 ? null : (
          <DetailSection id="status" title="Status">
            <Situation progress={progress} renderProse={draw} />
          </DetailSection>
        )}
        {written(task.howToTest) && texts.result === null ? (
          <DetailSection id="how-to-test" title="How to test">
            <HowToTest key={task.howToTest} renderProse={draw} text={task.howToTest} />
          </DetailSection>
        ) : null}
        {written(task.brief) ? (
          <DetailSection id="brief" title="Brief">
            <Prose by="ferret" docKey={`task:${task.id}:brief`} terms={task.terms} text={task.brief} />
          </DetailSection>
        ) : null}
        <CameWith machine={machine.connection} now={now} onItself={onItself} store={store} task={task} />
        {shellDaemon === undefined ? null : (
          // Other plugins' sections of a Work task (Loops: its review rounds and its watch) fill this slot and are handed the
          // task id only; the board's own `card-progress` panel is already the status above, so it is not drawn twice.
          <PanelSlot
            daemon={shellDaemon}
            include={panel => !(panel.plugin === 'board' && panel.id === 'card-progress')}
            slot="card.detail"
            subject={task.id}
          />
        )}
        {task.terms.length === 0 ? null : (
          <DetailSection count={task.terms.length} id="terms" title="Terms">
            <TermsTable terms={task.terms} />
          </DetailSection>
        )}
      </>
    ),
    design: () => (
      <div data-section="design">
        {nextTasks}
        <DesignDocument
          inAddress={!beside}
          key={task.id}
          machine={machine.connection}
          none={null}
          store={store}
          task={task}
          titled
        />
      </div>
    ),
    spec: () => (
      <div data-section="spec">
        {read === null ? null : <OlderDesign design={read} />}
        <SpecDocument
          after={view => <SpecVersions view={view} />}
          key={task.id}
          machine={machine.connection}
          store={store}
          task={task}
        />
      </div>
    ),
    plans: () => <WrittenDocument kind="plans" task={task} text={texts.plans ?? ''} />,
    'from-discovery': () => (
      <>
        <WhatItChanges task={task} />
        {from.map(id => (
          <FromDiscovery id={id} key={id} machine={machine.connection} onNavigate={onNavigate} store={store} />
        ))}
      </>
    ),
    discovery: () => (
      <>
        {texts.discovery === null ? null : <WrittenDocument kind="discovery" task={task} text={texts.discovery} />}
        {nextTasks}
      </>
    ),
    result: () => <WrittenDocument kind="result" task={task} text={texts.result ?? ''} />,
    triage: () => (triage === null ? null : <TriageSection view={triage} />),
    related: () => (
      <>
        {task.parent === null ? null : (
          <DetailSection id="parent" title="Part of">
            <button
              className="fy-board-detail__link"
              onClick={() => openTask(task.parent?.id ?? task.id)}
              type="button"
            >
              {formatTaskRef(task.parent)}
            </button>
          </DetailSection>
        )}
        {children.length === 0 ? null : (
          <DetailSection count={children.length} id="children" title="Sub-tasks">
            <ChildrenList lines={children} now={now} onOpen={openTask} />
          </DetailSection>
        )}
        {depends ? (
          <DetailSection id="depends" title="Depends on">
            <DependencyChips onOpen={openTask} task={task} />
          </DetailSection>
        ) : null}
        {hasLinks(task) ? (
          <DetailSection id="links" title="Links">
            <LinksSection
              repoOrder={repoOrder}
              runningOn={runningOn(task.shippedIn, [{ daemonId, machine: machine.name, version }])}
              task={task}
            />
          </DetailSection>
        ) : null}
        {asks.resolved.length === 0 ? null : (
          <DetailSection count={asks.resolved.length} id="answered" title="Questions you answered">
            <AsksList asks={{ ...asks, open: [] }} names={names} {...openAsk} />
          </DetailSection>
        )}
      </>
    ),
    history: () => (
      <section aria-label="History" data-section="history">
        <HistorySection names={names} now={now} task={task} />
      </section>
    ),
    fields: () => (
      <section aria-label="All fields" data-section="fields">
        <Facts label="All fields" rows={taskFields(task, names, projectName)} />
      </section>
    ),
  };

  return (
    <div className="fy-board-detail__content">
      <TaskHead
        machine={machine.connection}
        names={names}
        now={now}
        onItself={onItself}
        onNavigate={onNavigate}
        store={store}
        task={task}
      />
      <div className="fy-board-detail__top">
        <UnreadResult key={task.id} machine={machine.connection} now={now} store={store} task={task} />
        {asks.open.length === 0 ? null : (
          <div data-section="asks">
            <SegmentCard label="Waits for your answer" segment="need">
              <AsksList asks={{ ...asks, resolved: [] }} names={names} {...openAsk} />
            </SegmentCard>
          </div>
        )}
        <div data-section="ask">
          <SegmentCard
            label={mine ? 'From your ask' : 'Ask'}
            note={
              <AskOrigin
                mine={mine}
                names={names}
                now={now}
                onOpenSession={sessionId => onNavigate(ferretPath(daemonId, sessionId))}
                task={task}
              />
            }
            short
            segment="wanted"
          >
            <AskSection names={names} renderProse={draw} task={task} />
          </SegmentCard>
        </div>
        {written(task.premise) ? (
          <div data-section="premise">
            <SegmentCard label="Premise" short segment="based">
              {draw(task.premise, 'ferret')}
            </SegmentCard>
          </div>
        ) : null}
        {written(task.context) ? (
          <div data-section="context">
            <SegmentCard label="Context" short segment="around">
              {draw(task.context, 'ferret')}
            </SegmentCard>
          </div>
        ) : null}
      </div>
      <PageTabs
        base={base}
        current={current}
        label="Parts of this task"
        marker="data-task-tab"
        onPick={key => pick(key as TaskTabKey)}
        tabs={tabs}
      />
      <div
        aria-labelledby={pageTabId(base, current)}
        className="fy-board-detail__reading"
        data-task-page={current}
        id={pagePanelId(base)}
        role="tabpanel"
      >
        {bodies[current]()}
      </div>
    </div>
  );
}
