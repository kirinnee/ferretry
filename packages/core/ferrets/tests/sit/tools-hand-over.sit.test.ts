import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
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
// ONE daemon serves the whole file, and each test begins on the build the last one left: a daemon of this fixture lives in the
// test process, and every boot of one stays in its memory, which the CI machine for this tier has little of.
const ROOT = resolve(import.meta.dir, '../../../../..');
const AT = '2026-12-01T00:00:00.000Z';
const TOKEN = `fys_${randomBytes(32).toString('base64url')}`;
const REPLAYED = 'ferretry-replay-initialize';
const PLAIN = 'from before the machine was updated';
let registry: DaemonRegistry;
let daemon: StartedDaemon;
let scratch: string;
let pidCounter = 900_000;
/** The build the daemon is on now ('' is this one), and the number the next build is named by. */
let running = '';
let builds = 0;

beforeAll(async () => {
  registry = await realDaemonRegistry();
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
}, 120_000);

afterAll(async () => {
  await daemon?.stop();
});

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-tools-hand-over-'));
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
  await installed(running);
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** The machine is updated: the daemon comes back reporting another build for one package, and says it is another process. Answers that build. */
async function update(): Promise<string> {
  builds += 1;
  const build = `build-${String(builds)}`;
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
  running = build;
  return build;
}

/** What the `fy` on the PATH is from now on: the build named, or this one for ''. */
const installed = async (build: string): Promise<void> => await writeFile(join(scratch, 'to'), build);
const launches = async (): Promise<string[]> =>
  (await readFile(join(scratch, 'launches'), 'utf8')).split('\n').filter(line => line !== '');

type Answer = { id: unknown; result?: { isError?: boolean; content?: { text: string }[] } };

/** A real `fy mcp serve` of the build the daemon is on, as a harness runs it: started once, spoken to over stdin and stdout. */
function harness() {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && !name.startsWith('FY_') && name !== 'FERRETRY_TOOLS_SUCCESSOR') env[name] = value;
  const patched = running === '' ? [] : ['--preload', join(import.meta.dir, 'fixtures/patch-build.ts')];
  const child = Bun.spawn([process.execPath, ...patched, join(ROOT, 'packages/cli/bin/fy.ts'), 'mcp', 'serve'], {
    cwd: ROOT,
    env: {
      ...env,
      PATH: `${join(scratch, 'bin')}:${process.env.PATH ?? ''}`,
      FY_HOME: daemon.home,
      FY_SESSION_ID: 'lead-1',
      FY_SESSION_TOKEN: TOKEN,
      ...(running === '' ? {} : { FY_TEST_BUILD: `asks=${running}` }),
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

test('after each of three updates the same line answers, two calls at once too, with one fresh server at a time and none left behind', async () => {
  const tools = harness();
  await tools.start();
  tools.call(2);
  const second = await tools.answer(2);
  expect(words(second)).not.toContain(PLAIN);

  await installed(await update());
  tools.call(3);
  const third = await tools.answer(3);
  // The same daemon answer as before the update, over the same line: the fresh server's, not the plain refusal.
  expect(words(third), tools.said()).toBe(words(second));
  expect(third.result?.isError).toBe(second.result?.isError);
  expect(await launches()).toHaveLength(1);

  await installed(await update());
  tools.call(4);
  const fourth = await tools.answer(4);
  expect(words(fourth), tools.said()).toBe(words(second));
  expect(await launches()).toHaveLength(2);

  // Two calls made at once: both are handed on and answered, none as one that may have run.
  await installed(await update());
  tools.call(5);
  tools.call(6);
  for (const id of [5, 6]) {
    const answer = await tools.answer(id);
    expect(words(answer), tools.said()).toBe(words(second));
    expect(words(answer)).not.toContain('may or may not have run');
  }
  expect(await launches()).toHaveLength(3);

  // The harness's handshake was answered once; the replay's answer never reached it; nothing was answered twice.
  expect(tools.lines.filter(line => line.id === 1)).toHaveLength(1);
  expect(tools.lines.filter(line => line.id === REPLAYED)).toHaveLength(0);
  expect(new Set(tools.lines.map(line => line.id)).size).toBe(tools.lines.length);

  tools.child.stdin.end();
  expect(await tools.child.exited).toBe(0);
  await expectGone(await launches());
}, 180_000);

test('when the fy on the PATH is still the old build the call gets one plain answer, and nothing is started again for 30 seconds', async () => {
  const tools = harness();
  await tools.start();
  tools.call(2);
  expect(words(await tools.answer(2))).not.toContain(PLAIN);

  await update();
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

test('an outer server ended by SIGTERM or by SIGKILL leaves no fresh server behind', async () => {
  const ends = [
    { signal: 'SIGTERM', tools: harness() },
    { signal: 'SIGKILL', tools: harness() },
  ] as const;
  for (const { tools } of ends) {
    await tools.start();
    tools.call(2);
    expect(words(await tools.answer(2))).not.toContain(PLAIN);
  }
  await installed(await update());
  for (const [index, { signal, tools }] of ends.entries()) {
    tools.call(3);
    expect(words(await tools.answer(3)), tools.said()).not.toContain(PLAIN);
    const started = await launches();
    expect(started).toHaveLength(index + 1);

    tools.child.kill(signal);
    await tools.child.exited;
    await expectGone(started.slice(index));
  }
}, 180_000);
