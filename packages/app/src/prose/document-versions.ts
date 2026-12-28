/**
 * WHAT CHANGED SINCE THE REWRITE (Work wiring E20b). A topic and an item are written WHOLE, so what changed is the current document
 * against the PREVIOUS STORED version of the same object, which the daemon keeps (`GET …/previous`): no per-device "last read", no
 * receipt. Which parts differ is the caller's rule; this file only makes sure the two documents are one pair.
 *
 * A pair is one pair: the previous version names the version it precedes (`of`), and when that is not the document just read (it was
 * rewritten between the two reads) both are read once more, then the reader is told it moved.
 */

/** One part of the document that differs; a side that is missing was not there in that version. */
export interface DocumentChange {
  readonly key: string;
  readonly label: string;
  readonly before?: string | undefined;
  readonly after?: string | undefined;
  /** A sentence that stands alone: one plain line, no title, no before and no after. */
  readonly plain?: true;
}

/** What the last rewrite changed, and when the version it replaced was written. */
export interface DocumentChanges {
  readonly at: string;
  readonly changes: readonly DocumentChange[];
}

/** An object that keeps the version its last rewrite replaced: the two reads, and which parts of two documents differ. */
export interface DocumentVersions<Document> {
  readonly current: () => Promise<{
    readonly etag: string;
    /** The version before this one; none for an object that was written once. */
    readonly previous?: { readonly at: string } | undefined;
    readonly document: Document;
  }>;
  readonly previous: () => Promise<{ readonly of: string; readonly at: string; readonly document: Document }>;
  readonly changes: (before: Document, after: Document) => readonly DocumentChange[];
}

/** What the "What changed" control reads, whatever kind of document it is. */
export interface ChangeReads {
  /** Whether there is a version before this one, and when it was written. */
  readonly previous: () => Promise<{ readonly at: string } | undefined>;
  /** The changes of the last rewrite as one consistent pair of reads (`undefined`: nothing earlier to compare with). */
  readonly changes: () => Promise<DocumentChanges | undefined>;
}

export const changeReads = <Document>(versions: DocumentVersions<Document>): ChangeReads => {
  const pair = async (): Promise<DocumentChanges | 'moved' | 'none'> => {
    const current = await versions.current();
    if (current.previous === undefined) return 'none';
    const previous = await versions.previous();
    return previous.of === current.etag
      ? { at: previous.at, changes: versions.changes(previous.document, current.document) }
      : 'moved';
  };
  return {
    previous: async () => {
      const { previous } = await versions.current();
      return previous === undefined ? undefined : { at: previous.at };
    },
    changes: async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const read = await pair();
        if (read === 'none') return undefined;
        if (read !== 'moved') return read;
      }
      throw new Error('It was rewritten while it was read. Try again.');
    },
  };
};
