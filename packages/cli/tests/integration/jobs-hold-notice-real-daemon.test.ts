import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE ONE QUIET LINE ABOUT JOBS THAT HOLD A MOVE, on a real daemon: the app of an older version wrote the whole section of `warden.yaml` when
 * one key of it was changed, so a "no" stands there that nobody chose. Two plugins meet for it: Logins says the line, the Warden knows the file.
 * It is said once, not again after a restart, and the file stays as it is.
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
const TITLE = 'Background jobs still hold a move';

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [],
    { 'config/warden.yaml': WARDEN, 'config/logins/home.yaml': login, 'config/logins/work.yaml': login },
    { restartable: true, workOn: true },
  );
});
afterAll(async () => await daemon?.dispose());

const titles = async (): Promise<readonly string[]> => {
  const read = await daemon.call('GET', '/v1/machine/agenda');
  expect(read.status, read.text).toBe(200);
  return [...read.text.matchAll(/"(?:title|subject)":"([^"]*)"/gu)].map(([, title]) => title ?? '');
};
const memory = async (): Promise<Record<string, number>> =>
  (
    JSON.parse(await readFile(join(daemon.home, 'state/logins/notices.json'), 'utf8').catch(() => '{"raised":{}}')) as {
      raised: Record<string, number>;
    }
  ).raised;

describe('a "no" to stopping background jobs that stands in the file of an older version', () => {
  it('is told to the owner once, and not again after a restart; the file is not touched', async () => {
    for (const until = Date.now() + 20_000; Date.now() < until && (await memory())['moves:jobs'] === undefined; )
      await Bun.sleep(100);
    // The logins were all answered for, so the line about them is not said.
    expect(Object.keys(await memory())).toEqual(['moves:jobs']);
    expect(await titles(), await daemon.warnings()).toEqual([TITLE]);

    const restarted = await daemon.fy('owner', ['daemon', 'restart']);
    expect(restarted.code, restarted.err).toBe(0);
    await Bun.sleep(1_500);
    expect(await titles()).toEqual([TITLE]);
    expect(await readFile(join(daemon.home, 'config/warden.yaml'), 'utf8')).toBe(WARDEN);
  });
});
