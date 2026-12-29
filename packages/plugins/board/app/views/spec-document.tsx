/**
 * THE SPEC OF A TASK, READ WHOLE: the text, live, with its version and which sections changed since the last version THIS DEVICE read (the
 * daemon carries only the current text, so the older one is the reader's own record: `item-work-read.ts`). A task's page and an item of the
 * Agenda draw this one.
 *
 *  - THE YES. When the version waits for the owner's yes and this caller may say it, `ApproveSpec` stands at the foot (`approve: 'here'`) and takes
 *    a press once the end of the text was in sight (`use-end-seen.ts`). A
 *    host that says the yes itself (`'host'`, an item whose buttons are the approval) gets no button and no word about it here, and is told
 *    what is on screen (`onSpec`), so it can only ever approve a text that was read.
 *  - A NEWER VERSION WHILE THE OWNER READS never replaces the text under the finger: the view says one version came and offers to read it, and
 *    until then NOTHING can be approved, because the version that waits for a yes is the newer one and a press must never land on one the owner
 *    did not read. (The press names the version it shows, so the daemon would refuse a stale one anyway: this keeps the button from existing.)
 */
import { usePluginOffered, useViewPlace } from '@ferretry/app';
import { useNow } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { type BoardResult, stopsBesideApprove, type TaskView, type WorkSpecResponse } from '../../contract/index.ts';
import { useSpecState } from '../hooks/use-spec-state.ts';
import type { BoardWriteError } from '../lib/board-client.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import { browserKeeper, noteEnd, noteRead, type ReadNote, type SpecRead } from '../lib/item-work-read.ts';
import { useHostPlace } from '../hooks/use-host-place.ts';
import type { DaemonConnection } from '../lib/machine.ts';
import { diffSections } from '../lib/spec-sections.ts';
import { type SpecView, specView } from '../lib/work-detail.ts';
import { canTellSight, useEndSeen } from '../hooks/use-end-seen.ts';
import { WorkDocument } from './detail/work-document.tsx';
import { ApproveSpec } from './detail/work-sections.tsx';
import { YesStartsLine } from './detail/yes-starts-line.tsx';
import { ApprovedProse } from './prose.tsx';

/** The one section of the spec drawn: a tag when it is new or changed, then its text. */
function SpecText({
  task,
  version,
  markdown,
  note,
  waits,
  onShown,
}: {
  readonly task: TaskView;
  readonly version: number;
  readonly markdown: string;
  /** What this device knew when the version was drawn; `null` until known (nothing is said about earlier reads before then). */
  readonly note: ReadNote | null;
  /** It may still get a yes: what stands behind each drawing is open. */
  readonly waits: boolean;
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
        // Opened is not read: nothing is said of a text whose end was never in sight.
        note.kind === 'again' && note.end === true ? (
          <p className="fy-item-work__changes" data-again="">
            You read this version here before.
          </p>
        ) : null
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
      <ApprovedProse
        docKey={`task:${task.id}:spec:${String(version)}`}
        onShown={onShown}
        parts={parts}
        terms={task.terms}
        text={markdown}
        waits={waits}
      >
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

/** What a host is told of the spec on screen: with `approve: 'host'` its own buttons say the yes, for exactly `version`. */
export interface SpecSeen {
  readonly task: string;
  /** The version whose text is ON SCREEN. */
  readonly version: number;
  /** The newest one the board holds; higher than `version` while the reader has not opened it. */
  readonly newest: number;
  /** Whether this caller's yes to the version on screen would be taken now. */
  readonly canApprove: boolean;
  /** Whether every sign of that version stands on the page (`ShownWhole`): a yes waits for it. */
  readonly whole: boolean;
  /** This device had the end of that very text in sight, here or on another page. */
  readonly read?: boolean | undefined;
  /** For a host that watches the end itself: says that it came into sight. */
  readonly onEnd?: (() => void) | undefined;
  /** The open item on the owner's agenda that asks for this yes (`A12`), as the board has it; absent when none does. */
  readonly asks?: string | undefined;
}

export interface SpecDocumentProps {
  readonly store: DaemonBoardStore;
  readonly machine: DaemonConnection;
  readonly task: TaskView;
  /** Moves when the host did: the yes is read again. */
  readonly stamp?: string;
  /** Who says the yes: this view's own button (`here`), or the host's (`host`: no button and no word about the yes is drawn). */
  readonly approve?: 'here' | 'host';
  /** Told what is on screen whenever it moves; never of a version whose text is not on this read, because that one was not shown. */
  readonly onSpec?: ((seen: SpecSeen) => void) | undefined;
  /**
   * The host stands its own buttons at the foot of the text, in sight while it is read: it is given the empty place for them while the version on
   * screen waits for a yes, and `null` when the place goes. Nothing of this view is put in it.
   */
  readonly onActions?: ((place: HTMLElement | null) => void) | undefined;
  /** Drawn after the text, from what is known of its versions and its yes. */
  readonly after?: (view: SpecView) => ReactNode;
}

/** The spec of a task that has one. Give it the task's id as its `key`: what is held on screen belongs to one task. */
export function SpecDocument({
  store,
  machine,
  task,
  stamp = '',
  approve: who = 'here',
  onSpec,
  onActions,
  after,
}: SpecDocumentProps): ReactNode {
  const now = useNow();
  const daemon = useViewPlace()?.daemon;
  const loopsOn = usePluginOffered(daemon, 'rounds');
  // Moves after a refused yes: the board's answer for the task is read again, so the tab never keeps a version the daemon has left.
  const [turn, setTurn] = useState(0);
  const stateOf = useSpecState(store, machine, task, `${stamp}:${turn}`);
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
  const [stands, setStands] = useState(false);
  const [focusNext, setFocusNext] = useState(false);
  const versionLine = useRef<HTMLParagraphElement>(null);
  /** The version whose end was in sight: only that one can be said yes to here. A browser that cannot tell holds nothing back. */
  const [read, setRead] = useState<number | null>(null);
  const end = useRef<HTMLSpanElement>(null);
  const foot = useRef<HTMLDivElement>(null);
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
    const note = noteRead(browserKeeper(), daemon, task.id, { version: shownVersion, markdown: shownText });
    setNoted({ version: shownVersion, note });
    if (note.kind === 'again' && note.end === true) setRead(shownVersion);
  }, [daemon, task.id, shownVersion, shownText]);
  const view = useMemo(() => specView(task, stateOf, now), [task, stateOf, now]);
  const version = shown?.version;
  const newest = live?.version;
  const written = shown !== null && shown.markdown !== '';
  const whole = written && stands;
  // Only the version on screen can be said yes to, and only while it is also the version the board holds.
  const canApprove = !newer && view?.canApprove === true && view.version === version && settled;
  const here = who === 'here' && canApprove;
  const onEnd = (): void => {
    if (shown === null) return;
    noteEnd(browserKeeper(), daemon, task.id, shown);
    setRead(shown.version);
  };
  useEndSeen(end, here && whole ? `${task.id}:${String(version)}` : undefined, onEnd, foot);
  const asks = stateOf?.agenda;
  const seen = useRef(onSpec);
  seen.current = onSpec;
  const wasRead = version !== undefined && read === version;
  const ended = useRef(onEnd);
  ended.current = onEnd;
  useEffect(() => {
    if (written && version !== undefined && newest !== undefined)
      seen.current?.({
        task: task.id,
        version,
        newest,
        canApprove,
        whole,
        read: wasRead,
        onEnd: () => ended.current(),
        asks,
      });
  }, [task.id, version, newest, canApprove, written, whole, wasRead, asks]);
  const hostPlace = useHostPlace(onActions);
  /** The version whose sources are folded, because nobody is asked about it. It stays so when a newer one comes: nothing opens under the reader. */
  const folded = useRef<number | null>(null);
  if (spec === undefined || shown === null || view === null) return null;
  // The press names the task AND the version of the text that is drawn; a refusal reads the task and the yes again.
  const approve = async (version: number): Promise<BoardResult<WorkSpecResponse, BoardWriteError>> => {
    const answer = await store.approveSpec(machine, task.id, version);
    if (!answer.ok) {
      setTurn(value => value + 1);
      void store.reconcile(machine.daemonId, [task.id]);
    }
    return answer;
  };
  const approved = view.state === 'approved' || view.state === 'needs-no-yes';
  const quiet = approved || view.state === 'none' || (view.state === 'unread' && spec.approved !== undefined);
  if (!newer) folded.current = quiet && !view.canApprove ? shown.version : null;
  // One line stays at the foot: where a newer version came, the line that says so.
  const hosts = who === 'host' && onActions !== undefined && !approved && !newer;
  // Its own yes stands at the foot too, where one arrives when the text was read.
  const own = who === 'here' && !newer && view.canApprove && view.version === shown.version;
  return (
    <div className="fy-item-work" data-foot={hosts || own ? '' : undefined} data-item-work="spec" data-task={task.id}>
      <WorkDocument
        actions={
          hosts ? (
            <div className="fy-work-doc__yes">
              <YesStartsLine machine={machine} store={store} task={task} />
              <div className="fy-work-doc__host" ref={hostPlace} />
            </div>
          ) : own ? (
            <div className="fy-work-doc__yes" ref={foot}>
              {settled ? (
                <ApproveSpec
                  note={stopsBesideApprove(task.work?.kind, view.reasons, loopsOn)}
                  onApprove={approve}
                  unread={whole && read !== shown.version && canTellSight()}
                  version={shown.version}
                  waits={!whole}
                />
              ) : (
                <div aria-hidden="true" className="fy-item-work__approve-wait" data-approve-waits="" />
              )}
            </div>
          ) : undefined
        }
        foot={hosts || own}
        footAlways={hosts || own}
        headRef={versionLine}
        pages={[
          {
            id: 'spec',
            title: 'Spec',
            body:
              shown.markdown === '' ? (
                <p className="fy-board-detail__quiet">The text of version {shown.version} is not on this read.</p>
              ) : (
                <>
                  <SpecText
                    markdown={shown.markdown}
                    note={noted !== null && noted.version === shown.version ? noted.note : null}
                    onShown={setStands}
                    task={task}
                    version={shown.version}
                    waits={folded.current !== shown.version}
                  />
                  <span aria-hidden="true" className="fy-work-doc__end" ref={end} />
                </>
              ),
          },
        ]}
        state={newer ? 'draft' : approved ? 'approved' : 'waits'}
        stateText={
          newer || who === 'host'
            ? undefined
            : `${view.stateText}${view.boundCrossed ? ' · it moved a bound the approved one had' : ''}`
        }
        task={task.id}
        version={shown.version}
      >
        {after?.(view)}
      </WorkDocument>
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
