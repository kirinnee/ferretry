/**
 * WHAT AN OLDER BUILD LEFT: a question of one ferret joined into an item of ANOTHER ferret, so that the owner was asked once. No command makes it any more (an
 * item belongs to its ferret), and what is stored so is still read. The owner's own join writes the same rows; only the fact and the mark say who joined it and
 * that it stands, so those two are written here as that build wrote them.
 */
import { expect } from 'bun:test';
import type { AskId } from '../../../contract/v2/index.ts';
import type { AsksStore } from '../../../daemon/adapters/store/asks-store.ts';
import type { TopicsService } from '../../../daemon/lib/topics/service.ts';

export interface JoinedThen {
  /** The question that was given up, and the item it stands with. */
  readonly mine: string;
  readonly theirs: string;
  /** The ferret that joined it, and how it is called. */
  readonly by: string;
  readonly byName: string;
  readonly why?: string;
  /** It asked nothing and waited for a Got it. */
  readonly tells?: boolean;
  /** `false`: an ordinary join without the owner's answer for both (the item of a ferret that was gone). */
  readonly stands?: boolean;
}

export async function joinedByAnOlderBuild(topics: TopicsService, store: AsksStore, joined: JoinedThen): Promise<void> {
  const { mine, theirs, by, byName, why = 'the same question' } = joined;
  const done = await topics.joinItems('host', theirs as AskId, { from: [mine as AskId], why, same: true });
  expect(done).toMatchObject({ joined: [mine], open: [], tabs: 1 });
  const [from, into] = [Number(mine.slice(1)), Number(theirs.slice(1))];
  const heard = await store.one<{ n: number }>({
    sql: 'SELECT coalesce(max(seq), 0) AS n FROM ask_acts WHERE ask_id = ?',
    params: [into],
  });
  const stands = { heard: heard?.n ?? 0, ...(joined.tells === true ? { tells: true } : {}) };
  const written = await store.commit({
    request: { caller: 'an older build', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [
      {
        sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.by', ?, '$.tidy.byName', ?)
              WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
        params: [by, byName, from, from],
        expectChanges: 1,
      },
      ...(joined.stands === false
        ? []
        : [
            {
              sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands', json(?))
                    WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
              params: [JSON.stringify(stands), from, from],
              expectChanges: 1,
            },
            {
              sql: "UPDATE ask_objects SET verify_pending = verify_pending || '+stands' WHERE ask_id = ?",
              params: [from],
              expectChanges: 1,
            },
          ]),
    ],
    changes: [],
  });
  expect(written).toMatchObject({ ok: true });
}
