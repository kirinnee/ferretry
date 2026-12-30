import { afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

setDefaultTimeout(120_000);
const login = 'harness: claude-code\nstore: ferretry\n';
let daemon: RealDaemon;
afterEach(async () => {
  await daemon?.dispose();
});
describe('zz probe: the stored words of the moves notice', () => {
  it('prints them', async () => {
    daemon = await bootRealDaemon([], { 'config/logins/home.yaml': login, 'config/logins/work.yaml': login }, { restartable: true, workOn: true });
    for (const until = Date.now() + 30_000; Date.now() < until; ) {
      const state = await readFile(join(daemon.home, 'state/logins/notices.json'), 'utf8').catch(() => '{"raised":{}}');
      if (state.includes('moves:allowed')) break;
      await Bun.sleep(200);
    }
    const read = await daemon.call('GET', '/v1/machine/agenda');
    const at = read.text.indexOf('Ferrets may now move');
    process.stdout.write(`PROBE status ${read.status} found ${at}\n`);
    const items = (JSON.parse(read.text) as { items: { subject: string; context?: string }[] }).items;
    for (const item of items) for (const line of (item.context ?? "").split("\n")) process.stdout.write(`PROBEL ${item.subject.slice(0, 20)} | ${line}\n`);
    expect(at).toBeGreaterThan(-1);
  });
});
