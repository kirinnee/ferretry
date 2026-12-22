/** The agenda registers its search index job to run once after start, so marks left from before a restart are taken with no write and no search. */
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { asksHalf } from '../../../support/daemon/asks-half.ts';

/**
 * Runs one of the half's start jobs in a home of its own, stops the half, and says whether the index names the version it was made
 * under (the index job ran). The file is read from outside, so the read starts nothing, and only once the half is STOPPED: a second
 * connection beside a worker that is opening the file locks it out ("database is locked"), and the index job's own retry waits on a
 * clock this test never moves.
 */
const builtAfter = async (id: string): Promise<boolean> => {
  const half = await asksHalf();
  try {
    const job = half.jobs.find(candidate => candidate.id === id);
    expect(job?.schedule).toEqual({ onceAfterStart: true });
    await job?.run(new AbortController().signal);
    // Waits for the index job in flight, if one is.
    await half.stop();
    const db = new Database(half.databasePath(), { readonly: true });
    try {
      return (db.query('SELECT count(*) AS n FROM asks_fts_state').get() as { n: number }).n > 0;
    } finally {
      db.close();
    }
  } finally {
    await half.close();
  }
};

test('the agenda registers a search index job that runs once after start and builds the index with no search', async () => {
  // Another start job opens and reads the same file: the index is not built by that.
  expect(await builtAfter('asks-sync-summary')).toBe(false);
  expect(await builtAfter('asks-search-index')).toBe(true);
});
