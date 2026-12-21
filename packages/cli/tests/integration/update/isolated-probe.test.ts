import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUpdateMachine } from '../../../src/adapters/update/machine.ts';
import { capturedIo } from '../../unit/fakes.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(behavior: 'healthy' | 'version-only' | 'wrong' | 'no-record' | 'ignore-term') {
  const root = await mkdtemp(join(tmpdir(), 'fy-probe-test-'));
  roots.push(root);
  const home = join(root, 'owner');
  await mkdir(home);
  await writeFile(join(home, 'sentinel'), 'owner files');
  const seen = join(root, 'seen.json');
  const path = join(root, 'fyd');
  await writeFile(
    path,
    `#!${process.execPath}
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
if (process.argv.includes('--version')) { console.log('1.3.0'); process.exit(0); }
await writeFile(${JSON.stringify(seen)}, JSON.stringify({ env: process.env, argv: process.argv, pid: process.pid }));
if (${JSON.stringify(behavior)} === 'version-only') process.exit(1);
const home = process.env.FY_HOME;
await mkdir(join(home, 'run'), { recursive: true });
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ protocol: 1, version: ${JSON.stringify(behavior === 'wrong' ? '1.2.3' : '1.3.0')}, pid: process.pid }) });
if (${JSON.stringify(behavior)} !== 'no-record') await writeFile(join(home, 'run/daemon.json'), JSON.stringify({ format: 1, socket: join(home, 'run/fyd.sock'), host: '127.0.0.1', port: server.port, pid: process.pid, version: '1.3.0' }));
process.on('SIGTERM', () => { if (${JSON.stringify(behavior)} !== 'ignore-term') process.exit(0); });
`,
    { mode: 0o755 },
  );
  const machine = buildUpdateMachine(
    {
      environment: {
        FY_HOME: home,
        FY_URL: 'http://owner.invalid',
        FY_PORT: '0',
        FY_SESSION_TOKEN: 'must-not-inherit',
        PATH: process.env.PATH ?? '',
      },
      userHome: root,
      home,
      product: 'ferretry',
      clientName: 'fy',
      daemonName: 'fyd',
      binaries: ['fy', 'fyd'],
      selfPath: join(root, 'fy'),
      io: capturedIo(),
    },
    { view: async () => undefined },
  );
  return { root, home, seen, path, lifecycle: machine.deps.lifecycle };
}

for (const behavior of ['healthy', 'ignore-term', 'version-only', 'wrong', 'no-record'] as const) {
  test(`a stopped installation's real probe: ${behavior}`, async () => {
    const h = await fixture(behavior);
    const probe = h.lifecycle.verifyIsolated(h.path, '1.3.0', 1_000);
    if (behavior === 'healthy' || behavior === 'ignore-term') await probe;
    else await expect(probe).rejects.toThrow('isolated daemon did not serve 1.3.0');
    const seen = JSON.parse(await readFile(h.seen, 'utf8'));
    expect(seen.env.FY_HOME).not.toBe(h.home);
    expect(seen.env.HOME).not.toBe(h.root);
    expect(seen.env.FY_UPDATE_CHECK).toBe('off');
    expect(seen.env.FY_RELAY_DIRECTORY_ORIGIN).toBe('off');
    expect(seen.env.FY_MODEL_CATALOG).toBe('off');
    expect(seen.env.FY_URL).toBeUndefined();
    expect(seen.env.FY_PORT).toBeUndefined();
    expect(seen.env.FY_SESSION_TOKEN).toBeUndefined();
    expect(seen.argv.slice(-4)).toEqual(['--host', '127.0.0.1', '--port', '0']);
    expect(await Bun.file(join(h.home, 'sentinel')).text()).toBe('owner files');
    expect(await Bun.file(join(h.home, 'run/daemon.json')).exists()).toBe(false);
    await expect(stat(seen.env.HOME)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(() => process.kill(seen.pid, 0)).toThrow();
  });
}
