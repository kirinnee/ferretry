/**
 * WHAT IS NEW FOR THIS READER IN A DESIGN: a page never read to its end is new, one that was read with another text is changed. What was read
 * is held as it was when the version came on screen, so the lines beside a changed part stay while the reader is on it; the mark in the list
 * goes once the page was read and left. The computer keeps it (`POST …/design/read`), so a phone knows what was read at the desk. When that
 * cannot be said, the page only stays new: nothing is lost and nobody is told.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DesignPage, DesignRead, DesignView } from '../../contract/index.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';

export interface PageReads {
  /** What the list says beside a page. */
  readonly markOf: (page: string) => 'new' | 'changed' | undefined;
  /** The open page as it was last read, once it is here; absent for a page that did not change. */
  readonly was: { readonly text: string; readonly at: string } | undefined;
  /** The pages of this version whose text was not read to its end, in the order of reading. */
  readonly unread: readonly DesignPage[];
  /** The end of a page's text was on the screen. */
  readonly onEnd: (page: string) => void;
}

export const usePageReads = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  /** The version on screen. */
  design: DesignView,
  /** The open page's id. */
  open: string | undefined,
  /** The design is as this device read it before: what was read elsewhere since is not in it yet. */
  early = false,
): PageReads => {
  const [held, setHeld] = useState(design);
  const [wasEarly, setWasEarly] = useState(early);
  if (wasEarly && !early) {
    setWasEarly(false);
    setHeld(design);
  }
  /** What was read on this screen, which the version that came meanwhile does not know. */
  const [own, setOwn] = useState<ReadonlyMap<string, DesignRead>>(new Map());
  // Another version on screen: what is new is said against what was read until now.
  if (held.version !== design.version)
    setHeld({ ...design, reads: [...design.reads.filter(read => !own.has(read.page)), ...own.values()] });
  const { reads } = held.version === design.version ? held : design;
  const { task, pages } = design;
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const [old, setOld] = useState<ReadonlyMap<string, string>>(new Map());
  const sent = useRef(new Set<string>());
  const last = useMemo(() => new Map(reads.map(read => [read.page, read])), [reads]);
  const shaOf = useMemo(() => new Map(pages.map(page => [page.id, page.sha])), [pages]);
  const changed = useCallback(
    (page: string): DesignRead | undefined => {
      const read = last.get(page);
      return read === undefined || read.sha === shaOf.get(page) ? undefined : read;
    },
    [last, shaOf],
  );
  // "New" is a page the version before did not have. That version is asked for only when a page nobody read could be one.
  const { version } = design;
  const asks = version > 1 && last.size > 0 && pages.some(page => !last.has(page.id));
  const [earlier, setEarlier] = useState<{ readonly of: string; readonly pages: ReadonlySet<string> } | null>(null);
  const of = `${task}:${String(version)}`;
  useEffect(() => {
    if (!asks) return;
    let live = true;
    store.designOf(machine, task, version - 1).then(
      view => {
        if (live && view !== null) setEarlier({ of, pages: new Set(view.pages.map(page => page.id)) });
      },
      // Not known, so it is not said; the count of the pages still names each one that was not read.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [store, machine, task, version, asks, of]);
  const markOf = useCallback(
    (page: string): 'new' | 'changed' | undefined => {
      const sha = shaOf.get(page);
      // Nothing was ever read: there is nothing it could have changed since.
      if (sha === undefined || last.size === 0 || (done.has(sha) && page !== open)) return undefined;
      if (!last.has(page)) return earlier?.of === of && !earlier.pages.has(page) ? 'new' : undefined;
      return changed(page) === undefined ? undefined : 'changed';
    },
    [last, shaOf, done, open, changed, earlier, of],
  );
  const before = open === undefined ? undefined : changed(open);
  const wanted = before?.sha;
  useEffect(() => {
    if (wanted === undefined || old.has(wanted)) return;
    let live = true;
    store.designPart(machine, task, wanted).then(
      part => {
        if (live && part.kind === 'page') setOld(texts => new Map(texts).set(wanted, part.text));
      },
      // Without the old text the page is simply read as it is; the list still says that it changed.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [store, machine, task, wanted, old]);
  const text = wanted === undefined ? undefined : old.get(wanted);
  const at = before?.at;
  const onEnd = useCallback(
    (page: string): void => {
      const sha = shaOf.get(page);
      if (sha === undefined || sent.current.has(sha) || last.get(page)?.sha === sha) return;
      sent.current.add(sha);
      store.readDesignPage(machine, task, page, sha).then(
        () => {
          setDone(ids => new Set(ids).add(sha));
          setOwn(reads => new Map(reads).set(page, { page, sha, at: new Date().toISOString() }));
        },
        () => sent.current.delete(sha),
      );
    },
    [store, machine, task, shaOf, last],
  );
  const was = useMemo(() => (text === undefined || at === undefined ? undefined : { text, at }), [text, at]);
  const unread = pages.filter(page => last.get(page.id)?.sha !== page.sha && !done.has(page.sha));
  return { markOf, was, unread, onEnd };
};
