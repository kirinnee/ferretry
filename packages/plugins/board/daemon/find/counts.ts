/**
 * THE BOARD'S NUMBERS without its cards: the header's counts (stale, orphaned, active, closed hidden) and each lane's
 * count. A lane's count is one range of the lane index. The header's counts are activity facts, so they are derived
 * over the board's OPEN set, exactly as the board query always has: the open set is what the open-set index
 * (`tasks_open`) holds, bounded by the board's design (5,000 public open cards, PLAN §7) and not by its history. That
 * derivation is DAEMON-SIDE: the app never reads the open set. It is cached for {@link COUNTS_TTL_MS} per query and
 * board version, so a page that polls costs one derivation per window however many devices ask, and a write is
 * counted at once.
 */
import {
  type BoardCountsResponse,
  type BoardProjectId,
  BoardQuerySchema,
  type CountsQuery,
} from '../../contract/index.ts';
import type { BoardStore } from '../lib/board/index.ts';

/** How long a derived answer is served again (`BOARD_DERIVE_MS` in the app: the beat activity is re-read on). */
const COUNTS_TTL_MS = 30_000;

export interface CountsPorts {
  readonly store: Pick<BoardStore, 'laneCounts' | 'snoozedCounts' | 'droppedCounts' | 'version'>;
  /** The board query over the open set: the header's counts and the tasks that could not be read. */
  readonly header: (query: ReturnType<typeof BoardQuerySchema.parse>) => Promise<{
    readonly counts: BoardCountsResponse['counts'];
    readonly quarantined: BoardCountsResponse['quarantined'];
  }>;
  /** Every project with a board, when the query names none. */
  readonly projects: () => Promise<readonly BoardProjectId[]>;
  readonly nowMs: () => number;
}

export class CountsReader {
  private readonly cache = new Map<
    string,
    { readonly at: number; readonly version: number; readonly answer: BoardCountsResponse }
  >();

  constructor(private readonly ports: CountsPorts) {}

  async counts(query: CountsQuery): Promise<BoardCountsResponse> {
    const key = JSON.stringify(query);
    const now = this.ports.nowMs();
    // The counter first: an answer made at an older version is made again (a write shows at once), and one made before
    // the rows were read can only be older than them, never newer.
    const version = await this.ports.store.version();
    const cached = this.cache.get(key);
    if (cached !== undefined && cached.version === version && now - cached.at < COUNTS_TTL_MS) return cached.answer;
    const header = await this.ports.header(
      BoardQuerySchema.parse({
        ...(query.project === undefined ? {} : { project: query.project }),
        ...(query.ferret === undefined ? {} : { ferret: query.ferret }),
        ...(query.kind === undefined ? {} : { kind: query.kind }),
        ...(query.prState === undefined ? {} : { prState: query.prState }),
        ...(query.activity === undefined ? {} : { activity: query.activity }),
        ...(query.visibility === undefined ? {} : { visibility: query.visibility }),
        state: query.state,
        limit: 1,
      }),
    );
    const projects = query.project === undefined ? await this.ports.projects() : [query.project];
    const lanes: Record<string, Record<string, number>> = {};
    const snoozed: Record<string, Record<string, number>> = {};
    const dropped: Record<string, Record<string, number>> = {};
    for (const project of projects) {
      lanes[project] = { ...(await this.ports.store.laneCounts(project)) };
      snoozed[project] = { ...(await this.ports.store.snoozedCounts(project, now)) };
      dropped[project] = { ...(await this.ports.store.droppedCounts(project)) };
    }
    const answer: BoardCountsResponse = {
      counts: header.counts,
      lanes,
      snoozed,
      dropped,
      version,
      quarantined: [...header.quarantined],
    };
    // Bounded by the number of distinct queries a person's filters make; a stale entry is replaced, never kept.
    if (this.cache.size >= 64) this.cache.clear();
    this.cache.set(key, { at: now, version, answer });
    return answer;
  }
}
