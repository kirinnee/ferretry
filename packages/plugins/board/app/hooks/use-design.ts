/**
 * A TASK'S DESIGN AS THIS SCREEN READS IT. `useDesign` reads which version counts, and reads it again whenever the task moved (as the spec's
 * yes is read, `use-spec-state.ts`); while it reads, the last answer stays. A design that cannot be read is `failed` with its sentence, never
 * "no design", and holds the `last` one that was read: a later read that fails takes no page from under the reader. `useDesignPages` brings the texts of one version: the open page first, then the others two at a time, each kept by its checksum
 * for as long as the screen is open, so a new version costs only the pages that are new in it.
 *
 * WHAT THIS DEVICE READ BEFORE STANDS FIRST (`early`), so a design opened again is there at the press. It is for reading alone: no yes is taken on
 * it, and when the machine names a newer version that one takes its place at once, as it would have been the first on the screen.
 */
import { isOver } from '@ferretry/app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DesignView, TaskView } from '../../contract/index.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';
import type { WorkDocumentPage } from '../views/detail/work-document.tsx';

const sentenceOf = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

export type DesignRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'none' }
  /** `early`: as this device read it before; the machine has not answered yet. */
  | { readonly kind: 'here'; readonly design: DesignView; readonly early?: true }
  | { readonly kind: 'failed'; readonly why: string; readonly last?: DesignView };

/** The design to show: the one read now, or the last one before a read that failed. */
export const designIn = (read: DesignRead): DesignView | null =>
  read.kind === 'here' ? read.design : read.kind === 'failed' ? (read.last ?? null) : null;

export const useDesign = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  task: Pick<TaskView, 'id' | 'history' | 'lastTouchedAt'>,
  /** Anything that must read the answer again though the task did not move (an item's stamp, a refused yes, Try again). */
  again = '',
): DesignRead => {
  const [read, setRead] = useState<DesignRead>({ kind: 'reading' });
  const stamp = `${String(task.history.length)}:${task.lastTouchedAt ?? ''}`;
  /** It was asked before: this time something changed. */
  const asked = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` is what moves when the task does
  useEffect(() => {
    let live = true;
    let refused = false;
    const say = (next: DesignRead): void => {
      if (live) setRead(next);
    };
    const failed = (reason: unknown): void => {
      if (!live) return;
      const why = sentenceOf(reason);
      // A device that may not read it any more does not go on showing it either.
      refused = isOver(reason);
      setRead(before => {
        const last = refused ? null : designIn(before);
        return last?.task === task.id ? { kind: 'failed', why, last } : { kind: 'failed', why };
      });
    };
    const anew = asked.current;
    asked.current = true;
    if (!anew)
      void store.peekDesign(machine, task.id).then(
        design => {
          if (!live || design === null || refused) return;
          setRead(before => {
            if (before.kind === 'reading') return { kind: 'here', design, early: true };
            // The machine could not be reached before this was read here: it stands beside the reason.
            return before.kind === 'failed' && before.last === undefined ? { ...before, last: design } : before;
          });
        },
        () => undefined,
      );
    store
      .designOf(machine, task.id, undefined, anew)
      .then(design => say(design === null ? { kind: 'none' } : { kind: 'here', design }), failed);
    return () => {
      live = false;
    };
  }, [store, machine, task.id, stamp, again]);
  return read;
};

/** How many pages are fetched at once behind the open one. */
const BEHIND = 2;

/** A page's text, or why it could not be read. */
type PartRead = { readonly text: string } | { readonly why: string };

export interface DesignPages {
  /** In the order of reading; one that is not here yet has no text, one that could not be read says why. */
  readonly pages: readonly (WorkDocumentPage & { readonly failed?: string })[];
  /** Asks for the pages that could not be read once more. */
  readonly retry: () => void;
}

export const useDesignPages = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  /** The version on screen. */
  design: DesignView,
  /** The open page's id; undefined: the first. */
  open: string | undefined,
): DesignPages => {
  const [parts, setParts] = useState<ReadonlyMap<string, PartRead>>(new Map());
  const asked = useRef(new Set<string>());
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const { task, pages } = design;
  useEffect(() => {
    const fetchPart = (sha: string): void => {
      asked.current.add(sha);
      const done = (part: PartRead): void => {
        if (gone.current) return;
        asked.current.delete(sha);
        setParts(before => new Map(before).set(sha, part));
      };
      store.designPart(machine, task, sha).then(
        part => done(part.kind === 'page' ? { text: part.text } : { why: 'it is a picture, not a page' }),
        reason => done({ why: sentenceOf(reason) }),
      );
    };
    const wanted = (sha: string): boolean => !parts.has(sha) && !asked.current.has(sha);
    const first = pages.find(page => page.id === open) ?? pages[0];
    // The page a person waits for never waits for the ones behind it.
    if (first !== undefined && wanted(first.sha)) fetchPart(first.sha);
    if (first === undefined || !parts.has(first.sha)) return;
    for (const page of pages) if (asked.current.size < BEHIND && wanted(page.sha)) fetchPart(page.sha);
  }, [store, machine, task, pages, open, parts]);
  const retry = useCallback(
    (): void => setParts(before => new Map([...before].filter(([, part]) => 'text' in part))),
    [],
  );
  return useMemo(
    () => ({
      pages: pages.map(({ id, title, group, sha }) => {
        const part = parts.get(sha);
        return {
          id,
          title,
          ...(group === undefined ? {} : { group }),
          ...(part === undefined ? {} : 'text' in part ? { markdown: part.text } : { failed: part.why }),
        };
      }),
      retry,
    }),
    [pages, parts, retry],
  );
};
