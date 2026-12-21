/**
 * THE PROJECT-WIDE HISTORY'S READER (E20b): a page of what happened to tasks across a project, newest first, and the cursor of
 * the page after it. The cursor is opaque to a client and bound to the listing that issued it (the project and the topic), so a
 * cursor from another listing is refused instead of silently paging the wrong rows.
 *
 * What it reads is the store's: public, unarchived tasks and structural events only (`adapters/store/project-history.ts`). A
 * ferret caller sees what the board's Find already shows it: the route is the same grant, and this read answers the same to
 * everyone (the Find scopes a ferret caller by nothing but the query).
 */
import { z } from 'zod';
import {
  describeTaskEvent,
  type ProjectHistoryPage,
  type ProjectHistoryQuery,
  TASK_ID_PATTERN,
} from '../../contract/index.ts';
import type { ProjectHistoryKey, ProjectHistoryRows, ProjectHistoryScope } from '../adapters/store/project-history.ts';
import { BoardError } from '../lib/board/index.ts';

/** The reading side of the listing: the store gives the page after a key. */
export interface ProjectHistoryPorts {
  readonly read: (
    scope: ProjectHistoryScope,
    after: ProjectHistoryKey | undefined,
    limit: number,
  ) => Promise<ProjectHistoryRows>;
}

const KeySchema = z.strictObject({
  at: z.string().min(1),
  task: z.string().regex(TASK_ID_PATTERN),
  seq: z.number().int().min(0),
});
const CursorSchema = z.strictObject({ s: z.string(), k: KeySchema });

const REFUSED = 'the cursor is not one this listing issued; start from the first page';

/** What makes two listings the same: the scope. */
const signatureOf = (query: Pick<ProjectHistoryQuery, 'project' | 'topic'>): string =>
  `${query.project ?? ''}|${query.topic ?? ''}`;

const toText = (bytes: string): string => btoa(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const fromText = (text: string): string => atob(text.replaceAll('-', '+').replaceAll('_', '/'));
const utf8 = (text: string): string => String.fromCharCode(...new TextEncoder().encode(text));
const unutf8 = (bytes: string): string => new TextDecoder().decode(Uint8Array.from(bytes, char => char.charCodeAt(0)));

/** The cursor of the page that starts after `key`. */
export const encodeHistoryCursor = (
  query: Pick<ProjectHistoryQuery, 'project' | 'topic'>,
  key: ProjectHistoryKey,
): string => toText(utf8(JSON.stringify({ s: signatureOf(query), k: key })));

/** The key a cursor names, or `undefined` for no cursor. A cursor for another listing, or none we issued, is the caller's mistake. */
export const decodeHistoryCursor = (
  query: Pick<ProjectHistoryQuery, 'project' | 'topic'>,
  text: string | undefined,
): ProjectHistoryKey | undefined => {
  if (text === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(unutf8(fromText(text)));
  } catch {
    throw new BoardError('invalid', REFUSED);
  }
  const parsed = CursorSchema.safeParse(raw);
  if (!parsed.success || parsed.data.s !== signatureOf(query)) throw new BoardError('invalid', REFUSED);
  return parsed.data.k;
};

export class ProjectHistoryReader {
  constructor(private readonly ports: ProjectHistoryPorts) {}

  /** One page of the listing: the newest entries after the cursor, and where the page after them starts. */
  async page(query: ProjectHistoryQuery): Promise<ProjectHistoryPage> {
    const after = decodeHistoryCursor(query, query.before);
    const scope: ProjectHistoryScope = {
      ...(query.project === undefined ? {} : { project: query.project }),
      ...(query.topic === undefined ? {} : { topic: query.topic }),
    };
    const { entries, more } = await this.ports.read(scope, after, query.limit);
    const last = entries.at(-1);
    return {
      v: 1,
      // A lane or a ferret reads by its id: a list across projects has no one lane set to name them by.
      entries: entries.map(({ seq: _seq, ...entry }) => ({
        ...entry,
        text: describeTaskEvent(
          entry.event,
          id => id,
          id => id,
        ),
      })),
      next:
        more && last !== undefined ? encodeHistoryCursor(query, { at: last.at, task: last.task, seq: last.seq }) : null,
    };
  }
}
