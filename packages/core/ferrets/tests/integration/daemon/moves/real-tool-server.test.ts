import { afterEach, describe, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import {
  KernelProcessProbe,
  PaneProcessInventory,
  type ProcessHostFacts,
} from '../../../../daemon/adapters/moves/process-inventory.ts';
import type { RunnerPaneIdentity } from '../../../../contract/index.ts';
import { nodeHostFacts } from '../../../../../kernel/host/adapters/host-facts.ts';

/**
 * A tool server and a command under REAL parents, read through the kernel's own procfs: a JavaScript runtime gives its child a pair
 * of sockets, a native program a pair of pipes, and a pipeline's last program hears its neighbour. Linux only: no other host
 * shows a process's lines. Every process here is started by the test and ended by its own handle.
 */
const linux = process.platform === 'linux';
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const host = {
  platform: 'linux',
  procFile: async (pid: number | 'self', file: string) => await readFile(`/proc/${pid}/${file}`, 'utf8'),
  procSystemFile: async (file: string) => await readFile(`/proc/${file}`, 'utf8'),
  procTasks: async (pid: number) => await readdir(`/proc/${pid}/task`),
  procTaskChildren: async (pid: number, task: number) => await readFile(`/proc/${pid}/task/${task}/children`, 'utf8'),
  procFds: async (pid: number) => await readdir(`/proc/${pid}/fd`),
  procFdLink: async (pid: number, fd: string) => await readlink(`/proc/${pid}/fd/${fd}`),
  procHasVariable: async (pid: number, name: string) => await nodeHostFacts().procHasVariable(pid, name),
  procWorkingDirectory: async () => {
    throw new Error('not read here');
  },
} as unknown as ProcessHostFacts;

const read = (file: string): number => {
  try {
    return Number(readFileSync(file, 'utf8').trim());
  } catch {
    return 0;
  }
};
/** Still the program this test started under that number: its command names the test's own folder, or is the neighbour's. */
const isOurs = (pid: number): boolean => {
  try {
    const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    return command.includes('fy-lines-') || command === 'sleep\0' + '21.5\0';
  } catch {
    return false;
  }
};

/** Starts a harness and waits until its child has written its own number to the file it is handed. */
async function under(
  start: (folder: string, childFile: string) => readonly string[],
  /** The child is not the harness's own but one a tool server of it started. */
  viaServer = false,
) {
  const folder = mkdtempSync(join(tmpdir(), 'fy-lines-'));
  const childFile = join(folder, 'child');
  const harness = Bun.spawn([...start(folder, childFile)], {
    ...{ stdin: 'pipe', stdout: 'ignore', stderr: 'ignore' },
    // A test that a Claude runs would hand its own mark on.
    env: { ...process.env, CLAUDE_CODE_CHILD_SESSION: undefined },
  });
  cleanups.push(async () => {
    // The harness by its handle; the two below it by the numbers they wrote down themselves, if they did not end with it.
    await harness.stdin.end();
    harness.kill('SIGKILL');
    await harness.exited;
    for (const pid of [read(childFile), read(`${childFile}.neighbour`)])
      if (pid > 0 && isOurs(pid)) process.kill(pid, 'SIGKILL');
    rmSync(folder, { recursive: true, force: true });
  });
  for (let look = 0; look < 400 && !(read(childFile) > 0); look += 1) await Bun.sleep(25);
  const child = read(childFile);
  should(child).be.above(0);
  const probe = new KernelProcessProbe(
    { run: async () => ({ exitCode: 1, signal: null, stdout: '', stderr: 'no table is read here' }) },
    host,
    { nowMs: () => Date.now() },
  );
  const seen = await new PaneProcessInventory(probe, {
    binaryName: 'fy',
    toolsServerArguments: ['mcp', 'serve'],
    statuslineSubcommand: 'statusline',
    servers: { read: async () => [] },
  }).collect({
    identify: async () => ({ handle: '%1' as RunnerPaneIdentity['handle'], pid: harness.pid, processStart: '1' }),
    screen: async () => '',
  });
  if (seen.kind !== 'observed') throw new Error(seen.reason);
  const row = seen.processes.find(entry => entry.pid === child);
  if (row === undefined) throw new Error('the child was not seen');
  if (!viaServer) should(row.ppid).equal(harness.pid);
  else {
    const server = seen.processes.find(entry => entry.pid === row.ppid);
    should(server?.known?.kind).equal('tool-server');
    should(server?.ppid).equal(harness.pid);
  }
  return row;
}

/** The child: writes its number, then answers its input until that closes. */
const childScript = (folder: string): string => {
  const file = join(folder, 'server.js');
  writeFileSync(
    file,
    "require('fs').writeFileSync(process.argv[2], String(process.pid)); process.stdin.pipe(process.stdout);",
  );
  return file;
};

describe.skipIf(!linux)('what a harness talks to, under real processes', () => {
  it('should know the tool server of a JavaScript harness by its pair of sockets', async () => {
    const row = await under((folder, childFile) => {
      const harness = join(folder, 'claude.js');
      writeFileSync(
        harness,
        `const c = require('child_process').spawn(process.execPath, ${JSON.stringify([childScript(folder), childFile])}, { stdio: ['pipe', 'pipe', 'ignore'] });
         c.stdout.resume(); process.stdin.on('end', () => c.stdin.end()); process.stdin.resume();`,
      );
      return [process.execPath, harness];
    });
    should(row.known?.kind).equal('tool-server');
    should(row.verdict).equal('safe_to_kill');
  }, 30_000);

  it('should leave a command its own that has both lines and Claude’s mark of a command', async () => {
    const row = await under((folder, childFile) => {
      const harness = join(folder, 'claude.js');
      writeFileSync(
        harness,
        `const c = require('child_process').spawn(process.execPath, ${JSON.stringify([childScript(folder), childFile])}, { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLAUDE_CODE_CHILD_SESSION: '1' } });
         c.stdout.resume(); process.stdin.on('end', () => c.stdin.end()); process.stdin.resume();`,
      );
      return [process.execPath, harness];
    });
    should(row.known).be.undefined();
    should(row.verdict).equal('unknown');
  }, 30_000);

  it('should leave a script its own that a tool server runs through bash, which gives its place to it', async () => {
    const row = await under((folder, childFile) => {
      const [harness, server, script] = ['claude.js', 'server.js', 'release.sh'].map(name => join(folder, name)) as [
        string,
        string,
        string,
      ];
      // It lives until its server closes its input.
      writeFileSync(script, '#!/bin/sh\necho $$ > "$1"\nread -r answer\n', { mode: 0o755 });
      writeFileSync(
        server,
        `require('fs').writeFileSync(${JSON.stringify(`${childFile}.neighbour`)}, String(process.pid));
         const c = require('child_process').spawn('bash', ['-c', ${JSON.stringify(`${script} ${childFile}`)}], { stdio: ['pipe', 'pipe', 'ignore'] });
         c.stdout.resume(); process.stdin.on('end', () => c.stdin.end()); process.stdin.resume();`,
      );
      writeFileSync(
        harness,
        `const c = require('child_process').spawn(process.execPath, [${JSON.stringify(server)}], { stdio: ['pipe', 'pipe', 'ignore'] });
         c.stdout.resume(); process.stdin.on('end', () => c.stdin.end()); process.stdin.resume();`,
      );
      return [process.execPath, harness];
    }, true);
    // No `-c` is left anywhere: only the script's own shell.
    should(row.argv).match(/^\/bin\/sh \S+release\.sh/u);
    should(row.known).be.undefined();
    should(row.verdict).equal('unknown');
  }, 30_000);

  it('should know the tool server of a native harness by its two pipes', async () => {
    const row = await under((folder, childFile) => [
      'bash',
      '-c',
      // A native program named codex that keeps both ends of its child's two pipes, as the real one does.
      'exec -a codex bash -c \'coproc exec "$0" "$1" "$2"; cat >/dev/null; exec {COPROC[1]}>&-; wait\' "$0" "$1" "$2"',
      process.execPath,
      childScript(folder),
      childFile,
    ]);
    should(row.known?.kind).equal('tool-server');
  }, 30_000);

  it('should leave a command its own whose input is another program, whoever it answers', async () => {
    const row = await under((folder, childFile) => {
      const harness = join(folder, 'claude.js');
      // The shell gives its place to the last program of the pipeline, so that one is the harness's own child.
      writeFileSync(
        harness,
        `const c = require('child_process').spawn('bash', ['-c', 'exec "$0" "$1" "$2" < <(echo $BASHPID > "$2.neighbour"; exec sleep 21.5)', ${JSON.stringify(process.execPath)}, ${JSON.stringify(childScript(folder))}, ${JSON.stringify(childFile)}], { stdio: ['pipe', 'pipe', 'ignore'] });
         c.stdout.resume(); process.stdin.on('end', () => c.kill()); process.stdin.resume();`,
      );
      return [process.execPath, harness];
    });
    should(row.known).be.undefined();
    should(row.verdict).equal('unknown');
  }, 30_000);
});
