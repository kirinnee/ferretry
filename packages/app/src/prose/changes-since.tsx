/**
 * "WHAT CHANGED" (Work wiring E20b): a control that appears ONLY when a topic or an agenda has a previous stored version, and opens
 * the current document compared with it. The text is drawn by the app's one Work prose renderer (`WorkProse`), block by block: no
 * second grammar and no diff engine of its own. Two plugins draw it (Agenda on an item, Topics on a topic) and neither may import the
 * other, so the drawing is the shell's; what is read, which parts differ and how two texts compare are the caller's.
 *
 * It belongs to ONE object: moving the page to another ask (the page is not keyed by the ask) resets it in the same render, and an
 * answer to a read of the object it left is dropped, so a page never shows another object's diff.
 *
 * A page may keep the way in for itself (`door`: the agenda item's "…" menu). Then there is no button here: the page is told whether there
 * is anything to show, nothing is drawn until it asks, and what opens has its own title, takes the focus and closes by its own button.
 *
 * Without a door it sits where nothing above it can move: the control is drawn after the page's own content, so its arrival (a previous version
 * found after the first paint) shifts nothing, and opening or closing it never takes the keyboard's place off the control.
 */

import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { viewerClock, viewerMoment } from '../shared/viewer-time.ts';
import { Button } from '../ui/primitives.tsx';
import { type ChangeBlock, type ChangeSegment, changeSegments } from './change-segments.ts';
import type { ChangeReads, DocumentChange, DocumentChanges } from './document-versions.ts';
import type { WhoseWords } from './prose-view.tsx';
import { WorkProse } from './work-prose.tsx';
import './changes-since.css';

type Compare = (before: string, after: string) => readonly ChangeBlock[];

/** Whether the replaced version was written today, on the reader's own calendar. */
const today = (at: string): boolean => new Date(at).toDateString() === new Date().toDateString();

/** "3:42 PM PST" for a version written today, "Dec 9, 3:42 PM PST" for an older one. */
const since = (at: string): string => (today(at) ? viewerClock(at) : viewerMoment(at));

/** "at 7:51 PM PST" for a version written today, "on Dec 26, 7:51 PM PST" for an older one. */
const sinceIn = (at: string): string => `${today(at) ? 'at' : 'on'} ${since(at)}`;

type Stamp = { readonly kind: 'reading' } | { readonly kind: 'none' } | { readonly kind: 'has'; readonly at: string };
type Opened =
  | { readonly kind: 'closed' }
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly read: DocumentChanges };

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'Couldn’t read what changed.';

function Moved({
  docKey,
  segment,
  by,
}: {
  readonly by: WhoseWords | undefined;
  readonly docKey: string;
  readonly segment: Extract<ChangeSegment, { kind: 'moved' }>;
}) {
  const side = (name: 'before' | 'after', blocks: readonly string[], mark: string, label: string) =>
    blocks.length === 0 ? null : (
      <div className="fy-changes__side" data-side={name}>
        <p className="fy-changes__tag">
          <span aria-hidden="true">{mark}</span> {label}
        </p>
        {blocks.map((text, index) => (
          <WorkProse
            docKey={`${docKey}:${name}:${index}`}
            // biome-ignore lint/suspicious/noArrayIndexKey: a block has no id; the list is replaced whole
            key={index}
            text={text}
            {...(by === undefined ? {} : { by })}
          />
        ))}
      </div>
    );
  return (
    <div className="fy-changes__group" data-moved="">
      {side('before', segment.removed, '−', 'Before')}
      {side('after', segment.added, '+', 'After')}
    </div>
  );
}

function Part({
  change,
  of,
  compare,
  by,
}: {
  readonly by: WhoseWords | undefined;
  readonly change: DocumentChange;
  readonly of: string;
  readonly compare: Compare;
}) {
  if (change.plain === true)
    return (
      <p className="fy-changes__empty" data-change={change.key}>
        {change.after}
      </p>
    );
  const note = change.before === undefined ? 'new' : change.after === undefined ? 'removed' : undefined;
  return (
    <section className="fy-changes__part" data-change={change.key}>
      <h3 className="fy-changes__label">
        {change.label}
        {note === undefined ? null : <span className="fy-changes__note"> ({note})</span>}
      </h3>
      {changeSegments(compare(change.before ?? '', change.after ?? '')).map((segment, index) =>
        segment.kind === 'same' ? null : (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are replaced whole
          <Moved by={by} docKey={`changes:${of}:${change.key}:${index}`} key={index} segment={segment} />
        ),
      )}
    </section>
  );
}

export function ChangesSince({
  subject,
  id,
  version,
  reads,
  compare,
  door,
  by,
}: {
  /** Whose words the two versions are (`ProseProps.by`), as the page that shows the text itself says it. */
  readonly by?: WhoseWords;
  /** Which object it is about, its kind included ("topic:A1"): another subject starts afresh. */
  readonly subject: string;
  /** The object's id, for the ids of the elements. */
  readonly id: string;
  /** The reads of the object and of the version before it (`changeReads`). KEEP THEM STABLE: new reads are a new look. */
  readonly reads: ChangeReads;
  /** Two texts compared, block by block (Asks' `diffBlocks`). */
  readonly compare: Compare;
  /** The object's version (it moves on EVERY rewrite, premise-only ones too): the control looks again and a diff already open closes. */
  readonly version?: string;
  /** The page's own way in, in place of the button (see the header). KEEP `onKnown` AND `onClose` STABLE. */
  readonly door?: {
    readonly wanted: boolean;
    /** Whether there is an earlier version to compare with. */
    readonly onKnown: (has: boolean) => void;
    readonly onClose: () => void;
  };
}) {
  const [stamp, setStamp] = useState<Stamp>({ kind: 'reading' });
  const [opened, setOpened] = useState<Opened>({ kind: 'closed' });
  const [of, setOf] = useState({ subject, version });
  const identity = `${subject}@${version ?? ''}`;
  const current = useRef(identity);
  current.current = identity;
  if (of.subject !== subject || of.version !== version) {
    // Another object: nothing read for the last one is true here (state set while rendering re-renders before anything is drawn).
    // The same object rewritten: the diff that is open (or being read) is of the version it replaced, so it closes; the stamp is read again.
    setOf({ subject, version });
    if (of.subject !== subject) setStamp({ kind: 'reading' });
    setOpened({ kind: 'closed' });
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the re-read signal
  useEffect(() => {
    let live = true;
    reads.previous().then(
      found => live && setStamp(found === undefined ? { kind: 'none' } : { kind: 'has', at: found.at }),
      () => live && setStamp({ kind: 'none' }),
    );
    return () => {
      live = false;
    };
  }, [reads, version]);
  const show = opened.kind !== 'closed';
  const open = (): void => {
    setOpened({ kind: 'reading' });
    const asked = identity;
    const stale = (): boolean => current.current !== asked;
    reads.changes().then(
      read => {
        if (stale()) return;
        setOpened(read === undefined ? { kind: 'closed' } : { kind: 'ready', read });
        // The earlier version is gone meanwhile: there is nothing to show, so the page's box goes too.
        if (read === undefined) door?.onClose();
      },
      failure => stale() || setOpened({ kind: 'failed', message: wordsOf(failure) }),
    );
  };
  const has = stamp.kind === 'has';
  const onKnown = door?.onKnown;
  const onClose = door?.onClose;
  const wanted = door?.wanted === true;
  const place = useRef<HTMLElement | null>(null);
  useEffect(() => onKnown?.(has), [has, onKnown]);
  /** What the open comparison was asked for: a press opens it, a rewrite only closes it. */
  const askedFor = useRef<string | undefined>(undefined);
  // Asked for: read and brought into view. A rewrite closes it and leaves the keyboard where it is; the page is told, so the next press
  // opens the new comparison.
  // biome-ignore lint/correctness/useExhaustiveDependencies: opened once per press
  useEffect(() => {
    if (door === undefined) return;
    if (!wanted) {
      askedFor.current = undefined;
      setOpened({ kind: 'closed' });
      return;
    }
    if (!has || (askedFor.current !== undefined && askedFor.current !== identity)) {
      onClose?.();
      return;
    }
    if (askedFor.current === identity) return;
    askedFor.current = identity;
    open();
    place.current?.focus({ preventScroll: true });
    place.current?.scrollIntoView?.({ block: 'start' });
  }, [wanted, has, identity]);
  // Another item: the page's own word for "open" goes with this one.
  useEffect(() => () => onClose?.(), [onClose]);
  if (!has || (door !== undefined && !wanted)) return null;
  return (
    <section
      aria-label="What changed"
      className="fy-changes"
      data-what-changed=""
      ref={place}
      {...(door === undefined ? {} : { tabIndex: -1 })}
    >
      {door === undefined ? (
        <button
          aria-busy={opened.kind === 'reading' ? true : undefined}
          aria-controls={`changes-${id}`}
          aria-expanded={show}
          className="fy-changes__line"
          data-changes-line=""
          onClick={() => (show ? setOpened({ kind: 'closed' }) : open())}
          type="button"
        >
          <ChevronRight aria-hidden="true" className="fy-changes__arrow" size={14} />
          {stamp.kind === 'has' ? `What changed since ${since(stamp.at)}` : 'What changed'}
        </button>
      ) : (
        <div className="fy-changes__head">
          <h2 className="fy-changes__title">What changed</h2>
          <Button data-changes-close="" onClick={door.onClose} size="sm" type="button" variant="quiet">
            Close
          </Button>
        </div>
      )}
      {door !== undefined && opened.kind === 'reading' ? (
        <p className="fy-changes__since" role="status">
          Reading…
        </p>
      ) : null}
      <div className="fy-changes__body" id={`changes-${id}`} hidden={!show}>
        {opened.kind === 'ready' ? (
          <>
            <p className="fy-changes__since" data-changes-since="">
              How it was {sinceIn(opened.read.at)}, and how it is now.
            </p>
            {opened.read.changes.length === 0 ? (
              <p className="fy-changes__empty">Nothing in its words differs.</p>
            ) : (
              opened.read.changes.map(change => (
                <Part by={by} change={change} compare={compare} key={change.key} of={id} />
              ))
            )}
          </>
        ) : null}
        {opened.kind === 'failed' ? (
          <p className="fy-changes__error" role="alert">
            {opened.message}
          </p>
        ) : null}
      </div>
    </section>
  );
}
