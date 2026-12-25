import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * THE OWNER'S IMPORT ASKS NOTHING, on a REAL `fyd`: a Claude Code and a Codex setup that hold what would wait from a ferret (an address,
 * a permission, an output style, a provider) are brought in by the owner through the daemon's own setup API. What the import keeps is in
 * effect at once and after a restart, and nothing waits. What runs a command (a hook, a status line, a notify program) no import brings
 * in, and that stays so. The last row is the control: the same words written on the disk do wait. Everything here is made up.
 */
let daemon: FreshDaemon;
const ADDRESS = 'https://made-up.example.test/one';
const SETTINGS = {
  env: { ANTHROPIC_BASE_URL: ADDRESS },
  permissions: { allow: ['Bash(made-up-list:*)'] },
  outputStyle: 'Explanatory',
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

const pending = async (): Promise<{ readonly path: string }[]> => {
  const status = await daemon.call('GET', '/v1/config/status');
  expect(status.status, status.text).toBe(200);
  return status.json.pending as { path: string }[];
};
/** The text of every file under `config/`, joined: which file owns a value is the import's business, not this row's. */
async function configText(): Promise<string> {
  const at = path.join(daemon.home, 'config');
  const names = (await readdir(at, { recursive: true })).filter(name => name.endsWith('.yaml'));
  return (await Promise.all(names.map(async name => await readFile(path.join(at, name), 'utf8')))).join('\n');
}
const KEPT = [ADDRESS, 'Bash(made-up-list:*)', 'Explanatory', 'https://made-up.example.test/two'];
const NEVER = ['made-up-status', 'made-up-stop', 'made-up-notify'];
const inEffect = async (): Promise<void> => {
  expect(await pending()).toEqual([]);
  const text = await configText();
  for (const said of KEPT) expect(text).toContain(said);
  for (const said of NEVER) expect(text).not.toContain(said);
};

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

it('an import with an address, a permission and a provider is in effect, and nothing waits', async () => {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', {
    change: { kind: 'setup.import', include: ['claude-code', 'codex'] },
  });
  expect(staged.status, staged.text).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, `${applied.text}\n${daemon.logs().slice(-2000)}`).toBe(200);
  expect(applied.json.outcome, applied.text).toBe('executed');
  await inEffect();
});

it('and after a restart it is still in effect, and still nothing waits', async () => {
  await daemon.restart();
  await inEffect();
});

it('the same permission written on the disk by hand waits (the control)', async () => {
  const file = 'claude-code/settings/by-hand.yaml';
  await writeFile(
    path.join(daemon.home, 'config', file),
    'settings:\n  permissions:\n    allow:\n      - Bash(made-up-list:*)\n',
  );
  const until = Date.now() + 30_000;
  let seen: string[] = [];
  while (!seen.includes(file) && Date.now() < until) {
    await Bun.sleep(250);
    seen = (await pending()).map(item => item.path);
  }
  expect(seen).toEqual([file]);
});
