import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon } from './support/real-daemon.ts';
setDefaultTimeout(120_000);
const login = 'harness: claude-code\nstore: ferretry\n';
it.each([
  ['agenda off', 'work: on\nplugins:\n  agenda: off\n'],
  ['work off', undefined],
  ['work on', true],
] as const)('PROBE %s', async (name, workOn) => {
  const daemon = await bootRealDaemon([], { 'config/logins/home.yaml': login, 'config/logins/work.yaml': login }, { restartable: true, ...(workOn === undefined ? {} : { workOn }) });
  try {
    await Bun.sleep(8_000);
    const memory = await readFile(join(daemon.home, 'state/logins/notices.json'), 'utf8').catch(String);
    const read = async (path: string) => { const got = await daemon.call('GET', path); return `${got.status} ${got.text.slice(0, 700)}`; };
    console.log(`MEASURE ${name} memory=${memory.replaceAll(/\s+/gu, '')} machine=${await read('/v1/machine/agenda')} rows=${await read('/v1/requests/rows')} ends=${await read('/v1/questions')} home=${await read('/v1/sync/agenda:summary')}`);
    console.log(`MEASURE ${name} warn=${(await daemon.warnings()).slice(0, 1500)}`);
  } finally { await daemon.dispose(); }
  expect(1).toBe(1);
});
