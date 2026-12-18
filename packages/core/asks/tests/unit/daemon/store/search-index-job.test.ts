/** The agenda registers its search index job to run once after start, so marks left from before a restart are taken with no write and no search. */
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { asksHalf } from '../../../support/daemon/asks-half.ts';

/** True once the index says what version it was made under (the job ran): read from outside, so nothing here starts the job. */
const built = (path: string): boolean => {
  try {
    const db = new Database(path, { readonly: true });
    try {
      return ((db.query('SELECT count(*) AS n FROM asks_fts_state').get() as { n: number }).n ?? 0) > 0;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
};

test('the agenda registers a search index job that runs once after start and builds the index with no search', async () => {
  const half = await asksHalf();
  try {
    const job = half.jobs.find(candidate => candidate.id === 'asks-search-index');
    expect(job?.schedule).toEqual({ onceAfterStart: true });
    expect(built(half.databasePath())).toBe(false);

    await job?.run(new AbortController().signal);

    for (let tries = 0; tries < 200 && !built(half.databasePath()); tries += 1) await Bun.sleep(25);
    expect(built(half.databasePath())).toBe(true);
  } finally {
    await half.close();
  }
});
