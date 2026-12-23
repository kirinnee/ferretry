import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startDaemon, type StartedDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import type { DaemonRegistry } from '../../../../../scripts/test/two-release/releases.ts';
import { FerretRecordSchema } from '../../contract/ids.ts';
import { FerretTokensSchema } from '../../contract/state.ts';

// A ferret's `fy mcp serve` outlives an update of the machine. Real server process over stdio, real daemon found through the
// run record with the ferret's own `fys_` credential, and "another build after the restart" made the way an update makes it:
// the daemon reports another hash for a package, and the `fy` found on the PATH is the real program built with that hash
// (`fixtures/patch-build.ts`). The launcher on the PATH is the only stand-in, and it records every start. The run record's pid
// is changed after a restart because a daemon of this fixture lives in this process and keeps its pid; a real update does not.
const ROOT = resolve(import.meta.dir, '../../../../..');
const AT = '2026-12-01T00:00:00.000Z';
const TOKEN = `fys_${randomBytes(32).toString('base64url')}`;
const REPLAYED = 'ferretry-replay-initialize';
const PLAIN = 'from before the machine was updated';
let registry: DaemonRegistry;
let daemon: StartedDaemon;
let scratch: string;
let pidCounter = 900_000;

beforeEach(async () => {
  registry = await realDaemonRegistry();
  scratch = await mkdtemp(join(tmpdir(), 'fy-tools-hand-over-'));
  daemon = await startDaemon({ name: 'A', daemon: registry } as never, {
    version: '5.0.0',
    seed: async home => {
      const dir = join(home, 'state', 'ferrets', 'lead-1');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await mkdir(join(home, 'work'), { recursive: true });
      await writeFile(
        join(dir, 'ferret.json'),
        JSON.stringify(
          FerretRecordSchema.parse({
            format: 1,
            id: 'lead-1',
            name: 'lead-1',
            role: 'lead',
            mode: 'auto',
            harness: 'claude-code',
            runner: 'tmux',
            folder: join(home, 'work'),
            state: 'starting',
            birth: 'person',
            createdAt: AT,
            stateAt: AT,
          }),
        ),
        { mode: 0o600 },
      );
      await writeFile(
        join(home, 'state', 'ferrets', 'tokens.json'),
        JSON.stringify(
          FerretTokensSchema.parse({
            format: 1,
            tokens: [{ ferret: 'lead-1', digest: createHash('sha256').update(TOKEN).digest('hex'), issuedAt: AT }],
          }),
        ),
        { mode: 0o600 },
      );
    },
  });
  // The `fy` on the pane's PATH: the real program, as the build named in `to` (none: this build). Every start is recorded.
  await mkdir(join(scratch, 'bin'));
  const launcher = join(scratch, 'bin', 'fy');
  await writeFile(
    launcher,
    `#!/bin/sh
echo "$$" >> ${join(scratch, 'launches')}
to=$(cat ${join(scratch, 'to')} 2>/dev/null)
if [ -n "$to" ]; then
  FY_TEST_BUILD="asks=$to" exec ${process.execPath} --preload ${join(import.meta.dir, 'fixtures/patch-build.ts')} ${join(ROOT, 'packages/cli/bin/fy.ts')} "$@"
fi
exec ${process.execPath} ${join(ROOT, 'packages/cli/bin/fy.ts')} "$@"
`,
  );
  await chmod(launcher, 0o755);
  await writeFile(join(scratch, 'launches'), '');
}, 120_000);

afterEach(async () => {
  await daemon?.stop();
  await rm(scratch, { recursive: true, force: true });
});

/** The machine is updated: the daemon comes back reporting `build` for one package, and says it is another process. */
async function update(build: string): Promise<void> {
  const asks = registry.contractHashes.asks as { canonical: string; effective: string };
  const another = {
    ...registry,
    contractHashes: { ...registry.contractHashes, asks: { ...asks, effective: build } },
  } as DaemonRegistry;
  daemon = await daemon.restart({ name: 'A', daemon: another } as never);
  const record = join(daemon.home, 'run', 'daemon.json');
  const run = JSON.parse(await readFile(record, 'utf8')) as Record<string, unknown>;
  pidCounter += 1;
  await writeFile(record, JSON.stringify({ ...run, pid: pidCounter }), { mode: 0o600 });
}

/** What the `fy` on the PATH is from now on: the build named, or this one for ''. */
const installed = async (build: string): Promise<void> => await writeFile(join(scratch, 'to'), build);
const launches = async (): Promise<string[]> =>
  (await readFile(join(scratch, 'launches'), 'utf8')).split('\n').filter(line => line !== '');

type Answer = { id: unknown; result?: { isError?: boolean; content?: { text: string }[] } };

/** A real `fy mcp serve` as a harness runs it: started once, spoken to over stdin and stdout. */
function harness() {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && !name.startsWith('FY_') && name !== 'FERRETRY_TOOLS_SUCCESSOR') env[name] = value;
  const child = Bun.spawn([process.execPath, join(ROOT, 'packages/cli/bin/fy.ts'), 'mcp', 'serve'], {
    cwd: ROOT,
    env: {
      ...env,
      PATH: `${join(scratch, 'bin')}:${process.env.PATH ?? ''}`,
      FY_HOME: daemon.home,
      FY_SESSION_ID: 'lead-1',
      FY_SESSION_TOKEN: TOKEN,
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 170_000,
  });
  const lines: Answer[] = [];
  let err = '';
  void (async () => {
    let held = '';
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      held += decoder.decode(chunk, { stream: true });
      for (let newline = held.indexOf('\n'); newline !== -1; newline = held.indexOf('\n')) {
        lines.push(JSON.parse(held.slice(0, newline)) as Answer);
        held = held.slice(newline + 1);
      }
    }
  })();
  void (async () => {
    for await (const chunk of child.stderr) err += new TextDecoder().decode(chunk);
  })();
  const send = (message: unknown): void => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stdin.flush();
  };
  const answer = async (id: number): Promise<Answer> => {
    const until = Date.now() + 90_000;
    for (;;) {
      const found = lines.find(line => line.id === id);
      if (found !== undefined) return found;
      if (Date.now() > until) throw new Error(`no answer to ${String(id)}; stderr: ${err}`);
      await Bun.sleep(25);
    }
  };
  return {
    child,
    lines,
    said: () => err,
    answer,
    async start(): Promise<void> {
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} },
      });
      await answer(1);
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    },
    call: (id: number): void =>
      send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'terminal_list', arguments: {} } }),
  };
}

const words = (answer: Answer): string => answer.result?.content?.[0]?.text ?? '';

test('after an update the same line answers a call, and after a second update again, with one fresh server at a time and none left behind', async () => {
  await installed('');
  const tools = harness();
  await tools.start();
  tools.call(2);
  const second = await tools.answer(2);
  expect(words(second)).not.toContain(PLAIN);

  await update('build-b');
  await installed('build-b');
  tools.call(3);
  const third = await tools.answer(3);
  // The same daemon answer as before the update, over the same line: the fresh server's, not the plain refusal.
  expect(words(third), tools.said()).toBe(words(second));
  expect(third.result?.isError).toBe(second.result?.isError);
  expect(await launches()).toHaveLength(1);

  await update('build-c');
  await installed('build-c');
  tools.call(4);
  const fourth = await tools.answer(4);
  expect(words(fourth), tools.said()).toBe(words(second));
  expect(await launches()).toHaveLength(2);

  // The harness's handshake was answered once; the replay's answer never reached it; nothing was answered twice.
  expect(tools.lines.filter(line => line.id === 1)).toHaveLength(1);
  expect(tools.lines.filter(line => line.id === REPLAYED)).toHaveLength(0);
  expect(new Set(tools.lines.map(line => line.id)).size).toBe(tools.lines.length);

  tools.child.stdin.end();
  expect(await tools.child.exited).toBe(0);
  for (const pid of await launches()) {
    const until = Date.now() + 10_000;
    const alive = (): boolean => {
      try {
        process.kill(Number(pid), 0);
        return true;
      } catch {
        return false;
      }
    };
    while (alive() && Date.now() < until) await Bun.sleep(50);
    expect(alive(), `fresh server ${pid} was left running`).toBe(false);
  }
}, 180_000);

test('when the fy on the PATH is still the old build the call gets one plain answer, and nothing is started again for 30 seconds', async () => {
  await installed('');
  const tools = harness();
  await tools.start();
  tools.call(2);
  expect(words(await tools.answer(2))).not.toContain(PLAIN);

  await update('build-b');
  tools.call(3);
  const refused = await tools.answer(3);
  expect(refused.result?.isError).toBe(true);
  expect(words(refused)).toContain(PLAIN);
  expect(words(refused)).not.toContain('daemon restart');
  expect(await launches()).toHaveLength(1);

  tools.call(4);
  expect(words(await tools.answer(4))).toContain(PLAIN);
  expect(await launches()).toHaveLength(1);

  tools.child.stdin.end();
  expect(await tools.child.exited).toBe(0);
}, 180_000);

/** Waits for every process in `pids` to be gone; a fresh server left running is the failure. */
async function expectGone(pids: readonly string[]): Promise<void> {
  for (const pid of pids) {
    const until = Date.now() + 15_000;
    const alive = (): boolean => {
      try {
        process.kill(Number(pid), 0);
        return true;
      } catch {
        return false;
      }
    };
    while (alive() && Date.now() < until) await Bun.sleep(50);
    expect(alive(), `fresh server ${pid} was left running`).toBe(false);
  }
}

test('two calls made at once at the second update are both handed on and answered, none as one that may have run', async () => {
  await installed('');
  const tools = harness();
  await tools.start();
  tools.call(2);
  const first = await tools.answer(2);

  await update('build-b');
  await installed('build-b');
  tools.call(3);
  await tools.answer(3);

  await update('build-c');
  await installed('build-c');
  tools.call(4);
  tools.call(5);
  for (const id of [4, 5]) {
    const answer = await tools.answer(id);
    expect(words(answer), tools.said()).toBe(words(first));
    expect(words(answer)).not.toContain('may or may not have run');
  }
  expect(await launches()).toHaveLength(2);
  expect(new Set(tools.lines.map(line => line.id)).size).toBe(tools.lines.length);

  tools.child.stdin.end();
  expect(await tools.child.exited).toBe(0);
  await expectGone(await launches());
}, 180_000);

for (const signal of ['SIGTERM', 'SIGKILL'] as const)
  test(`the outer server ended by ${signal} leaves no fresh server behind`, async () => {
    await installed('');
    const tools = harness();
    await tools.start();
    tools.call(2);
    await tools.answer(2);
    await update('build-b');
    await installed('build-b');
    tools.call(3);
    expect(words(await tools.answer(3)), tools.said()).not.toContain(PLAIN);
    const started = await launches();
    expect(started).toHaveLength(1);

    tools.child.kill(signal);
    await tools.child.exited;
    await expectGone(started);
  }, 180_000);
