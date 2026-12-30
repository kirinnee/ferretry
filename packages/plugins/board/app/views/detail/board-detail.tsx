/**
 * THE TASK PAGE (`/d/<id>/task/<taskId>`): one task in full. This is its FRAME: beside a chat it is a TAB of the side column (the tab's own X
 * closes it); everywhere else a page of its own with Back, whose address opens it from a link. It never lies over another page. What is in it is
 * `task-page.tsx`.
 *
 * The task is read through the board store (one source of truth with the Board).
 */

import { getForegroundPinScope, quoteToFirst, useAppHook, useQuoteSource, useViewPlace } from '@ferretry/app';
import { Loading } from '@ferretry/app/ui';
import { CONVERSATION_KEEP_WORDS_HOOK, CONVERSATION_PROVIDED_APP_HOOKS } from '@ferretry/plugin-conversation/contract';
import { ArrowLeft } from 'lucide-react';
import { Component, type ErrorInfo, type KeyboardEvent, type ReactNode, useEffect, useState } from 'react';
import { formatTaskRef, parseTaskRef, type TaskId } from '../../../contract/index.ts';
import { type BoardMachine, useBoardTask } from '../../hooks/use-board.ts';
import { type FerretNames, fallbackFerretName } from '../../lib/board-present.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import { TaskReferences } from '../task-references.tsx';
import { LeadsHere, type ShowItself } from './task-joined.tsx';
import { TaskPage } from './task-page.tsx';

export interface BoardDetailProps {
  readonly store: DaemonBoardStore;
  readonly machine: BoardMachine;
  readonly taskId: string;
  readonly names: FerretNames;
  readonly now: number;
  readonly projectName: (projectId: string) => string;
  /** Drawn as a tab beside a chat: no Back of its own (the tab has its X) and the height of the column. */
  readonly tab?: boolean;
  /** Beside a chat: the tab the last press asked for (`spec`), a new value for each press; absent: the task's own choice. */
  readonly openOn?: { readonly tab: string } | undefined;
  /** Told that `openOn` was taken: it is let go then, so a page drawn anew does not go there again. */
  readonly onOpenedOn?: () => void;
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
  // A joined task that is read by itself, on the page that was opened for `on`.
  const [aside, setAside] = useState<{ readonly on: string; readonly id: TaskId } | null>(null);
  const itself = aside?.on === taskId ? aside.id : undefined;
  // Where words marked here go when no message box is in front: the chat this page was opened from, else the ferret that works the task,
  // each only while the machine lists it by name (a ferret that is gone or archived has no box, and the quote is copied).
  const [lead, setLead] = useState<string | undefined>(undefined);
  const provided = useAppHook(daemon, CONVERSATION_KEEP_WORDS_HOOK);
  const keeper = CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_KEEP_WORDS_HOOK](provided) ? provided : undefined;
  const listed = (id: string | undefined) =>
    id === undefined
      ? undefined
      : { id, name: props.names(id) === fallbackFerretName(id) ? undefined : props.names(id) };
  const opened = getForegroundPinScope();
  const to = quoteToFirst([listed(opened?.daemonId === daemon ? opened?.ferretId : undefined), listed(lead)], keeper);
  const quoted = useQuoteSource(ref.ok && daemon !== undefined ? { daemon, token: label, to } : undefined);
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
              if (event.key !== 'Escape') return;
              // The meaning of a word that stands open closes first, as on the item's page: the key is its.
              if (event.currentTarget.querySelector('[aria-haspopup][aria-expanded="true"]') !== null) return;
              onClose();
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
          <LoadedTask
            key={itself ?? ref.value.id}
            {...props}
            id={itself ?? ref.value.id}
            itself={itself !== undefined}
            onLead={setLead}
            onItself={id => setAside(id === null ? null : { on: taskId, id })}
          />
        </TaskErrorBoundary>
      ) : (
        <p className="fy-board-detail__empty" role="status">
          {machine.name} has no task {label}.
        </p>
      )}
    </article>
  );
}

function LoadedTask(
  props: BoardDetailProps & {
    readonly id: TaskId;
    readonly itself: boolean;
    readonly onItself: ShowItself;
    /** Told which ferret works the task shown (its assignee, else its owner): the page's quote goes there. */
    readonly onLead: (ferret: string | undefined) => void;
  },
): ReactNode {
  const { store, machine, id, itself, onItself, onLead, onNavigate, onTitle } = props;
  const state = useBoardTask(store, machine.connection, id);
  // Its number leads to the task it was joined into, unless the reader asked for this one.
  const end = itself ? undefined : state.task?.joinedInto?.id;
  const title = end === undefined ? state.task?.title : undefined;
  useEffect(() => {
    if (title !== undefined) onTitle?.(title);
  }, [title, onTitle]);
  const lead = state.task?.assignee ?? state.task?.owner ?? undefined;
  useEffect(() => {
    onLead(lead);
  }, [lead, onLead]);
  const label = formatTaskRef({ id });
  if (state.missing) {
    return (
      <p className="fy-board-detail__empty" role="status">
        {machine.name} has no task {label}.
      </p>
    );
  }
  if (end !== undefined)
    return (
      <>
        <LeadsHere end={end} old={id} onItself={onItself} />
        <LoadedTask key={end} {...props} id={end} />
      </>
    );
  // The words of a task are proved against the ferret that works it (its owner, or the one it was handed to): that is what lets a /skill,
  // %terminal or %browser in them prove and open beside THAT ferret's chat.
  if (state.task !== null)
    return (
      <TaskReferences
        connection={machine.connection}
        ferret={state.task.assignee ?? state.task.owner ?? undefined}
        onNavigate={onNavigate}
        shown={{ task: state.task.id }}
        store={store}
      >
        <TaskPage key={id} {...props} onItself={onItself} task={state.task} />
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
