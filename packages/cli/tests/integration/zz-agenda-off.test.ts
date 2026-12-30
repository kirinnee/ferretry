import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon } from './support/real-daemon.ts';
setDefaultTimeout(180_000);
const login = 'harness: claude-code\nstore: ferretry\n';
it.each([
  ['agenda off', 'work: on\nplugins:\n  agenda: off\n'],
  ['work off', undefined],
] as const)('PROBE %s', async (name, workOn) => {
  const daemon = await bootRealDaemon([], { 'config/logins/home.yaml': login, 'config/logins/work.yaml': login }, { restartable: true, ...(workOn === undefined ? {} : { workOn }) });
  try {
    const look = async (when: string) => {
      await Bun.sleep(8_000);
      const memory = await readFile(join(daemon.home, 'state/logins/notices.json'), 'utf8').catch(error => String((error as { code?: string }).code));
      const read = async (path: string) => { const got = await daemon.call('GET', path); return `${got.status} ${got.text.slice(0, 500)}`; };
      console.log(`MEASURE ${name}, ${when}: memory=${memory.replaceAll(/\s+/gu, '')} machine=${await read('/v1/machine/agenda')} rows=${await read('/v1/requests/rows')} questions=${await read('/v1/questions')}`);
    };
    await look('as it is');
    const put = await daemon.call('PUT', '/v1/config/file', { path: 'plugins.yaml', text: 'work: on\n' }, { 'x-ferretry-client': 'cli' });
    const again = await daemon.fy('owner', ['daemon', 'restart']);
    console.log(`MEASURE ${name} put=${put.status} ${put.text.slice(0, 200)} restart=${again.code}`);
    await look('Agenda on');
    console.log(`MEASURE ${name} warn=${(await daemon.warnings()).slice(0, 900)}`);
  } finally { await daemon.dispose(); }
  expect(1).toBe(1);
});
