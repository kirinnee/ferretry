// Realworld: the real pinned dsh, signed out, started the way Ferretry starts it. It needs the pinned Node and the installed dsh, so
// it runs only where FY_DSH_NODE and FY_DSH_ENTRY name them (nix: `packages.<system>.nodejs-dsh`); everywhere else it is skipped.
// No account, key or network call is made: signed out, dsh cannot reach a model, and telemetry is off.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpArgv, versionArgv } from '../../daemon/lib/argv.ts';
import { isolatedCommand, isolatedEnvironment, DSH_TELEMETRY_ENV } from '../../daemon/lib/environment.ts';
import { patchLayer } from '../../daemon/lib/home.ts';
import { DSH_VERSION } from '../../contract/index.ts';

const NODE = process.env.FY_DSH_NODE;
const ENTRY = process.env.FY_DSH_ENTRY;
const real = NODE !== undefined && ENTRY !== undefined;
const folders: string[] = [];
afterAll(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

/** A private home as `prepareHome` leaves it: the instruction file and the patch layer, under a synthetic root. */
async function home() {
  const root = await mkdtemp(join(tmpdir(), 'fy-dsh-real-'));
  folders.push(root);
  const dsh = join(root, 'dsh');
  for (const name of [
    'dsh',
    'dsh/home',
    'dsh/tmp',
    'dsh/xdg-config',
    'dsh/xdg-data',
    'dsh/xdg-state',
    'dsh/xdg-cache',
    'work',
  ])
    await mkdir(join(root, name), { recursive: true });
  await writeFile(join(dsh, 'AGENTS.md'), 'Ferretry instruction canary: AGENTS-CANARY-42\n');
  await writeFile(join(dsh, 'cordis.patch.yml'), patchLayer('deepseek-v4-flash'));
  return { root, dsh, work: join(root, 'work') };
}

/** A sealed environment: only PATH, so no host credential, proxy or Node variable is inherited. */
const sealed = { PATH: '/usr/bin:/bin' };

async function run(program: readonly string[], cwd: string) {
  const child = Bun.spawn([...program], { cwd, env: sealed, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

/** The listening TCP socket inodes on this host; a listener of the agent's process tree is one of them that the tree also holds. */
async function listeningInodes(): Promise<Set<string>> {
  const found = new Set<string>();
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    for (const line of (await readFile(table, 'utf8').catch(() => '')).split('\n').slice(1)) {
      const columns = line.trim().split(/\s+/u);
      if (columns[3] === '0A' && columns[9] !== undefined) found.add(columns[9]);
    }
  }
  return found;
}
async function tree(root: number): Promise<number[]> {
  const parents = new Map<number, number>();
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/u.test(name)) continue;
    const stat = await readFile(`/proc/${name}/stat`, 'utf8').catch(() => '');
    const after = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (after[1] !== undefined) parents.set(Number(name), Number(after[1]));
  }
  const members = [root];
  for (let index = 0; index < members.length; index += 1)
    for (const [pid, parent] of parents) if (parent === members[index] && !members.includes(pid)) members.push(pid);
  return members;
}
async function socketsOf(pids: readonly number[]): Promise<Set<string>> {
  const held = new Set<string>();
  for (const pid of pids)
    for (const fd of await readdir(`/proc/${pid}/fd`).catch(() => [] as string[])) {
      const target = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => '');
      const match = /^socket:\[(\d+)\]$/u.exec(target);
      if (match?.[1] !== undefined) held.add(match[1]);
    }
  return held;
}

describe.skipIf(!real)('the real pinned dsh, signed out', () => {
  const node = NODE as string;
  const entry = ENTRY as string;

  test('it is the pinned release, on a Node that runs it', async () => {
    const h = await home();
    const printed = await run([node, ...versionArgv(entry)], h.work);
    expect(printed.stdout.trim()).toBe(DSH_VERSION);
    expect(printed.code).toBe(0);
  });

  test('R4: AGENTS.md is active in the acp profile, and telemetry is off in the composed config', async () => {
    const h = await home();
    const command = isolatedCommand(h.dsh, [...acpArgv(node, entry), '--dump-config']);
    const dumped = await run(command, h.work);
    expect(dumped.code).toBe(0);
    const rows = dumped.stdout.split(/^- id: /mu);
    const instructions = rows.find(row => row.startsWith('agent-instructions'));
    expect(instructions).toBeDefined();
    // Not disabled in this profile; it reads `$DSH_HOME/AGENTS.md` (its README), which is where the harness writes the file.
    expect(instructions).not.toMatch(/^ {2}disabled:/mu);
    const telemetry = rows.find(row => row.startsWith('session-telemetry-otel')) ?? '';
    expect(telemetry).toContain('mode: DISABLED');
    expect(telemetry).toContain(DSH_TELEMETRY_ENV.DSH_TELEMETRY_OTLP_URL);
    expect(dumped.stdout).not.toContain('FEEDBACK_ONLY');
    expect(isolatedEnvironment(h.dsh).DSH_HOME).toBe(h.dsh);
  });

  test('started as an ACP agent it listens on no port, and signed out it says so instead of reaching a model', async () => {
    const h = await home();
    const [program, ...args] = isolatedCommand(h.dsh, acpArgv(node, entry));
    const child = Bun.spawn([program as string, ...args], {
      cwd: h.work,
      env: sealed,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const lines: unknown[] = [];
    const reading = (async () => {
      let held = '';
      for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) {
        held += new TextDecoder().decode(chunk);
        for (let at = held.indexOf('\n'); at >= 0; at = held.indexOf('\n')) {
          const line = held.slice(0, at).trim();
          held = held.slice(at + 1);
          if (line !== '') lines.push(JSON.parse(line));
        }
      }
    })();
    const send = (message: object) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      child.stdin.flush();
    };
    const answer = async (id: number): Promise<{ result?: unknown; error?: { code: number } }> => {
      for (let waited = 0; waited < 60_000; waited += 50) {
        const found = (lines as { id?: number }[]).find(line => line.id === id);
        if (found !== undefined) return found as { result?: unknown; error?: { code: number } };
        await Bun.sleep(50);
      }
      throw new Error('dsh did not answer');
    };
    try {
      send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
      expect((await answer(1)).error).toBeUndefined();
      send({ id: 2, method: 'session/new', params: { cwd: h.work, mcpServers: [] } });
      const created = await answer(2);
      // Signed out: either a session exists (no model is called until a prompt) or the agent refuses with an error code.
      expect(created.result !== undefined || typeof created.error?.code === 'number').toBe(true);
      const members = await tree(child.pid);
      const listening = await listeningInodes();
      const held = await socketsOf(members);
      expect([...held].filter(inode => listening.has(inode))).toEqual([]);
    } finally {
      child.kill('SIGKILL');
      await child.exited;
      await reading.catch(() => undefined);
    }
  });
});
