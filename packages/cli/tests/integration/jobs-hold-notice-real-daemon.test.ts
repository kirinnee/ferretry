import { afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A "NO" TO STOPPING BACKGROUND JOBS STILL HOLDS, on a real daemon: the app of an older version wrote the whole section of `warden.yaml` when
 * one key of it was changed, so a "no" stands there that nobody chose. Logins no longer says a word about it (the one quiet line is gone, and so is
 * the hour that came with it): no item is raised, nothing is written into Logins' memory, and `warden.yaml` is never touched, over a restart too.
 * The Warden still reads the file: the effective setting stays `forceStopBackground: false`, so nothing is stopped.
 */

setDefaultTimeout(120_000);

const WARDEN = [
  'autoMove:',
  '  enabled: true # switched on in the app',
  '  when:',
  '    - rate_limited',
  '  targets: []',
  '  forceStopBackground: false',
  '  waitMinutes: 10',
  '  maxMovesPerHour: 1',
  '  minHeadroomPercent: 20',
  '',
].join('\n');
const login = 'harness: claude-code\nstore: ferretry\nallowAutoMove: true\n';

const LOGINS = { 'config/logins/home.yaml': login, 'config/logins/work.yaml': login };
let daemon: RealDaemon;
const open: RealDaemon[] = [];
const boot = async (files: Readonly<Record<string, string>>): Promise<void> => {
  daemon = await bootRealDaemon([], { ...LOGINS, ...files }, { restartable: true, workOn: true });
  open.push(daemon);
};
afterEach(async () => {
  for (const each of open.splice(0)) await each.dispose();
});

const titles = async (): Promise<readonly string[]> => {
  const read = await daemon.call('GET', '/v1/machine/agenda');
  expect(read.status, read.text).toBe(200);
  return [...read.text.matchAll(/"(?:title|subject)":"([^"]*)"/gu)].map(([, title]) => title ?? '');
};
/** What Logins remembers of the lines it said once: nothing about moves or jobs any more. */
const memory = async (): Promise<Record<string, number>> =>
  (
    JSON.parse(await readFile(join(daemon.home, 'state/logins/notices.json'), 'utf8').catch(() => '{"raised":{}}')) as {
      raised: Record<string, number>;
    }
  ).raised;
/** The setting the Warden reads for stopping jobs, as the daemon answers it. */
const stopsJobs = async (): Promise<boolean> => {
  const read = await daemon.call('GET', '/v1/warden/config');
  expect(read.status, read.text).toBe(200);
  return (JSON.parse(read.text) as { config: { autoMove: { forceStopBackground: boolean } } }).config.autoMove
    .forceStopBackground;
};
const MOVES_WORDS = /Ferrets may now move|Background jobs still hold a move|Background jobs no longer hold a move/u;

describe('a "no" to stopping background jobs that stands in the file of an older version', () => {
  it('still holds, over a restart too: no item comes, Logins remembers nothing about it, and the file is not touched', async () => {
    await boot({ 'config/warden.yaml': WARDEN });
    expect(await stopsJobs()).toBe(false);
    // Let the notices job run its pass: the line that used to say this once is gone.
    await Bun.sleep(3_000);
    expect(
      (await titles()).filter(title => MOVES_WORDS.test(title)),
      await daemon.warnings(),
    ).toEqual([]);
    expect(Object.keys(await memory()).filter(key => key.startsWith('moves:'))).toEqual([]);

    const restarted = await daemon.fy('owner', ['daemon', 'restart']);
    expect(restarted.code, restarted.err).toBe(0);
    await Bun.sleep(1_500);
    expect(await stopsJobs()).toBe(false);
    expect((await titles()).filter(title => MOVES_WORDS.test(title))).toEqual([]);
    expect(await readFile(join(daemon.home, 'config/warden.yaml'), 'utf8')).toBe(WARDEN);
  });
});

describe('a file that says nothing of background jobs', () => {
  it('has no item about it either and no memory of one, and the setting stays the one that stops them, over a restart too', async () => {
    await boot({});
    expect(await stopsJobs()).toBe(true);
    await Bun.sleep(3_000);
    expect(
      (await titles()).filter(title => MOVES_WORDS.test(title)),
      await daemon.warnings(),
    ).toEqual([]);
    expect(Object.keys(await memory()).filter(key => key.startsWith('moves:'))).toEqual([]);

    const restarted = await daemon.fy('owner', ['daemon', 'restart']);
    expect(restarted.code, restarted.err).toBe(0);
    await Bun.sleep(1_500);
    expect(await stopsJobs()).toBe(true);
    expect((await titles()).filter(title => MOVES_WORDS.test(title))).toEqual([]);
  });
});
