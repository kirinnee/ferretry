import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupRigs, makeRig } from '../../unit/agent-tools/support.ts';

const KEY = 'sk-live-0123456789abcdef';
const touched: string[] = [];

function setEnv(name: string, value: string): void {
  touched.push(name);
  process.env[name] = value;
}

afterEach(() => {
  cleanupRigs();
  for (const name of touched.splice(0)) delete process.env[name];
});

/** The bash tool runs a real shell: what it must never hand back (a key, a session token) is proven on a real child. */
describe('bash masks what it returns', () => {
  // /proc shows the environment a process was LAUNCHED with, so the agent is a real child started with the key in it
  test.skipIf(!existsSync('/proc/self/environ'))(
    'bash reading its parent’s /proc environment never sees the key',
    async () => {
      const rig = makeRig();
      const script = join(rig.root, 'agent.ts');
      const entry = join(import.meta.dir, '../../../agent/tools/index.ts');
      writeFileSync(
        script,
        `import { strictTools } from ${JSON.stringify(entry)};
const host = strictTools({ cwd: ${JSON.stringify(rig.cwd)}, home: ${JSON.stringify(rig.home)}, readableRoots: [], signal: new AbortController().signal, note: () => undefined, secretEnvNames: ['FYH_T_PROVIDER_KEY'] });
const out = await host.call('bash', { command: 'tr "\\\\0" "\\\\n" < /proc/$PPID/environ | grep FYH_T_PROVIDER_KEY' }, new AbortController().signal);
console.log(JSON.stringify(out));`,
      );
      const child = Bun.spawn([process.execPath, script], {
        env: { ...process.env, FYH_T_PROVIDER_KEY: KEY },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const text = await new Response(child.stdout).text();
      await child.exited;
      const out = JSON.parse(text) as { ok: boolean; text: string };
      expect(out.text).toContain('FYH_T_PROVIDER_KEY=[redacted:FYH_T_PROVIDER_KEY]');
      expect(text).not.toContain(KEY);
    },
  );

  test('bash env output shows the session token only as [redacted:NAME]', async () => {
    const rig = makeRig({ shellEnv: { PATH: process.env.PATH, FY_SESSION_TOKEN: 'session-token-value' } });
    const out = await rig.call('bash', {
      command: 'env | grep FY_SESSION_TOKEN; test -n "$FY_SESSION_TOKEN" && echo present',
    });
    expect(out.text).toContain('FY_SESSION_TOKEN=[redacted:FY_SESSION_TOKEN]');
    expect(out.text).toContain('present');
    expect(out.text).not.toContain('session-token-value');
  });

  test('bash masks a value split across two writes and a value in a big spilled output', async () => {
    setEnv('FYH_T_PROVIDER_KEY', KEY);
    const rig = makeRig({ secretEnvNames: ['FYH_T_PROVIDER_KEY'] });
    const split = await rig.call('bash', { command: `printf 'a sk-live-0123'; sleep 0.3; printf '456789abcdef z'` });
    expect(split.text).toBe('a [redacted:FYH_T_PROVIDER_KEY] z');

    const big = await rig.call('bash', { command: `seq 1 3000; echo ${KEY}; seq 1 3000` });
    expect(big.text).not.toContain(KEY);
    const file = /Full output saved to: (\S+)/.exec(big.text)?.[1] as string;
    const spilled = readFileSync(file, 'utf8');
    expect(spilled).toContain('[redacted:FYH_T_PROVIDER_KEY]');
    expect(spilled).not.toContain(KEY);
  });

  test('bash keeps the end of its output when the command is cut off', async () => {
    setEnv('FYH_T_PROVIDER_KEY', KEY);
    const rig = makeRig({ secretEnvNames: ['FYH_T_PROVIDER_KEY'] });
    const out = await rig.call('bash', { command: 'echo tail-of-output; sleep 30', timeout: 400 });
    expect(out.text).toContain('tail-of-output');
  });
});
