import { afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE WORDS OF THE QUIET LINE ABOUT AUTOMATIC MOVES, as a real daemon stores them: the pages of Settings that it names are links to THIS computer's own
 * pages (its id comes from the daemon itself), the Logins page for the login and the Warden for the box of background jobs. The page that draws them
 * is `plugins/agenda/tests/unit/app/features/notice-links.test.tsx`.
 */

setDefaultTimeout(120_000);

const login = 'harness: claude-code\nstore: ferretry\n';
let daemon: RealDaemon;
afterEach(async () => {
  await daemon?.dispose();
});

describe('the line about ferrets that move between logins, on a real daemon', () => {
  it('stores the two pages of Settings it names as links to this computer', async () => {
    daemon = await bootRealDaemon(
      [],
      { 'config/logins/home.yaml': login, 'config/logins/work.yaml': login },
      { restartable: true, workOn: true },
    );
    for (const until = Date.now() + 30_000; Date.now() < until; ) {
      const state = await readFile(join(daemon.home, 'state/logins/notices.json'), 'utf8').catch(() => '{"raised":{}}');
      if (state.includes('moves:allowed')) break;
      await Bun.sleep(200);
    }
    const read = await daemon.call('GET', '/v1/machine/agenda');
    expect(read.status, read.text).toBe(200);
    const items = (JSON.parse(read.text) as { items: { subject: string; context?: string }[] }).items;
    const line = items.find(item => item.subject === 'Ferrets may now move between your logins');
    const words = line?.context ?? '';
    expect(words).toMatch(/\[Settings › Logins\]\(\/d\/[^/)\s]+\/settings\/logins\/logins\)/u);
    expect(words).toMatch(/\[Settings › Warden\]\(\/d\/[^/)\s]+\/settings\/warden\)/u);
    const ids = [...words.matchAll(/\(\/d\/([^/)\s]+)\//gu)].map(([, id]) => id);
    expect(new Set(ids).size).toBe(1);
  });
});
