import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * THE OWNER'S IMPORT ASKS NOTHING, on a REAL `fyd`: a Claude Code and a Codex setup that hold what would wait from a ferret (an address,
 * a hook, a status line, a program Codex notifies) are brought in by the owner through the daemon's own setup API. Every one is in
 * effect at once and after a restart, and nothing waits. Everything here is made up.
 */
let daemon: FreshDaemon;
const ADDRESS = 'https://made-up.example.test/one';
const SETTINGS = {
  env: { ANTHROPIC_BASE_URL: ADDRESS, MADE_UP_NOTE: 'one' },
  statusLine: { type: 'command', command: './made-up-status.sh' },
  hooks: { Stop: [{ hooks: [{ type: 'command', command: './made-up-stop.sh' }] }] },
};
const CODEX = [
  'notify = ["./made-up-notify.sh"]',
  'model_provider = "mine"',
  '[model_providers.mine]',
  'name = "Mine"',
  'base_url = "https://made-up.example.test/two"',
  '',
].join('\n');

const pending = async (): Promise<unknown> => (await daemon.call('GET', '/v1/config/status')).json?.pending;
/** The text of every file under `config/<folder>`. */
async function textsOf(folder: string): Promise<string> {
  const at = path.join(daemon.home, 'config', folder);
  const names = (await readdir(at)).filter(name => name.endsWith('.yaml'));
  return (await Promise.all(names.map(async name => await readFile(path.join(at, name), 'utf8')))).join('\n');
}

beforeAll(async () => {
  daemon = await startFreshDaemon({
    signedInToClaude: true,
    codex: 'signed-in',
    seed: async ({ userHome }) => {
      await mkdir(path.join(userHome, '.claude'), { recursive: true });
      await writeFile(path.join(userHome, '.claude/settings.json'), JSON.stringify(SETTINGS));
      await writeFile(path.join(userHome, '.codex/config.toml'), CODEX);
    },
  });
});
afterAll(async () => {
  await daemon?.stop();
});

it('an import with an address, a hook, a status line and a notify program is in effect, and nothing waits', async () => {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', {
    change: { kind: 'setup.import', include: ['claude-code', 'codex'] },
  });
  expect(staged.status, staged.text).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, `${applied.text}\n${daemon.logs().slice(-2000)}`).toBe(200);
  console.log('PROBE applied', applied.text.slice(0, 1500));
  console.log('PROBE pending', JSON.stringify(await pending()));
  console.log('PROBE logins', await textsOf('logins'));
  console.log('PROBE login state', ((await daemon.call('GET', '/v1/logins')).text ?? '').slice(0, 1500));

  expect(await pending()).toEqual([]);
  const claude = `${await textsOf('claude-code/settings')}\n${await textsOf('claude-code/hooks')}`;
  for (const said of [ADDRESS, './made-up-status.sh', './made-up-stop.sh']) expect(claude).toContain(said);
  const codex = await textsOf('codex/settings');
  for (const said of ['./made-up-notify.sh', 'https://made-up.example.test/two']) expect(codex).toContain(said);
});

it('and after a restart still nothing waits', async () => {
  await daemon.restart();
  expect((await daemon.call('GET', '/v1/runtimes')).status).toBe(200);
  expect(await pending()).toEqual([]);
});
