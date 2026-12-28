/**
 * THE SPEC AND THE CARDS OF AN ITEM, the panel Board puts in the Agenda's `agenda.item-work` slot (a `from-work` tab of an item): the Agenda
 * names a task and what of it to show (`kind: 'spec' | 'cards'`), and everything drawn is read from the board, so a tab can never say
 * something the board does not.
 *
 *  - `spec`: the text of the task's spec, live, with its version and which sections changed since the last version THIS DEVICE read (the daemon
 *    carries only the current text, so the older one is the reader's own record: `item-work-read.ts`). When the version waits for the owner's
 *    yes and this caller may say it, the Approve of the task page stands in the tab: it is `ApproveSpec`, the same call and the same refusals,
 *    never a second way to approve.
 *  - A NEWER VERSION WHILE THE OWNER READS never replaces the text under the finger: the tab says one version came and offers to read it, and
 *    until then it draws NO Approve, because the version that waits for a yes is the newer one and a press must never land on one the owner
 *    did not read. (The press names the version it shows, so the daemon would refuse a stale one anyway: this keeps the button from existing.)
 *  - `cards`: the task and its children in their lanes, the same mini board a chat block draws (`embed.tsx`), live through `board.changed`.
 *  - A task that is unknown, that this caller cannot read, or a board that cannot be read is ONE sentence, never an empty tab.
 */

import { usePluginOffered, useViewPlace } from '@ferretry/app';
import { useNow } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  type BoardResult,
  formatTaskRef,
  stopsBesideApprove,
  type TaskView,
  type WorkSpecResponse,
} from '../../contract/index.ts';
import { useBoardTask } from '../hooks/use-board.ts';
import { useSpecState } from '../hooks/use-spec-state.ts';
import type { BoardWriteError } from '../lib/board-client.ts';
import type { FerretNames } from '../lib/board-present.ts';
import { browserKeeper, noteRead, type ReadNote, type SpecRead } from '../lib/item-work-read.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { diffSections } from '../lib/spec-sections.ts';
import { specView } from '../lib/work-detail.ts';
import { ApproveSpec } from './detail/work-sections.tsx';
import { TaskEmbed } from './embed.tsx';
import { ApprovedProse } from './prose.tsx';
import type { BoardRuntime } from './runtime.ts';

/** What the Agenda hands the panel, written out as it names it (`AgendaItemWorkSlotProps`). Board imports nothing of Agenda's, and `scripts/gen/tests/plugins-that-pair.test.ts` pairs the two. */
export interface ItemWorkProps {
  readonly item: string;
  readonly task: string;
  readonly kind: 'spec' | 'cards';
  readonly stamp: string;
}

/** A narrowing for the panel: the props are untyped at the shell, so the panel checks what it reads. */
export const isItemWorkProps = (props: unknown): props is ItemWorkProps => {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return (
    typeof candidate.item === 'string' &&
    typeof candidate.task === 'string' &&
    candidate.task !== '' &&
    (candidate.kind === 'spec' || candidate.kind === 'cards') &&
    typeof candidate.stamp === 'string'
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

/** The one section of the spec drawn: a tag when it is new or changed, then its text. */
function SpecText({
  task,
  version,
  markdown,
  note,
  onShown,
}: {
  readonly task: TaskView;
  readonly version: number;
  readonly markdown: string;
  /** What this device knew when the version was drawn; `null` until known (nothing is said about earlier reads before then). */
  readonly note: ReadNote | null;
  readonly onShown: (whole: boolean) => void;
}) {
  const before = note !== null && (note.kind === 'newer' || note.kind === 'again') ? note.before : null;
  const diff = useMemo(() => diffSections(before?.markdown ?? null, markdown), [before, markdown]);
  const parts = useMemo(() => diff.sections.map(section => section.text), [diff]);
  const changed = diff.sections.filter(section => section.change !== 'same');
  return (
    <div className="fy-item-work__text" data-spec-version={version}>
      {note === null || note.kind === 'none' ? null : note.kind === 'first' ? (
        <p className="fy-item-work__changes" data-first="">
          First time you read it on this device.
        </p>
      ) : before === null ? (
        <p className="fy-item-work__changes" data-again="">
          You read this version here before.
        </p>
      ) : (
        <p className="fy-item-work__changes" data-since={before.version}>
          {note.kind === 'again'
            ? `Changed since version ${before.version}, the older copy you read here before this one:`
            : `Changed since you last read it here (version ${before.version}):`}{' '}
          {changed.length === 0 && diff.removed.length === 0
            ? 'no section changed.'
            : [
                ...changed.map(
                  section => `${section.heading === '' ? 'the opening' : section.heading} (${section.change})`,
                ),
                ...diff.removed.map(heading => `${heading} (removed)`),
              ].join(', ')}
          {note.kind === 'newer' && before.version !== version - 1
            ? ' That is not the version just before this one: the versions between were not read here.'
            : null}
        </p>
      )}
      <ApprovedProse onShown={onShown} parts={parts} terms={task.terms} text={markdown}>
        {drawn =>
          diff.sections.map((section, at) => (
            // The place of a section (its headings and its count) is one of a kind, so a repeated heading never shares a key.
            <section className="fy-item-work__section" data-change={section.change} key={section.place}>
              {section.change === 'same' ? null : (
                <span className="kt-badge" data-tone={section.change === 'new' ? 'ok' : 'accent'}>
                  {section.change}
                </span>
              )}
              {drawn[at]}
            </section>
          ))
        }
      </ApprovedProse>
    </div>
  );
}

/** How long a version that was just read stands on screen before its Approve is drawn: a second tap meant for Read never lands on it. */
export const APPROVE_SETTLE_MS = 800;

function SpecTab({
  runtime,
  task,
  stamp,
}: {
  readonly runtime: BoardRuntime;
  readonly task: TaskView;
  readonly stamp: string;
}) {
  const now = useNow();
  const daemon = useViewPlace()?.daemon;
  const loopsOn = usePluginOffered(daemon, 'loops');
  // Moves after a refused yes: the board's answer for the task is read again, so the tab never keeps a version the daemon has left.
  const [turn, setTurn] = useState(0);
  const stateOf = useSpecState(runtime.store, THIS_MACHINE, task, `${stamp}:${turn}`);
  const spec = task.work?.spec;
  const live: SpecRead | null = spec === undefined ? null : { version: spec.version, markdown: spec.markdown ?? '' };
  // What the owner is reading: the first version this tab drew, kept until THEY ask for the newer one (never swapped under their finger).
  const [held, setHeld] = useState<SpecRead | null>(null);
  const shown = held ?? live;
  useEffect(() => {
    if (held === null && live !== null && spec?.markdown !== undefined) setHeld(live);
  }, [held, live, spec?.markdown]);
  const newer = held !== null && live !== null && live.version !== held.version;
  // The note belongs to the version it was made for: while another version is being noted nothing is said about earlier reads.
  const [noted, setNoted] = useState<{ readonly version: number; readonly note: ReadNote } | null>(null);
  // After the owner reads a newer version its Approve waits a moment (its place stays empty), and focus goes to the version line.
  const [settled, setSettled] = useState(true);
  const [whole, setWhole] = useState(false);
  const [focusNext, setFocusNext] = useState(false);
  const versionLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (settled) return;
    const timer = setTimeout(() => setSettled(true), APPROVE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settled]);
  useEffect(() => {
    if (!focusNext) return;
    versionLine.current?.focus();
    setFocusNext(false);
  }, [focusNext]);
  const readNewer = (next: SpecRead): void => {
    setHeld(next);
    setSettled(false);
    setFocusNext(true);
  };
  const shownVersion = shown?.version;
  const shownText = shown?.markdown;
  useEffect(() => {
    if (shownVersion === undefined || shownText === undefined || shownText === '') return;
    setNoted({
      version: shownVersion,
      note: noteRead(browserKeeper(), daemon, task.id, { version: shownVersion, markdown: shownText }),
    });
  }, [daemon, task.id, shownVersion, shownText]);
  const view = useMemo(() => specView(task, stateOf, now), [task, stateOf, now]);
  if (spec === undefined || shown === null || view === null)
    return sentence(task.id, `${formatTaskRef({ id: task.id })} has no spec yet.`);
  const ref = formatTaskRef({ id: task.id });
  // The press names the task AND the version of the text that is drawn; a refusal reads the task and the yes again.
  const approve = async (version: number): Promise<BoardResult<WorkSpecResponse, BoardWriteError>> => {
    const answer = await runtime.store.approveSpec(THIS_MACHINE, task.id, version);
    if (!answer.ok) {
      setTurn(value => value + 1);
      void runtime.store.reconcile(THIS_MACHINE.daemonId, [task.id]);
    }
    return answer;
  };
  return (
    <div className="fy-item-work" data-item-work="spec" data-task={task.id}>
      <p className="fy-work-state" data-state={newer ? 'newer' : view.state} ref={versionLine} tabIndex={-1}>
        <span
          className="kt-badge"
          data-tone={view.state === 'approved' || view.state === 'needs-no-yes' ? 'ok' : 'accent'}
        >
          version {shown.version}
        </span>{' '}
        {newer ? `of ${ref}` : `of ${ref}: ${view.stateText}`}
        {view.boundCrossed && !newer ? ' · it moved a bound the approved one had' : ''}
      </p>
      {/* Only the version on screen can be said yes to, and only while it is also the version the board holds. */}
      {!newer && view.canApprove && view.version === shown.version ? (
        settled ? (
          <ApproveSpec
            note={stopsBesideApprove(task.work?.kind, view.reasons, loopsOn)}
            onApprove={approve}
            version={shown.version}
            waits={shown.markdown === '' || !whole}
          />
        ) : (
          <div aria-hidden="true" className="fy-item-work__approve-wait" data-approve-waits="" />
        )
      ) : null}
      {shown.markdown === '' ? (
        <p className="fy-board-detail__quiet">The text of version {shown.version} is not on this read.</p>
      ) : (
        <SpecText
          markdown={shown.markdown}
          note={noted !== null && noted.version === shown.version ? noted.note : null}
          onShown={setWhole}
          task={task}
          version={shown.version}
        />
      )}
      {/* The LAST thing of the tab and sticky at the foot of what scrolls: it never meets the item's head (title, clock, X), moves no text when it comes, and is not where Approve stood. */}
      {newer && live !== null ? (
        <p className="fy-item-work__newer" data-newer={live.version} role="status">
          Version {live.version} came while you read version {shown.version}.{' '}
          <button className="kt-btn" onClick={() => readNewer(live)} type="button">
            Read version {live.version}
          </button>
        </p>
      ) : null}
    </div>
  );
}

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

/** `agenda.item-work` — the spec or the cards of the task an item shows. `useNames` is the hook that names ferrets, handed in by the surfaces. */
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
    if (slot === null) return null;
    if (state.task === null) {
      const words = noTaskSentence(id, state);
      return words === null ? (
        <div aria-hidden="true" className="fy-card-embed-loading" data-item-work-loading={id} />
      ) : (
        sentence(id, words)
      );
    }
    return slot.kind === 'spec' ? (
      <SpecTab key={state.task.id} runtime={runtime} stamp={stamp} task={state.task} />
    ) : (
      <CardsTab names={names} runtime={runtime} task={id} />
    );
  };
