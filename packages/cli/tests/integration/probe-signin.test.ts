import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

setDefaultTimeout(400_000);
const login = 'harness: claude-code\nstore: ferretry\n';
const cred = (expiresAt: number): string =>
  JSON.stringify({ claudeAiOauth: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt } });
let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [],
    {
      'config/logins/la.yaml': login,
      'config/logins/lb.yaml': login,
      'state/logins/credentials/la/.credentials.json': cred(Date.now() + 25 * 60_000),
      'state/logins/credentials/lb/.credentials.json': cred(Date.now() + 28 * 60_000),
    },
    { workOn: true, background: true, programs: { claude: '#!/bin/sh\nexit 0\n' } },
  );
});
afterAll(async () => await daemon?.dispose());

const tree = async (dir: string, depth = 0): Promise<string[]> => {
  const out: string[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const full = join(dir, name);
    const s = await stat(full).catch(() => undefined);
    if (s === undefined) continue;
    out.push(`${'  '.repeat(depth)}${name}${s.isDirectory() ? '/' : ` ${String(s.size)}b`}`);
    if (s.isDirectory() && depth < 3) out.push(...(await tree(full, depth + 1)));
  }
  return out;
};

it('PROBE: does a real daemon raise the sign-in Request within 5 minutes', async () => {
  let titles: string[] = [];
  const t0 = Date.now();
  let seen = false;
  while (Date.now() - t0 < 300_000) {
    const body = JSON.parse((await daemon.call('GET', '/v1/agenda/asks?in=me')).text) as { rows: { title: string; raiser?: string }[] };
    titles = body.rows.map(r => `${r.raiser ?? '?'}: ${r.title}`);
    if (body.rows.some(r => /need.* you soon/u.test(r.title))) { seen = true; break; }
    await Bun.sleep(5_000);
  }
  console.log(`PROBE seen=${String(seen)} after ${String(Math.round((Date.now() - t0) / 1000))}s`);
  console.log(`PROBE asks: ${JSON.stringify(titles)}`);
  const log = await readFile(join(daemon.home, 'logs/fyd.log'), 'utf8').catch(() => '');
  console.log(`PROBE log lines naming logins or health:\n${log.split('\n').filter(l => /login|health|renew/iu.test(l)).slice(-40).join('\n')}`);
  console.log(`PROBE tree state/logins:\n${(await tree(join(daemon.home, 'state/logins'))).join('\n')}`);
  console.log(`PROBE tree config/logins:\n${(await tree(join(daemon.home, 'config/logins'))).join('\n')}`);
  expect(seen).toBe(true);
});
