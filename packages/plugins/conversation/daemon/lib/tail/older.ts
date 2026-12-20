/**
 * SCROLL BACK, the chat's side: the rows before the ones the chat holds, and one whole record, both read from the Tail's log
 * through Ferrets' port. Pure over what it is given: the port's two reads and what the window holds. A row is the same row the
 * live source gives (`rowOf`), so a row read from the log and a row read from the window look alike.
 *
 * A page is cut to a byte budget from its NEWEST side; the rows cut are the next page's, because the cursor is the version of the
 * oldest row given. So a cut never loses a row, and a cursor never moves past one it did not give.
 */
import type {
  TailBefore,
  TailOlderFailure,
  TailOlderResult,
  TailPageView,
  TailRecordView,
  TailVersion,
} from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { type ConversationRow, pageOf } from './rows.ts';

/** The most a page of rows weighs as JSON: a share of what one frame carries once masked and escaped again. */
export const OLDER_PAGE_BYTES = 192 * 1024;

export interface OlderDeps {
  readonly page: (
    ferret: string,
    before: TailBefore | undefined,
    max: number,
  ) => Promise<TailOlderResult<TailPageView>>;
  readonly record: (ferret: string, recordId: string) => Promise<TailOlderResult<TailRecordView>>;
}

export type OlderResult<T> = TailOlderResult<T>;

export interface OlderRows {
  /** Oldest first. */
  readonly rows: readonly ConversationRow[];
  /** The version of the oldest row given, `epoch.seq`: what the next, older page asks for. `null`: there is no row. */
  readonly next: string | null;
  readonly below: TailPageView['below'];
  readonly head: TailVersion | null;
}

export interface OlderQuery {
  /** A log version. */
  readonly before?: TailVersion;
  /** A record id the LOG looks up (a row the window let go of long ago still works): the page ends at it. */
  readonly beforeId?: string;
  readonly max: number;
}

const UNKNOWN_ROW: TailOlderFailure = {
  ok: false,
  why: 'unknown-row',
  sentence: 'The conversation log does not hold that row.',
};

export async function olderOf(deps: OlderDeps, ferret: string, query: OlderQuery): Promise<OlderResult<OlderRows>> {
  const before = query.beforeId === undefined ? query.before : { recordId: query.beforeId };
  const answer = await deps.page(ferret, before, query.max);
  if (!answer.ok) return answer;
  const { records, below, head } = answer.value;
  const { rows, whole } = pageOf(records, OLDER_PAGE_BYTES);
  const oldest = records.find(record => record.recordId === rows[0]?.id)?.version;
  return {
    ok: true,
    value: {
      rows,
      next: oldest === undefined ? null : `${oldest.epoch}.${oldest.seq}`,
      below: whole ? below : 'more',
      head,
    },
  };
}

export interface WholeRow {
  readonly row: { readonly [key: string]: JsonValue };
  /** The stored words are a cut one of an original this long (the harness's own file is never read for the rest). */
  readonly shortened?: { readonly length: number };
}

/** One record with ALL its stored words: no bound of the row's, since the person asked for exactly this one. */
export async function wholeOf(deps: OlderDeps, ferret: string, recordId: string): Promise<OlderResult<WholeRow>> {
  const answer = await deps.record(ferret, recordId);
  if (!answer.ok) return answer;
  const { record, shortened } = answer.value;
  if (record === undefined || record === null) return UNKNOWN_ROW;
  return {
    ok: true,
    value: {
      row: {
        id: record.recordId,
        kind: record.kind,
        ...(record.text === undefined ? {} : { text: record.text }),
        ...(record.tool === undefined ? {} : { tool: { name: record.tool.name, id: record.tool.id } }),
        ...(record.at === undefined ? {} : { at: record.at }),
      },
      ...(shortened === undefined ? {} : { shortened }),
    },
  };
}
