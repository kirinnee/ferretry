/** The New ferret form as this browser keeps it (`new-ferret-kept.ts`): what the page opens with, and when it is written. */

import type { ContinuePick } from '@ferretry/core-ferrets/contract';
import { useEffect, useRef, useState } from 'react';
import type { FerretsClient } from '../../lib/client.ts';
import {
  draftOfAttempt,
  emptyNewFerretDraft,
  type NewFerretDraft,
  type StartAttempt,
  startedByAttempt,
} from './new-ferret-draft.ts';
import { dropForm, keepForm, type KeptForm, keptForm } from './new-ferret-kept.ts';

export interface OpenedForm {
  readonly draft: NewFerretDraft;
  /** The kept form it was opened from, if any. */
  readonly kept: KeptForm | undefined;
  readonly picked: ContinuePick | null;
}

/** What the page opens with: words handed over win over the kept ones (which stay kept), and so does a folder the address names. */
export function openForm(daemon: string, handed: { readonly prompt?: string; readonly folder?: string }): OpenedForm {
  const kept = handed.prompt === undefined ? keptForm(daemon) : undefined;
  const linked = handed.folder === undefined ? {} : { folder: handed.folder, folderExact: handed.folder };
  if (kept === undefined)
    return {
      draft: { ...emptyNewFerretDraft, ...linked, prompt: handed.prompt ?? '' },
      kept,
      picked: null,
    };
  // A start is on its way for these words: the whole form stands as it was sent, so the same press is the same request.
  const sent = kept.attempt === undefined ? undefined : draftOfAttempt(kept.attempt);
  return {
    draft: {
      ...(sent ?? emptyNewFerretDraft),
      prompt: kept.prompt,
      title: kept.title,
      folder: kept.folder,
      ...(kept.folderExact === undefined ? {} : { folderExact: kept.folderExact }),
      ...linked,
    },
    kept,
    picked: sent === undefined ? null : (kept.picked ?? null),
  };
}

export interface KeptFormHandle {
  /** The browser refused to keep the words (its storage is full): a reload would lose them. */
  readonly refused: boolean;
  /** The ferret a start before the reload turned out to have started. */
  readonly startedBefore: string | null;
  /** A start is about to be sent: kept first, so a reload in the middle of it finds the same request. */
  readonly sending: (attempt: StartAttempt) => void;
  /** The ferret has started: what was sent is not kept any more. Words changed while it started are the next one's. */
  readonly started: (sent: NewFerretDraft) => void;
}

/** Keeps the form while it is typed in. `onStartedBefore` empties it when the start before the reload is confirmed. */
export function useKeptForm(options: {
  readonly daemon: string;
  readonly client: FerretsClient;
  readonly opened: OpenedForm;
  readonly draft: NewFerretDraft;
  readonly picked: ContinuePick | null;
  readonly onStartedBefore: () => void;
}): KeptFormHandle {
  const { daemon, client, opened, draft, picked } = options;
  const [id] = useState(() => opened.kept?.id ?? crypto.randomUUID());
  const attempt = useRef<StartAttempt | undefined>(opened.kept?.attempt);
  const over = useRef(false);
  const written = useRef({ prompt: opened.draft.prompt, title: opened.draft.title, folder: opened.draft.folder });
  const [refused, setRefused] = useState(false);
  const [startedBefore, setStartedBefore] = useState<string | null>(null);
  const { prompt, title, folder, folderExact } = draft;

  // An interactive ferret may be started with no words at all: that start is kept too, or a reload would start a second one.
  const write = (sending = false): void => {
    if (over.current) return;
    if (!sending && prompt.trim() === '' && title.trim() === '') {
      dropForm(daemon, id);
      setRefused(false);
      return;
    }
    const pending = attempt.current;
    const kept = keepForm(daemon, {
      id,
      prompt,
      title,
      folder,
      ...(folderExact === undefined ? {} : { folderExact }),
      ...(pending === undefined ? {} : { attempt: pending, ...(picked === null ? {} : { picked }) }),
    });
    setRefused(!kept);
  };

  const latest = useRef({ write, prompt, title, onStartedBefore: options.onStartedBefore });
  latest.current = { write, prompt, title, onStartedBefore: options.onStartedBefore };

  // Written at every change, not a moment later: a page that is loaded again gives no notice. A page that only opened
  // writes nothing, and a folder alone is a pick, not words.
  useEffect(() => {
    const before = written.current;
    if (before.prompt === prompt && before.title === title && before.folder === folder) return;
    // The folder the page fills in by itself is no reason to keep words nobody has touched.
    const typed = before.prompt !== prompt || before.title !== title;
    if (!typed && keptForm(daemon)?.id !== id) return;
    written.current = { prompt, title, folder };
    latest.current.write();
  }, [daemon, id, prompt, title, folder]);

  // Asked once, only after a reload that met an unconfirmed start: did that ferret start? No answer changes nothing.
  const before = opened.kept;
  useEffect(() => {
    const sent = before?.attempt;
    if (before === undefined || sent === undefined) return undefined;
    let live = true;
    startedByAttempt(client, sent).then(
      ferret => {
        if (!live || over.current || ferret === undefined || attempt.current?.requestId !== sent.requestId) return;
        attempt.current = undefined;
        setStartedBefore(ferret);
        // Words changed since are the next ferret's, and stay.
        if (latest.current.prompt !== before.prompt || latest.current.title !== before.title) latest.current.write();
        else {
          dropForm(daemon, before.id);
          latest.current.onStartedBefore();
        }
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [before, client, daemon]);

  return {
    refused,
    startedBefore,
    sending: next => {
      attempt.current = next;
      latest.current.write(true);
    },
    started: sent => {
      attempt.current = undefined;
      if (latest.current.prompt === sent.prompt && latest.current.title === sent.title) dropForm(daemon, id);
      else latest.current.write();
      over.current = true;
    },
  };
}
