/**
 * THE DOCUMENTS AND THE CARDS OF AN ITEM, the panel Board puts in the Agenda's `agenda.item-work` slot (a `from-work` tab of an item): the Agenda
 * names a task and what of it to show, and everything drawn is read from the board, so a tab can never say something the board does not.
 *
 *  - `spec`: the task's spec as its own page draws it (`spec-document.tsx`), with the Approve of the task page or, when the item's buttons ARE the
 *    approval (`approve: 'host'`), without it.
 *  - `design`: the pages its Discovery put out, with what it found (`design-document.tsx`), and the same two ways to say yes.
 *  - `plans`, `discovery`, `result`: the same documents the task's page shows.
 *  - `cards`: the task and its children in their lanes, the same mini board a chat block draws (`embed.tsx`), live through `board.changed`.
 *  - A task that is unknown, that this caller cannot read, a board that cannot be read, or a document the task has not got is ONE sentence, never
 *    an empty tab; the item is told so (`onSpec(null)`) and can show the copy it holds.
 */

import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useRef } from 'react';
import { formatTaskRef } from '../../contract/index.ts';
import { useBoardTask } from '../hooks/use-board.ts';
import type { FerretNames } from '../lib/board-present.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { TASK_DOCUMENTS, type TaskDocumentKind } from '../lib/task-documents.ts';
import { DesignDocument } from './design-document.tsx';
import { TaskEmbed } from './embed.tsx';
import type { BoardRuntime } from './runtime.ts';
import { SpecDocument, type SpecSeen } from './spec-document.tsx';
import { TaskDocument } from './task-document.tsx';

/** What the Agenda hands the panel, written out as it names it (`AgendaItemWorkSlotProps`). Board imports nothing of Agenda's, and `scripts/gen/tests/plugins-that-pair.test.ts` pairs the two. */
export interface ItemWorkProps {
  readonly item: string;
  readonly task: string;
  readonly kind: 'design' | 'spec' | 'plans' | 'discovery' | 'result' | 'cards';
  readonly stamp: string;
  readonly approve?: 'here' | 'host';
  readonly onSpec?: (seen: SpecSeen | null) => void;
  /** Given the empty place at the foot of a design where the item stands its own answers, and `null` when it goes. */
  readonly onActions?: (place: HTMLElement | null) => void;
}

const KINDS: readonly unknown[] = ['design', ...TASK_DOCUMENTS, 'cards'];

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
    (candidate.onActions === undefined || typeof candidate.onActions === 'function')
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
    if (slot === null) return null;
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
    if (slot.kind !== 'spec')
      return (
        <TaskDocument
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
        onSpec={slot.onSpec}
        stamp={stamp}
        store={runtime.store}
        task={state.task}
      />
    );
  };
