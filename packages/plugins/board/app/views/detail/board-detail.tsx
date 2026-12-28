/**
 * THE TASK PAGE (`/d/<id>/task/<taskId>`): one task in full — READ-ONLY.
 *
 * One flowing page, in the manner of a task page: a header (id, title, the summary line, the lane as plain text,
 * who and where), then the task read top to bottom as an agenda task reads — the status, then premise and context
 * as two tinted blocks, the ask, How to test as a numbered list (its boxes are a reading aid), the brief, the terms
 * (each also a tap tip, drawn by the prose view wherever a text uses it) — then the plain headed sections and a timeline. Nothing folds.
 * The one hand control is the owner's yes on a spec that waits for it (Work tasks: `work-sections.tsx`). The owner has NO other hand controls here: no lane menu, no Done, no Not good, no Reopen, no dependency form, no
 * comment box, no reparent or drop. The board runs itself and the owner answers where a task asks, in the agenda;
 * a ferret is spoken to in its own chat ("Open chat"). The only buttons are reading aids: Open chat, Copy link,
 * and links to the agenda items, sub-cards and sessions. Beside a chat it is a TAB of the side column (the
 * tab's own X closes it); everywhere else a page of its own with Back, whose address opens it from a link. It never lies over another page.
 * The task is read through the board store (one source of truth with the Board) and an ask opens in its ferret's chat as the same
 * item view every `!A5` opens — it is answered there, never here. This file composes; the facts are
 * `board-detail.ts` and the sections draw them.
 */

import {
  type TaskId,
  type TaskView,
  formatTaskRef,
  parseTaskRef,
  writtenProgressParts,
} from '../../../contract/index.ts';
import { PanelSlot, usePluginOffered, useQuoteSource, useViewPlace } from '@ferretry/app';
import { livePrs } from '../../../contract/pr-selection.ts';
import { Loading } from '@ferretry/app/ui';
import { ArrowLeft, Link, MessageSquare } from 'lucide-react';
import { Component, type ErrorInfo, type KeyboardEvent, type ReactNode, useEffect, useMemo, useState } from 'react';
import { type BoardMachine, useBoardTask } from '../../hooks/use-board.ts';
import { useTaskFamily } from '../../hooks/use-task-family.ts';
import { activityText, hasLinks, kindLabel, laneCategoryOf, laneNameOf, written } from '../../lib/board-detail.ts';
import { runningOn } from '../../lib/board-model.ts';
import { taskFerretNamer } from '../../lib/board-present.ts';
import type { FerretNames } from '../../lib/board-present.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import { useTaskAsks } from '../../hooks/use-task-asks.ts';
import { useSpecState } from '../../hooks/use-spec-state.ts';
import { specView, triageView } from '../../lib/work-detail.ts';
import { WorkSections } from './work-sections.tsx';
import { agendaAskPath, ferretPath, taskPagePath } from '../../lib/paths.ts';
import { taskProse, termedProse } from '../prose.tsx';
import { TaskReferences } from '../task-references.tsx';
import { Situation } from './situation.tsx';
import { BoardIcon } from '../board-icons.tsx';
import {
  AsksList,
  AskSection,
  Avatar,
  ChildrenList,
  DependsLine,
  DetailSection,
  HistorySection,
  HowToTest,
  LinksSection,
  Prose,
  prIconName,
  TermsTable,
} from './board-detail-sections.tsx';

/** No project order known yet: the repos of a many-repo card are told apart by name. */
const NO_ORDER: readonly string[] = [];

/**
 * The task's own texts as the task wrote them, each `null` when empty. They are the SOURCE the Work renderer draws and the
 * brief is compared by: the glossary reaches the renderer as Durian host inlines (`termedProse`), never as a change to these.
 */
const taskTexts = (task: TaskView) => {
  const read = (text: string): string | null => (written(text) ? text : null);
  return {
    progress: writtenProgressParts(task.progress),
    premise: read(task.premise),
    context: read(task.context),
    howToTest: read(task.howToTest),
    brief: read(task.brief),
  };
};

export interface BoardDetailProps {
  readonly store: DaemonBoardStore;
  readonly machine: BoardMachine;
  readonly taskId: string;
  readonly names: FerretNames;
  readonly now: number;
  readonly projectName: (projectId: string) => string;
  /** Drawn as a tab beside a chat: no Back of its own (the tab has its X) and the height of the column. */
  readonly tab?: boolean;
  /** Told the task's title once it is read, and when it changes. */
  readonly onTitle?: (title: string) => void;
  readonly onClose: () => void;
  readonly onNavigate: (to: string) => void;
}

/**
 * ONE TASK THAT CANNOT BE DRAWN STAYS IN ITS PLACE. Without this, a throw anywhere in a task reached the
 * pane's boundary and replaced the whole Board with "reload to recover" — which a reload could not fix, since
 * the same task throws again — and the error itself was only in a console a phone does not show
 * (2026-10-30). Here the page keeps its bar (Back still works), a tab its X, and the
 * error's own message is on screen, so the reader can say what failed. A different task starts clean.
 */
class TaskErrorBoundary extends Component<
  {
    readonly label: string;
    readonly onReport?: (message: string, error: unknown, componentStack: string | null | undefined) => void;
    readonly children: ReactNode;
  },
  { readonly error: string | null }
> {
  override state: { readonly error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { readonly error: string } {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { error: message.trim() === '' ? 'Unknown error' : message };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const report = this.props.onReport ?? ((message, caught, stack) => console.warn(message, caught, stack));
    report(`ferretry: task ${this.props.label} failed to render`, error, info?.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="fy-board-detail__empty" role="alert">
        <p className="m-0">{this.props.label} could not be drawn.</p>
        <p className="fy-board-detail__error m-0">{this.state.error}</p>
      </div>
    );
  }
}

export function BoardDetail(props: BoardDetailProps) {
  const { tab = false, onClose, taskId, machine } = props;
  const ref = parseTaskRef(taskId);
  const label = ref.ok ? formatTaskRef(ref.value) : taskId;
  // The SHELL's id for this machine: the message box is registered under it, the board's own "this" names no machine there.
  const daemon = useViewPlace()?.daemon;
  const quoted = useQuoteSource(ref.ok && daemon !== undefined ? { daemon, token: label } : undefined);
  return (
    <article
      aria-label={`Task ${label}`}
      className="fy-board-detail"
      data-mode={tab ? 'tab' : 'page'}
      ref={quoted}
      {...(tab
        ? {}
        : {
            onKeyDown: (event: KeyboardEvent) => {
              if (event.key === 'Escape') onClose();
            },
          })}
    >
      {tab ? null : (
        <div className="fy-board-detail__bar">
          <button aria-label="Back" className="fy-board-detail__close" onClick={onClose} type="button">
            <ArrowLeft aria-hidden="true" size={14} />
            Back
          </button>
        </div>
      )}
      {ref.ok ? (
        <TaskErrorBoundary key={`${String(machine.connection.daemonId)}/${label}`} label={label}>
          <LoadedTask {...props} id={ref.value.id} />
        </TaskErrorBoundary>
      ) : (
        <p className="fy-board-detail__empty" role="status">
          {machine.name} has no task {label}.
        </p>
      )}
    </article>
  );
}

function LoadedTask(props: BoardDetailProps & { readonly id: TaskId }) {
  const { store, machine, id, onNavigate, onTitle } = props;
  const state = useBoardTask(store, machine.connection, id);
  const title = state.task?.title;
  useEffect(() => {
    if (title !== undefined) onTitle?.(title);
  }, [title, onTitle]);
  const label = formatTaskRef({ id });
  if (state.missing) {
    return (
      <p className="fy-board-detail__empty" role="status">
        {machine.name} has no task {label}.
      </p>
    );
  }
  // The words of a task are proved against the ferret that works it (its owner, or the one it was handed to): that is what lets a /skill,
  // %terminal or %browser in them prove and open beside THAT ferret's chat.
  if (state.task !== null)
    return (
      <TaskReferences
        connection={machine.connection}
        ferret={state.task.assignee ?? state.task.owner ?? undefined}
        onNavigate={onNavigate}
        store={store}
      >
        <DetailBody {...props} task={state.task} />
      </TaskReferences>
    );
  if (state.status === 'error') {
    return (
      <p className="fy-board-detail__empty" role="alert">
        The task could not be read: {state.error ?? 'the machine did not answer'}.
      </p>
    );
  }
  return <Loading kind="page" label={`Reading ${label}…`} />;
}

function DetailBody({
  store,
  task,
  machine,
  names: liveNames,
  now,
  projectName,
  onNavigate,
}: BoardDetailProps & { readonly task: TaskView }) {
  const names = useMemo(() => taskFerretNamer(task, liveNames), [task, liveNames]);
  const [notice, setNotice] = useState<string | null>(null);

  const category = laneCategoryOf(task.lane);
  const repoOrder =
    store.projectsState(machine.connection.daemonId).projects?.find(project => project.id === task.projectId)
      ?.repoOrder ?? NO_ORDER;
  const recipient = task.assignee ?? task.owner;
  const { children, version } = useTaskFamily(store, machine, task.id);
  const open = (id: string): void => onNavigate(taskPagePath(id));
  const marked = useMemo(() => taskTexts(task), [task]);
  // The task's glossary reaches every text of it as Durian host inlines; nothing is marked on the page afterwards.
  const draw = useMemo(() => termedProse(task.terms), [task.terms]);
  const asks = useTaskAsks(store, machine.connection, task);
  const firstPr = livePrs(task)[0] ?? null;
  const specState = useSpecState(store, machine.connection, task);
  // The SHELL's id for this machine (the view's place), not the board's own local "this" sentinel: a panel is fetched through it.
  const shellDaemon = useViewPlace()?.daemon;
  // A question opens in the Agenda only where the Agenda is offered: without it a row is plain words, never a dead link.
  const agendaOffered = usePluginOffered(shellDaemon, 'agenda');
  const work = useMemo(
    () => ({ triage: triageView(task.work), spec: specView(task, specState, now) }),
    [task, specState, now],
  );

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
    <div className="fy-board-detail__content">
      <header className="fy-board-detail__head" data-section="header">
        <div className="fy-board-detail__headline">
          <h2 className="fy-board-detail__title">
            <span className="fy-board-detail__id">{formatTaskRef({ id: task.id })}</span> {task.title}
          </h2>
          <div className="fy-board-detail__tools">
            <button
              className="kt-btn"
              data-variant="ghost"
              onClick={() => onNavigate(ferretPath(machine.connection.daemonId, recipient))}
              type="button"
            >
              <MessageSquare aria-hidden="true" size={12} /> Open chat
            </button>
            <button className="kt-btn" data-variant="ghost" onClick={copyLink} type="button">
              <Link aria-hidden="true" size={12} /> Copy link
            </button>
          </div>
        </div>
        {written(task.summary) ? (
          <div className="fy-board-detail__summary" data-section="summary">
            {taskProse(task.summary)}
          </div>
        ) : null}
        <div className="fy-board-detail__meta">
          <span className="fy-board-detail__pill" data-pill="lane" data-static="">
            {laneNameOf(task.lane)}
          </span>
          {firstPr === null ? null : (
            <a className="fy-board-detail__metalink" data-meta="pr" href={firstPr.url} rel="noreferrer" target="_blank">
              <BoardIcon name={prIconName(firstPr)} size={13} /> {firstPr.repo}#{firstPr.number}
            </a>
          )}
          <span className="fy-board-detail__who" data-meta="assignee">
            <Avatar name={names(recipient)} /> {names(recipient)}
          </span>
          <span className="fy-board-detail__activity" data-activity={task.activity}>
            <BoardIcon
              name={
                category === 'verify'
                  ? 'to-test'
                  : task.activity === 'active'
                    ? 'active'
                    : task.activity === 'stale'
                      ? 'stale'
                      : task.activity === 'orphaned'
                        ? 'orphaned'
                        : 'waiting'
              }
              size={13}
            />{' '}
            {activityText(task, category)}
          </span>
          <span className="fy-board-detail__faint">
            {kindLabel(task.kind)} · {projectName(task.projectId)}
          </span>
        </div>
        {task.dropped === null ? null : (
          <div className="fy-board-detail__quiet" data-state="dropped">
            Dropped: {taskProse(task.dropped.reason)}
          </div>
        )}
        {notice === null ? null : (
          <p className="fy-board-detail__notice" role="status">
            {notice}
          </p>
        )}
      </header>

      <div className="fy-board-detail__reading">
        <Situation context={marked.context} premise={marked.premise} renderProse={draw} progress={marked.progress} />

        <DetailSection id="ask" title="Ask">
          <AskSection
            names={names}
            now={now}
            onOpenSession={sessionId => onNavigate(ferretPath(machine.connection.daemonId, sessionId))}
            renderProse={draw}
            task={task}
          />
        </DetailSection>

        {marked.howToTest === null ? null : (
          <DetailSection id="how-to-test" title="How to test">
            <HowToTest key={marked.howToTest} renderProse={draw} text={marked.howToTest} />
          </DetailSection>
        )}

        {marked.brief === null ? null : (
          <DetailSection id="brief" title="Brief">
            <Prose docKey={`task:${task.id}:brief`} terms={task.terms} text={marked.brief} />
          </DetailSection>
        )}
        {task.terms.length === 0 ? null : (
          <DetailSection count={task.terms.length} id="terms" title="Terms">
            <TermsTable terms={task.terms} />
          </DetailSection>
        )}
        <WorkSections
          onApprove={version => store.approveSpec(machine.connection, task.id, version)}
          spec={work.spec}
          task={task}
          triage={work.triage}
        />
        {shellDaemon === undefined ? null : (
          // Other plugins' sections of a Work task (Loops: its review rounds and its watch) fill this slot and are handed the
          // task id only; the board's own `card-progress` panel is already the Situation above, so it is not drawn twice.
          <PanelSlot
            daemon={shellDaemon}
            include={panel => !(panel.plugin === 'board' && panel.id === 'card-progress')}
            slot="card.detail"
            subject={task.id}
          />
        )}
      </div>

      {children.length === 0 ? null : (
        <DetailSection count={children.length} id="children" title="Sub-tasks">
          <ChildrenList lines={children} now={now} onOpen={open} />
        </DetailSection>
      )}

      {hasLinks(task) ? (
        <DetailSection id="links" title="Links">
          <LinksSection
            repoOrder={repoOrder}
            runningOn={runningOn(task.shippedIn, [
              { daemonId: machine.connection.daemonId, machine: machine.name, version },
            ])}
            task={task}
          />
        </DetailSection>
      ) : null}

      <DetailSection id="depends" title="Depends on">
        <DependsLine onOpen={open} task={task} />
      </DetailSection>

      {asks.open.length + asks.resolved.length === 0 ? null : (
        <DetailSection count={asks.open.length + asks.resolved.length} id="asks" title="Questions">
          <AsksList
            asks={asks}
            names={names}
            {...(agendaOffered
              ? { onOpen: (ferret: string, id: string) => onNavigate(agendaAskPath(ferret, id)) }
              : {})}
          />
        </DetailSection>
      )}

      <DetailSection id="history" title="History">
        <HistorySection names={names} now={now} task={task} />
      </DetailSection>
    </div>
  );
}
