/**
 * "WHAT CHANGED" (Work wiring E20b): a control that appears ONLY when a topic or an agenda has a previous stored version, and opens
 * the current document compared with it. The text is drawn by the app's one Work prose renderer (`WorkProse`), block by block: no
 * second grammar and no diff engine of its own. Which parts differ is Asks' rule (`readChanges`); this file only draws them.
 *
 * It belongs to ONE object: moving the page to another ask (the page is not keyed by the ask) resets it in the same render, and an
 * answer to a read of the object it left is dropped, so a page never shows another object's diff.
 *
 * It sits where nothing above it can move: the control is drawn after the page's own content, so its arrival (a previous version
 * found after the first paint) shifts nothing, and opening or closing it never takes the keyboard's place off the control.
 */

import { useEffect, useRef, useState } from 'react';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { pacificMoment } from '../../lib/ask-time.ts';
import { type ChangeKind, readChanges, type ReadChanges, readPrevious } from '../../lib/what-changed.ts';
import { type Segment, segmentsOf } from '../../lib/what-changed-view.ts';
import { Button, WorkProse } from '../../shell.ts';

type Stamp = { readonly kind: 'reading' } | { readonly kind: 'none' } | { readonly kind: 'has'; readonly at: string };
type Opened =
  | { readonly kind: 'closed' }
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly read: ReadChanges };

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'Couldn’t read what changed.';

function Moved({
  docKey,
  segment,
}: {
  readonly docKey: string;
  readonly segment: Extract<Segment, { kind: 'moved' }>;
}) {
  const side = (name: 'before' | 'after', blocks: readonly string[], mark: string, label: string) =>
    blocks.length === 0 ? null : (
      <div className="fy-changes__side" data-side={name}>
        <p className="fy-changes__tag">
          <span aria-hidden="true">{mark}</span> {label}
        </p>
        {blocks.map((text, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a block has no id; the list is replaced whole
          <WorkProse docKey={`${docKey}:${name}:${index}`} key={index} text={text} />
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

function Part({ change, ask }: { readonly change: ReadChanges['changes'][number]; readonly ask: string }) {
  const note = change.before === undefined ? 'new' : change.after === undefined ? 'removed' : undefined;
  return (
    <section className="fy-changes__part" data-change={change.key}>
      <h3 className="fy-changes__label">
        {change.label}
        {note === undefined ? null : <span className="fy-changes__note"> ({note})</span>}
      </h3>
      {segmentsOf(change.before, change.after).map((segment, index) =>
        segment.kind === 'same' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are replaced whole
          <p className="fy-changes__same" key={index}>
            {segment.blocks === 1 ? '1 unchanged block' : `${segment.blocks} unchanged blocks`}
          </p>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are replaced whole
          <Moved docKey={`changes:${ask}:${change.key}:${index}`} key={index} segment={segment} />
        ),
      )}
    </section>
  );
}

export function WhatChanged({
  runtime,
  kind,
  id,
  version,
}: {
  readonly runtime: AgendaRuntime;
  readonly kind: ChangeKind;
  readonly id: string;
  /** The ask's version (it moves on EVERY rewrite, premise-only ones too): the control looks again and a diff already open closes. */
  readonly version?: string;
}) {
  const { client } = runtime;
  const subject = `${kind}:${id}`;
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
    readPrevious(client, kind, id).then(
      found => live && setStamp(found === undefined ? { kind: 'none' } : { kind: 'has', at: found.at }),
      () => live && setStamp({ kind: 'none' }),
    );
    return () => {
      live = false;
    };
  }, [client, kind, id, version]);
  if (stamp.kind !== 'has') return null;
  const show = opened.kind !== 'closed';
  const open = (): void => {
    setOpened({ kind: 'reading' });
    const asked = identity;
    const stale = (): boolean => current.current !== asked;
    readChanges(client, kind, id).then(
      read => stale() || setOpened(read === undefined ? { kind: 'closed' } : { kind: 'ready', read }),
      failure => stale() || setOpened({ kind: 'failed', message: wordsOf(failure) }),
    );
  };
  return (
    <section aria-label="What changed" className="fy-changes" data-what-changed="">
      <Button
        aria-controls={`changes-${id}`}
        aria-expanded={show}
        busy={opened.kind === 'reading'}
        onClick={() => (show ? setOpened({ kind: 'closed' }) : open())}
        type="button"
      >
        What changed
      </Button>
      <div className="fy-changes__body" id={`changes-${id}`} hidden={!show}>
        {opened.kind === 'ready' ? (
          <>
            <p className="fy-changes__since" data-changes-since="">
              Compared with the version before the last rewrite, written {pacificMoment(opened.read.at)}.
            </p>
            {opened.read.changes.length === 0 ? (
              <p className="fy-changes__empty">Nothing in its words differs.</p>
            ) : (
              opened.read.changes.map(change => <Part ask={id} change={change} key={change.key} />)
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
