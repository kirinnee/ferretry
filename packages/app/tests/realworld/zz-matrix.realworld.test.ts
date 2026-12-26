import { describe, setDefaultTimeout, test } from 'bun:test';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startWorld } from './bad-network/world.ts';
import builtIns from '../../../plugins/logins/daemon/lib/built-ins.json';

setDefaultTimeout(1_200_000);
const say = (line: string): void => console.log(`WALK|${line}`);
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
type Env = Record<string, { value?: string; secretName?: string }>;
type Half = { env: Env; codexProvider?: Record<string, string>; unavailable?: string };

describe('which coding agent takes which login, and its models', () => {
  test('read from the daemon', async () => {
    const world = await startWorld({ seed: 7, talk: true, board: false });
    const call = world.adminCall as unknown as Call;
    const config = join(world.daemon.home, 'config');
    const secrets = new Set<string>();
    const presets = (builtIns as unknown as { presets: (Record<string, unknown> & { id: string; halves: Record<string, Half> })[] }).presets;
    for (const preset of presets) {
      const halves: Record<string, Half> = { ...preset.halves };
      for (const extra of ['copilot', 'opencode']) if (preset[extra] !== undefined) halves[extra] = preset[extra] as Half;
      const lines = [`harness: ${Object.keys(preset.halves)[0] === "claude" ? "claude-code" : "codex"}`, 'store: environment', `preset: ${preset.id}`];
      for (const [name, half] of Object.entries(halves)) {
        if (half.unavailable !== undefined) continue;
        lines.push(`${name}:`, '  env:');
        for (const [key, item] of Object.entries(half.env)) {
          if (item.secretName !== undefined) secrets.add(item.secretName);
          lines.push(`    ${key}: ${JSON.stringify(item.secretName !== undefined ? `\${secret:${item.secretName}}` : (item.value ?? 'https://studio.example'))}`);
        }
        if (half.codexProvider !== undefined) lines.push(`  codexProvider: ${JSON.stringify(half.codexProvider)}`);
      }
      await writeFile(join(config, `logins/${preset.id}.yaml`), `${lines.join('\n')}\n`, { mode: 0o600 });
    }
    for (const name of secrets) await call('POST', '/v1/secrets', { name, value: 'synthetic-not-a-secret-value' });
    await sleep(3000);
    const confirm = async (): Promise<void> => {
      const status = JSON.parse((await call('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
      for (const held of status.pending ?? []) await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
      await sleep(2000);
    };
    await confirm();
    const status = (await call('GET', '/v1/config/status')).text;
    for (const f of (JSON.parse(status) as { files: { path: string; state: string }[] }).files.filter(f => f.state !== "ok" && f.path.startsWith("logins/"))) say(`invalid|${JSON.stringify(f).slice(0, 700)}`);
    const { logins } = JSON.parse((await call('GET', '/v1/logins')).text) as { logins: { id: string; harnesses: string[]; status: unknown }[] };
    for (const login of logins) say(`login|${login.id}|${login.harnesses.join(' ')}`);
    const machine = JSON.parse((await call('GET', '/v1/runtimes/machine')).text) as { tools: { harness: string; label: string; installed: boolean }[]; nativeModels?: { login: string; harness: string; models: string[] }[] };
    for (const tool of machine.tools) say(`tool|${tool.harness}|${tool.label}|installed ${tool.installed}`);
    for (const row of machine.nativeModels ?? []) say(`native|${row.harness}|${row.login}|${row.models.length}|${row.models.slice(0, 40).join(' ')}`);
    for (const login of logins)
      for (const harness of login.harnesses)
        await writeFile(join(config, `runtimes/${harness.slice(0, 20)}-${login.id}.yaml`.toLowerCase()), `harness: ${harness}\nlogin: ${login.id}\nprofile: plain\n`, { mode: 0o600 });
    await sleep(3000);
    await confirm();
    const { runtimes } = JSON.parse((await call('GET', '/v1/runtimes')).text) as { runtimes: { name: string; harness: string; credential: { id: string }; launch: { available: boolean; reason?: string }; discovery?: { default?: string; choices: { id: string }[] }; models?: { default?: string; choices: { id: string }[] } }[] };
    for (const item of runtimes) {
      const list = item.discovery ?? item.models;
      say(`runtime|${item.harness}|${item.credential.id}|start ${list?.default}|${list?.choices.length ?? 0}|${item.launch.available ? 'can start' : item.launch.reason}`);
    }
    await world.stop();
  });
});
