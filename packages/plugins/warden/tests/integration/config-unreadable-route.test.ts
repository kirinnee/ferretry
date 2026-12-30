/**
 * THE WARDEN'S SETTINGS ANSWER SAYS WHEN `warden.yaml` CANNOT BE READ, over a real `fyd` and the real route (`GET /v1/warden/config`):
 * a file that does not check with no good older copy in effect answers `unreadable: true` (and the machine's own fail-closed numbers);
 * a good copy in effect, with the file broken afterwards, answers NO `unreadable` key and the owner's own limits. The setup page reads that
 * word to decide whether the cards show the owner's limits or the usual ones. Made-up values only.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { bootRealDaemon, type RealDaemon } from '../../../../cli/tests/integration/support/real-daemon.ts';

/** A key `warden.yaml` does not know: the schema is strict, so the file does not check. */
const UNKNOWN_KEY = 'autoMove:\n  aKeyOfALaterRelease: 1\n';
const FILE = 'config/warden.yaml';

interface Answer {
  readonly config: { readonly caps: { readonly jevUsdPerDay: number } };
  readonly unreadable?: true;
}
const config = async (daemon: RealDaemon): Promise<Answer> => {
  const reply = await daemon.call('GET', '/v1/warden/config');
  expect(reply.status).toBe(200);
  return JSON.parse(reply.text) as Answer;
};

describe('GET /v1/warden/config over a real daemon', () => {
  let none: RealDaemon;
  let kept: RealDaemon;
  beforeAll(async () => {
    none = await bootRealDaemon([], { [FILE]: UNKNOWN_KEY });
    kept = await bootRealDaemon([], {});
  }, 180_000);
  afterAll(async () => {
    await none.dispose();
    await kept.dispose();
  }, 120_000);

  test('a file that does not check, with no older copy: unreadable, and the fail-closed one cent', async () => {
    const answer = await config(none);
    expect(answer.unreadable).toBe(true);
    expect(answer.config.caps.jevUsdPerDay).toBe(0.01);
  }, 120_000);

  test('a good copy in effect, the file broken afterwards: no unreadable key, the owner’s own limit', async () => {
    const set = await kept.call('PATCH', '/v1/warden/config', { caps: { jevUsdPerDay: 0.25 } });
    expect(set.status).toBe(200);
    await writeFile(`${kept.home}/${FILE}`, UNKNOWN_KEY);
    // The kernel reloads the file on its own: wait until it has seen the broken one.
    const deadline = Date.now() + 30_000;
    let state = '';
    while (Date.now() < deadline && state !== 'invalid') {
      const read = await kept.call('GET', '/v1/config/file?path=warden.yaml');
      state = (JSON.parse(read.text) as { state?: string }).state ?? '';
      if (state !== 'invalid') await new Promise(resolve => setTimeout(resolve, 250));
    }
    expect(state).toBe('invalid');
    const answer = await config(kept);
    expect(answer).not.toHaveProperty('unreadable');
    expect(answer.config.caps.jevUsdPerDay).toBe(0.25);
  }, 120_000);
});
