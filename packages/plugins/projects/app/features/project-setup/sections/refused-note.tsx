/**
 * WHAT A SCAN THAT WAS REFUSED SAYS. The daemon answers `truncatedBy: 'refused'` both for a project outside the home folder
 * that this device may not look into yet (a paired device before its passkey unlock) and for a folder it could not read
 * inside the home. This note tells them apart from what the page itself knows (the project's folder against the home
 * folder) and, for the outside case only, offers the existing "Confirm it's you" press; it never says "none" about what it
 * did not look at. With no `ask` (a screen that does not know the folder) the old sentence stands.
 */
import { ConfirmToSee } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MAY_NOT_LOOK_NOTE,
  type OutsideAsk,
  OUTSIDE_HOME_NOTE,
  STILL_REFUSED_NOTE,
  UNLOCK_FAILED_NOTE,
} from '../outside-home.ts';

type Kind = 'checking' | 'outside' | 'inside' | 'not-allowed' | 'failed';
type Found = 'waiting' | 'not-allowed' | 'inside';

export interface RefusedNoteProps {
  readonly ask: OutsideAsk | undefined;
  /** The daemon let the folder through after the press: scan again. */
  readonly onUnlocked: () => void;
  /** A press already let the folder through and the scan after it was refused again: no button can help, and none is drawn. */
  readonly pressedBefore?: boolean;
  /** The sentence for a refusal that is not the outside-home one. */
  readonly otherwise: string;
}

export function RefusedNote({ ask, onUnlocked, otherwise, pressedBefore = false }: RefusedNoteProps) {
  const [kind, setKind] = useState<Kind>(ask === undefined ? 'inside' : 'checking');
  const pressing = useRef(false);
  useEffect(() => {
    if (ask === undefined) {
      setKind('inside');
      return;
    }
    let current = true;
    setKind('checking');
    // Outside the home? then a quiet look decides what to say: refused for good (never offer a press it cannot use) or not yet.
    ask
      .outside()
      .then(outside =>
        outside ? ask.probe().then(seen => (seen === 'not-allowed' || seen === 'waiting' ? seen : 'inside')) : 'inside',
      )
      .then(
        (found: Found) => current && setKind(found === 'waiting' ? 'outside' : found),
        () => current && setKind('inside'),
      );
    return () => {
      current = false;
    };
  }, [ask]);
  const press = useCallback(() => {
    if (ask === undefined || pressing.current) return;
    pressing.current = true;
    ask.unlock().then(
      result => {
        pressing.current = false;
        if (result === 'allowed') onUnlocked();
        else if (result === 'not-allowed') setKind('not-allowed');
        else if (result === 'unreadable') setKind('inside');
      },
      () => {
        pressing.current = false;
        setKind('failed');
      },
    );
  }, [ask, onUnlocked]);

  if (kind === 'checking') return null;
  // The press let this device in and the scan was still refused: say so, and draw no button that cannot help.
  if (pressedBefore && (kind === 'outside' || kind === 'failed'))
    return (
      <p className="m-0 text-meta text-warn" data-repos-note="" data-repos-refused="still">
        {STILL_REFUSED_NOTE}
      </p>
    );
  if (kind === 'outside' || kind === 'failed')
    return (
      <div data-repos-outside={kind}>
        <ConfirmToSee line={kind === 'failed' ? UNLOCK_FAILED_NOTE : OUTSIDE_HOME_NOTE} onConfirm={press} />
      </div>
    );
  return (
    <p className="m-0 text-meta text-warn" data-repos-note="" data-repos-refused={kind}>
      {kind === 'not-allowed' ? MAY_NOT_LOOK_NOTE : otherwise}
    </p>
  );
}
