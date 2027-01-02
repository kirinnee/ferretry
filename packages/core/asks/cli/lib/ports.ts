import type {
  AgendaActionRequest,
  AgendaListSnapshot,
  AgendaReadItem,
  AskDocument,
  AskDocumentRead,
} from '@ferretry/core-asks/contract';
import type { OpenItems } from '../../contract/v2/open-items.ts';

/**
 * Presentation port for the agenda commands. Failures travel as thrown errors; the verb table turns those into stderr
 * and a non-zero exit code.
 */
export interface IAgendaOutput {
  success(message: string): void;
  /** A line for stderr: said to whoever runs the command, never mixed into its output. */
  diagnostic(message: string): void;
}

/** The daemon calls the agenda commands need; the controller never sees a route key or a status code. */
export interface IAgendaGateway {
  /** Read the target ferret's board, active items and resolutions together. */
  snapshot(ferretId: string): Promise<AgendaListSnapshot>;
  /** The complete document of a listed entry that came as a header only. */
  readItem(ferretId: string, id: string): Promise<AgendaReadItem>;
  /** Raise, resolve or dismiss an item and return the board as the daemon left it. */
  apply(ferretId: string, request: AgendaActionRequest): Promise<AgendaListSnapshot>;
  /** What stands open for the owner on the ferret's agenda now; nothing when it cannot be told (the machine's own agenda, an older daemon). */
  openCount(ferretId: string): Promise<OpenCount | undefined>;
  /** Every open item of the ferret, whether it names a topic or none: the rows the app lists in its chat. Nothing when they could not be read. */
  openItems(ferretId: string): Promise<OpenItems | undefined>;
  /** The item as the one document its raiser or the owner edits (`show --yaml`). */
  readDocument(ferretId: string, id: string): Promise<AskDocumentRead>;
  /** Replaces the open item with the document, once; `changed` is false for a document that says what the item already says. */
  putDocument(ferretId: string, id: string, document: AskDocument): Promise<DocumentPutResult>;
}

/** The items that stand open for the owner, and the ones they put off. */
export interface OpenCount {
  readonly open: number;
  readonly putOff: number;
}

/** What a patch answers: the item's etag after it, whether anything was written, and the writing-lint warnings a ferret's patch carries. */
export interface DocumentPutResult {
  readonly etag: string;
  readonly changed: boolean;
  readonly warnings?: readonly string[];
}

/** Reads the file a flag names (`--json-file`, `--body-file`, `--tab-file`, `patch --file`); `-` is standard input. */
export interface IAgendaBriefInput {
  read(path: string): Promise<string>;
}
