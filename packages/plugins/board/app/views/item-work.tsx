/**
 * THE DOCUMENTS AND THE CARDS OF AN ITEM, the panel Board puts in the Agenda's `agenda.item-work` slot (a `from-work` tab of an item): the Agenda
 * names a task and what of it to show, and everything drawn is read from the board, so a tab can never say something the board does not.
 *
 *  - `spec`: the task's spec as its own page draws it (`spec-document.tsx`), with the Approve of the task page or, when the item's buttons ARE the
 *    approval (`approve: 'host'`), without it.
 *  - `design`: the pages its Discovery put out, with what it found (`design-document.tsx`), and the same two ways to say yes.
 *  - `plans`, `discovery`, `result`: the same documents the task's page shows.
 *  - `from-discovery`: what the task changes, and the answer of the Discovery it came from, as its page shows them.
 *  - `documents`: nothing is drawn; the item is told which documents the task has, and shows each as a tab by itself.
 *  - `cards`: the task and its children in their lanes, the same mini board a chat block draws (`embed.tsx`), live through `board.changed`.
 *  - A task that is unknown, that this caller cannot read, a board that cannot be read, or a document the task has not got is ONE sentence, never
 *    an empty tab; the item is told so (`onSpec(null)`) and can show the copy it holds.
 */

import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { discoveriesOf, formatTaskRef, type TaskView } from '../../contract/index.ts';
import { useBoardTask } from '../hooks/use-board.ts';
import { useDesign } from '../hooks/use-design.ts';
import type { FerretNames } from '../lib/board-present.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { TASK_DOCUMENTS, type TaskDocumentKind } from '../lib/task-documents.ts';
import { DesignDocument } from './design-document.tsx';
import { FromDiscovery, WhatItChanges } from './detail/from-discovery.tsx';
import { TaskEmbed } from './embed.tsx';
import type { BoardRuntime } from './runtime.ts';
import { SpecDocument, type SpecSeen } from './spec-document.tsx';
import { documentText, TaskDocument as TaskDocumentView } from './task-document.tsx';

/** What the Agenda hands the panel, written out as it names it (`AgendaItemWorkSlotProps`). Board imports nothing of Agenda's, and `scripts/gen/tests/plugins-that-pair.test.ts` pairs the two. */
export interface ItemWorkProps {
  readonly item: string;
  readonly task: string;
  readonly kind: TaskDocument | 'result' | 'cards' | 'documents';
  /** With `documents`: told which the task has, in the order they are read; `null`: the task cannot be read here. */
  readonly onDocuments?: (documents: readonly TaskDocumentNamed[] | null) => void;
  readonly stamp: string;
  readonly approve?: 'here' | 'host';
  readonly onSpec?: (seen: SpecSeen | null) => void;
  /** Given the empty place at the foot of a spec or a design where the item stands its own answers, and `null` when it goes. */
  readonly onActions?: (place: HTMLElement | null) => void;
}

/** What a task may have to read, in the order it is written. */
type TaskDocument = 'from-discovery' | 'discovery' | 'design' | 'spec' | 'plans';

/** One the task has, by the name its tab gets. */
export interface TaskDocumentNamed {
  readonly kind: TaskDocument;
  readonly name: string;
  /** The task it is read from, where that is another one: the Discovery this task came from. */
  readonly task?: string;
}

const KINDS: readonly unknown[] = ['design', ...TASK_DOCUMENTS, 'cards', 'from-discovery', 'documents'];

/** A narrowing for the panel: the props are untyped at the shell, so the panel checks what it reads. */
export const isItemWorkProps = (props: unknown): props is ItemWorkProps => {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return (
    typeof candidate.item === 'string' &&
    typeof candidate.task === 'string' &&
    candidate.task !== '' &&
    KINDS.includes(candidate.kind) &&
    typeof candidate.stamp === 'string' &&
    (candidate.approve === undefined || candidate.approve === 'here' || candidate.approve === 'host') &&
    (candidate.onSpec === undefined || typeof candidate.onSpec === 'function') &&
    (candidate.onActions === undefined || typeof candidate.onActions === 'function') &&
    (candidate.onDocuments === undefined || typeof candidate.onDocuments === 'function')
  );
};

const sentence = (task: string, words: string): ReactNode => (
  <p className="fy-board-empty fy-item-work__note" data-item-work-note={task} role="note">
    {words}
  </p>
);

/** Why there is nothing to draw for a task, in one sentence; `null` while it is still being read. */
const noTaskSentence = (
  task: string,
  state: { readonly missing: boolean; readonly status: string; readonly error: string | null },
): string | null => {
  const ref = formatTaskRef({ id: task });
  if (state.missing) return `${ref} is not on this machine’s board, or you may not see it.`;
  if (state.status === 'error')
    return `The board could not be read, so ${ref} is not shown${state.error === null ? '' : `: ${state.error}`}.`;
  return null;
};

function CardsTab({
  runtime,
  task,
  names,
}: {
  readonly runtime: BoardRuntime;
  readonly task: string;
  readonly names: FerretNames;
}) {
  return (
    <div className="fy-item-work" data-item-work="cards" data-task={task}>
      <TaskEmbed names={names} spec={{ kind: 'card', id: task }} store={runtime.store} />
      <TaskEmbed names={names} spec={{ kind: 'children', parent: task }} store={runtime.store} />
    </div>
  );
}

/** Whether a task has a design, which only its own read knows. One that cannot be read counts: its tab says so, and it never looks like none. */
function HasDesign({
  runtime,
  task,
  stamp,
  onKnown,
}: {
  readonly runtime: BoardRuntime;
  readonly task: TaskView;
  readonly stamp: string;
  readonly onKnown: (task: string, has: boolean) => void;
}) {
  const { kind } = useDesign(runtime.store, THIS_MACHINE, task, stamp);
  useEffect(() => {
    if (kind !== 'reading') onKnown(task.id, kind !== 'none');
  }, [kind, task.id, onKnown]);
  return null;
}

/** The documents of a task that are there now, and nothing on the page: its own, and what the Discovery it came from found and designed. */
function Documents({
  runtime,
  task,
  stamp,
  onDocuments,
}: {
  readonly runtime: BoardRuntime;
  readonly task: TaskView;
  readonly stamp: string;
  readonly onDocuments: ItemWorkProps['onDocuments'];
}) {
  const [origin] = discoveriesOf(task.work);
  const source = useBoardTask(runtime.store, origin === undefined ? undefined : THIS_MACHINE, origin ?? '');
  const [designs, setDesigns] = useState<ReadonlyMap<string, boolean>>(new Map());
  const onKnown = useCallback(
    (of: string, has: boolean) => setDesigns(held => (held.get(of) === has ? held : new Map(held).set(of, has))),
    [],
  );
  const own = designs.get(task.id);
  // A Discovery that is gone, or not to be seen, has no design to show: its own tab says why.
  const theirs = origin === undefined || noTaskSentence(origin, source) !== null ? false : designs.get(origin);
  const has: readonly TaskDocumentNamed[] | null =
    own === undefined || theirs === undefined
      ? null
      : [
          ...(origin === undefined ? [] : [{ kind: 'from-discovery' as const, name: 'From discovery' }]),
          ...(documentText('discovery', task, []) === null ? [] : [{ kind: 'discovery' as const, name: 'Discovery' }]),
          ...(own
            ? [{ kind: 'design' as const, name: 'Design' }]
            : theirs && origin !== undefined
              ? [{ kind: 'design' as const, name: 'Design', task: origin }]
              : []),
          ...(task.work.spec === undefined ? [] : [{ kind: 'spec' as const, name: 'Spec' }]),
          ...(documentText('plans', task, []) === null ? [] : [{ kind: 'plans' as const, name: 'Plans' }]),
        ];
  const key = has?.map(each => `${each.kind}:${each.task ?? ''}`).join(' ');
  const tell = useRef(onDocuments);
  tell.current = onDocuments;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is what moves when `has` does
  useEffect(() => {
    if (has !== null) tell.current?.(has);
  }, [key]);
  return (
    <>
      <HasDesign key={task.id} onKnown={onKnown} runtime={runtime} stamp={stamp} task={task} />
      {source.task === null ? null : (
        <HasDesign key={source.task.id} onKnown={onKnown} runtime={runtime} stamp={stamp} task={source.task} />
      )}
    </>
  );
}

/** What stands in place of a document the task has not got. */
const missing = (task: string, kind: 'design' | TaskDocumentKind): string => {
  const ref = formatTaskRef({ id: task });
  return kind === 'plans' ? `${ref} is done in one piece: it has no plans.` : `${ref} has no ${kind} yet.`;
};

/** `agenda.item-work` — a document or the cards of the task an item shows. `useNames` is the hook that names ferrets, handed in by the surfaces. */
export const itemWork = (runtime: BoardRuntime, useNames: () => FerretNames): AppComponent<PanelProps> =>
  function ItemWork(props: PanelProps): ReactNode {
    const slot = isItemWorkProps(props) ? props : null;
    const names = useNames();
    const id = slot?.task ?? '';
    // The board is watched by `board.changed` AND by the normal beat while this tab is mounted (a missed event never leaves it wrong), and a
    // new `stamp` (the item moved) reads the task again, as the slot's contract says.
    const state = useBoardTask(runtime.store, id === '' ? undefined : THIS_MACHINE, id);
    const stamp = slot?.stamp ?? '';
    const first = useRef(true);
    // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` is what moves when the item did
    useEffect(() => {
      if (first.current) {
        first.current = false;
        return;
      }
      if (id !== '') void runtime.store.reconcile(THIS_MACHINE.daemonId, [id]);
    }, [stamp, id]);
    const words = state.task === null ? noTaskSentence(id, state) : null;
    // An item that shows a spec learns that there is none to show (it then shows the copy it holds); a read that still runs says nothing.
    // (A design says so itself, `onDesign`: only its own read knows whether there is one.)
    const none =
      state.task === null
        ? (slot?.kind === 'spec' || slot?.kind === 'design') && words !== null
        : slot?.kind === 'spec' && state.task.work?.spec === undefined;
    const tell = useRef(slot?.onSpec);
    tell.current = slot?.onSpec;
    useEffect(() => {
      if (none) tell.current?.(null);
    }, [none]);
    const tellDocuments = useRef(slot?.onDocuments);
    tellDocuments.current = slot?.onDocuments;
    const unread = words !== null;
    useEffect(() => {
      if (unread) tellDocuments.current?.(null);
    }, [unread]);
    if (slot === null) return null;
    if (slot.kind === 'documents')
      return state.task === null ? null : (
        <Documents
          key={state.task.id}
          onDocuments={slot.onDocuments}
          runtime={runtime}
          stamp={stamp}
          task={state.task}
        />
      );
    if (state.task === null)
      return words === null ? (
        <div aria-hidden="true" className="fy-card-embed-loading" data-item-work-loading={id} />
      ) : (
        sentence(id, words)
      );
    if (slot.kind === 'cards') return <CardsTab names={names} runtime={runtime} task={id} />;
    if (slot.kind === 'design')
      return (
        <DesignDocument
          approve={slot.approve ?? 'here'}
          key={state.task.id}
          machine={THIS_MACHINE}
          none={sentence(id, missing(id, 'design'))}
          onActions={slot.onActions}
          onDesign={slot.onSpec}
          stamp={stamp}
          store={runtime.store}
          task={state.task}
        />
      );
    if (slot.kind === 'from-discovery')
      return (
        <div className="fy-item-work" data-item-work="from-discovery" data-task={id}>
          <WhatItChanges task={state.task} />
          {discoveriesOf(state.task.work).map(of => (
            <FromDiscovery id={of} key={of} machine={THIS_MACHINE} onNavigate={navigateTo} store={runtime.store} />
          ))}
        </div>
      );
    if (slot.kind !== 'spec')
      return (
        <TaskDocumentView
          kind={slot.kind}
          none={sentence(id, missing(id, slot.kind))}
          store={runtime.store}
          task={state.task}
        />
      );
    if (none) return sentence(id, missing(id, 'spec'));
    return (
      <SpecDocument
        approve={slot.approve ?? 'here'}
        key={state.task.id}
        machine={THIS_MACHINE}
        onActions={slot.onActions}
        onSpec={slot.onSpec}
        stamp={stamp}
        store={runtime.store}
        task={state.task}
      />
    );
  };
