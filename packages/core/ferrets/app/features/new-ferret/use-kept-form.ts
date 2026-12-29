/** The New ferret form as this browser keeps it (`new-ferret-kept.ts`): what the page opens with, and when it is written. */

import type { ContinuePick, HandedTask } from '@ferretry/core-ferrets/contract';
import { useEffect, useRef, useState } from 'react';
import type { FerretsClient } from '../../lib/client.ts';
import {
  wordsDigest,
  emptyNewFerretDraft,
  keepableAttempt,
  type NewFerretDraft,
  restoredAttempt,
  type StartAttempt,
  startedByAttempt,
} from './new-ferret-draft.ts';
import { dropForm, keepForm, type KeptForm, keptForm } from './new-ferret-kept.ts';

/** How the page was opened: what its address names (a Launch button's runtime, the folder of "Start a ferret here"), and where. */
export interface FormLink {
  /** The history entry on screen: a reload or Back keeps it, every press of a link is a new one, the same link included. */
  readonly entry?: string;
  readonly agent?: string;
  readonly folder?: string;
}

export interface OpenedForm {
  readonly link: FormLink;
  /** Opened again where the kept words were typed: a reload, or Back. */
  readonly again: boolean;
  readonly draft: NewFerretDraft;
  /** The kept form it was opened from, if any. */
  readonly kept: KeptForm | undefined;
  /** The start still open for this form: the same press is the same request. A form opened by another link has none. */
  readonly attempt: StartAttempt | undefined;
  readonly picked: ContinuePick | null;
}

/**
 * What the page opens with. Words handed over win over the kept ones, which stay kept. The SAME history entry as the words
 * were typed at is a reload (or Back): everything kept stands as it was. A link pressed ANEW that names a folder or a
 * runtime is a new wish, also when it is the same link: what it names wins, and of the kept form only the words (and a
 * folder it says nothing about) stay.
 */
export function openForm(daemon: string, link: FormLink, handed?: string, task?: HandedTask): OpenedForm {
  const kept = handed === undefined ? keptForm(daemon) : undefined;
  const at = kept?.link;
  const again =
    link.entry !== undefined && at?.entry === link.entry && at.agent === link.agent && at.folder === link.folder;
  const linked = link.folder === undefined || again ? {} : { folder: link.folder, folderExact: link.folder };
  if (kept === undefined)
    return {
      link,
      again,
      draft: { ...emptyNewFerretDraft, ...linked, prompt: handed ?? '', ...(task === undefined ? {} : { task }) },
      kept,
      attempt: undefined,
      picked: null,
    };
  // A start is open for these words: the whole form stands as it was sent on a page that names nothing else, too, so the
  // same press is the same request.
  const plain = link.agent === undefined && link.folder === undefined;
  const whole = again || (plain && kept.attempt !== undefined);
  const chosen = whole ? kept.chosen : undefined;
  return {
    link,
    again,
    draft: {
      ...emptyNewFerretDraft,
      ...chosen,
      prompt: kept.prompt,
      title: kept.title,
      folder: kept.folder,
      ...(kept.folderExact === undefined ? {} : { folderExact: kept.folderExact }),
      ...linked,
    },
    kept,
    attempt: whole && kept.attempt !== undefined ? restoredAttempt(kept.attempt) : undefined,
    picked: chosen === undefined ? null : (kept.picked ?? null),
  };
}

/**
 * Whether a person changed something between two drawings. The page fills an empty runtime and an empty folder in by itself,
 * and empties a runtime or a model that cannot be used: neither is a person's doing. From one filled value to another is,
 * an emptied field in between or not (`stillFilled`).
 */
const changedByPerson = (before: NewFerretDraft, now: NewFerretDraft): boolean =>
  before.prompt !== now.prompt ||
  before.title !== now.title ||
  before.mode !== now.mode ||
  before.fast !== now.fast ||
  before.remoteControl !== now.remoteControl ||
  before.task?.id !== now.task?.id ||
  (now.model !== '' && before.model !== now.model) ||
  (before.runtime !== '' && now.runtime !== '' && before.runtime !== now.runtime) ||
  (before.folder !== '' && now.folder !== '' && before.folder !== now.folder);

/** The draft as it was seen last, an emptied runtime or folder standing for what filled it before. */
const stillFilled = (before: NewFerretDraft, now: NewFerretDraft): NewFerretDraft => ({
  ...now,
  runtime: now.runtime === '' ? before.runtime : now.runtime,
  folder: now.folder === '' ? before.folder : now.folder,
});

export interface KeptFormHandle {
  /** This form's key: the box keeps its files under it. */
  readonly formId: string;
  /** The browser refused to keep the words (its storage is full): a reload would lose them. */
  readonly refused: boolean;
  /** The ferret a start before the reload turned out to have started. */
  readonly startedBefore: string | null;
  /** A start is about to be sent: kept first, so a reload in the middle of it finds the same request. */
  readonly sending: (attempt: StartAttempt) => void;
  /** The start itself was refused (`startWasRefused`): no ferret came of it, so its request is over. */
  readonly refusedStart: () => void;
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
  /** How many files the box holds now (their number is kept, never the files). */
  readonly fileCount?: number;
  readonly onStartedBefore: () => void;
}): KeptFormHandle {
  const { daemon, client, opened, draft, picked } = options;
  const fileCount = options.fileCount ?? 0;
  const [id] = useState(() => opened.kept?.id ?? crypto.randomUUID());
  const attempt = useRef<StartAttempt | undefined>(opened.attempt);
  const over = useRef(false);
  const seen = useRef({ draft: opened.draft, filled: opened.draft, picked: opened.picked });
  // The page empties the runtime while its login is spent. What was chosen stays kept, or a second reload would bring another one.
  const lastRuntime = useRef(draft.runtime);
  if (draft.runtime !== '') lastRuntime.current = draft.runtime;
  const [refused, setRefused] = useState(false);
  const refusedNow = useRef(false);
  const [startedBefore, setStartedBefore] = useState<string | null>(null);
  const { prompt, title, folder, folderExact, ...chosen } = draft;

  // An interactive ferret may be started with no words at all: that start is kept too, or a reload would start a second one.
  const write = (sending = false): void => {
    if (over.current) return;
    if (!sending && prompt.trim() === '' && title.trim() === '') {
      dropForm(daemon, id);
      refusedNow.current = false;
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
      link: opened.link,
      chosen: { ...chosen, runtime: lastRuntime.current },
      ...(picked === null ? {} : { picked }),
      ...(latest.current.fileCount > 0 ? { files: latest.current.fileCount } : {}),
      ...(pending === undefined || keepableAttempt(pending) === undefined ? {} : { attempt: keepableAttempt(pending) }),
    });
    // Only a CHANGE is an update: the same answer at every key would draw the page once more per key.
    if (refusedNow.current !== !kept) {
      refusedNow.current = !kept;
      setRefused(!kept);
    }
  };

  const latest = useRef({ write, prompt, title, fileCount, onStartedBefore: options.onStartedBefore });
  latest.current = { write, prompt, title, fileCount, onStartedBefore: options.onStartedBefore };
  // The number of files is kept with the form: a reload then says they are gone, instead of dropping them without a word.
  const countSeen = useRef(fileCount);
  useEffect(() => {
    if (countSeen.current === fileCount) return;
    countSeen.current = fileCount;
    if (!over.current && (prompt.trim() !== '' || title.trim() !== '')) latest.current.write();
  }, [fileCount, prompt, title]);

  // Written at every change, not a moment later: a page that is loaded again gives no notice. A page that only opened
  // writes nothing: what it fills in by itself is no reason to file older words under this place.
  const touched = useRef(opened.again);
  useEffect(() => {
    const before = seen.current;
    if (before.draft === draft && before.picked === picked) return;
    // Compared with what was SEEN last, not with what was written last: a field the page filled in is filled from then on.
    seen.current = { draft, filled: stillFilled(before.filled, draft), picked };
    if (before.picked !== picked || changedByPerson(before.filled, draft)) touched.current = true;
    if (touched.current) latest.current.write();
  }, [draft, picked]);

  // Asked once, only after a reload that met an unconfirmed start: did that ferret start? No answer changes nothing.
  const before = opened.kept;
  useEffect(() => {
    const sent = before?.attempt;
    if (before === undefined || sent === undefined) return undefined;
    let live = true;
    void startedByAttempt(client, restoredAttempt(sent)).then(async ferret => {
      if (!live || over.current || ferret === undefined) return;
      // Pressed again meanwhile: that press answers by itself.
      if (attempt.current !== undefined && attempt.current.requestId !== sent.requestId) return;
      // The words are compared with what the start was SENT with (its digest), never with what was kept last: those may be the changed ones.
      // A start that carries no digest of its words counts as changed, so the words stay.
      const sentWith = restoredAttempt(sent).words;
      const now = await wordsDigest({ prompt: latest.current.prompt, title: latest.current.title });
      if (!live || over.current) return;
      attempt.current = undefined;
      setStartedBefore(ferret);
      // Words changed since are the next ferret's, and stay: the kept start is taken out at once and the form written.
      if (sentWith === undefined || now === undefined || now !== sentWith) latest.current.write();
      else {
        dropForm(daemon, before.id);
        latest.current.onStartedBefore();
      }
    });
    return () => {
      live = false;
    };
  }, [before, client, daemon]);

  return {
    formId: id,
    refused,
    startedBefore,
    sending: next => {
      attempt.current = next;
      latest.current.write(true);
    },
    refusedStart: () => {
      attempt.current = undefined;
      latest.current.write();
    },
    started: sent => {
      attempt.current = undefined;
      if (latest.current.prompt === sent.prompt && latest.current.title === sent.title) dropForm(daemon, id);
      else latest.current.write();
      over.current = true;
    },
  };
}
