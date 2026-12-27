import { isRecord } from './shared/is-record.ts';

/**
 * `ferrets.file-reader`, the second hook Ferrets PROVIDES itself: the viewer that draws one file of a PROJECT's folder, the
 * way a ferret's file view draws one of its own. Projects asks for it and hands it the project, the path and what to do with
 * a marked range; Ferrets reads the file through the route Projects owns and draws it with its own viewer, so there is one
 * viewer and no second one in Projects. It is READ ONLY: it gets an answer and never a way to save, and it knows nothing of a
 * ferret (no Edit, no "open in the ferret", no version).
 *
 * `render` returns what a React tree can hold (typed `unknown` here: this is a contract and holds no framework type); the
 * caller draws it. With no provider, two, or one that is not Ferrets, the caller says that files cannot be opened here and
 * reads nothing itself.
 */
export const FERRETS_FILE_READER_HOOK = 'ferrets.file-reader' as const;

/** The lines to show marked: 1-based, `endLine` inclusive (the viewer decides whether it can draw them). */
export interface FerretsFileReaderSelection {
  readonly line: number;
  readonly endLine?: number;
}

/** What the person is looking at, for a caller that wants to ask about it: the path and the text marked or selected (empty when none). */
export interface FerretsFileAbout {
  readonly path: string;
  readonly text: string;
  readonly selection?: FerretsFileReaderSelection;
}

export interface FerretsFileReaderProps {
  readonly projectId: string;
  /** Relative to the project's folder. */
  readonly path: string;
  /** The marked lines, when the address names some. */
  readonly selection?: FerretsFileReaderSelection;
  /** The person marked other lines (or cleared the mark with `undefined`): the caller writes it into the address. */
  readonly onSelect: (selection: FerretsFileReaderSelection | undefined) => void;
  /** Drawn in the viewer's bar: given a reader of what is marked or selected right now. */
  readonly renderAsk?: (about: () => FerretsFileAbout) => unknown;
}

export interface FerretsFileReader {
  readonly render: (props: FerretsFileReaderProps) => unknown;
}

export const isFerretsFileReader = (value: unknown): value is FerretsFileReader =>
  isRecord(value) && typeof value.render === 'function';

export default { name: FERRETS_FILE_READER_HOOK, narrow: isFerretsFileReader } as const;
