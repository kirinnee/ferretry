import { expect, test } from 'bun:test';
import { mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { startBrowserProgram } from '../../agent/drivers/browser/child.ts';

async function until<T>(read: () => Promise<T | undefined>, sentence: string): Promise<T> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(25);
  }
  throw new Error(sentence);
}
const stopped = async (pid: number): Promise<boolean> => {
  const text = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
  return text === '' || text.slice(text.lastIndexOf(')') + 2).startsWith('Z');
};

test('SIGKILL of the worker closes the real host stdin and the host reaps Chrome before exiting', async () => {
  if (process.platform !== 'linux') return;
  // Arrange: real worker adapter → real browser host → a disposable Chrome process.
  const root = await mkdtemp(join(tmpdir(), 'fy-parent-death-'));
  const chrome = join(root, 'google-chrome');
  const chromePidFile = join(root, 'chrome.pid');
  await writeFile(
    chrome,
    `#!${process.execPath}\nimport {writeFileSync} from 'node:fs';\nif(process.argv.includes('--version')) { console.log('Google Chrome 131.0.6778.85'); process.exit(0); }\nwriteFileSync(${JSON.stringify(chromePidFile)},String(process.pid));\nconst port=Number(process.argv.find(a=>a.startsWith('--remote-debugging-port='))?.split('=')[1]);\nconst url='ws://127.0.0.1:'+port+'/devtools/browser/fixture';\nprocess.stderr.write('DevTools listening on '+url+'\\n');\nBun.serve({hostname:'127.0.0.1',port,fetch:()=>Response.json({webSocketDebuggerUrl:url})});\n`,
    { mode: 0o755 },
  );
  const entry = fileURLToPath(new URL('../support/parent-death-worker.ts', import.meta.url));
  const host = fileURLToPath(new URL('../../../browsers/daemon/worker/main.ts', import.meta.url));
  const worker = Bun.spawn([process.execPath, entry, host], {
    env: { ...process.env, FY_CHROME_BIN: chrome, FYW_STATE: root },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stdout = new Response(worker.stdout).text();
  const stderr = new Response(worker.stderr).text();
  let hostPid = 0;
  let chromePid = 0;
  try {
    hostPid = await until(async () => {
      const children = await readFile(`/proc/${worker.pid}/task/${worker.pid}/children`, 'utf8').catch(() => '');
      const pid = Number(children.trim().split(/\s/u)[0]);
      return pid > 0 ? pid : undefined;
    }, 'the worker did not start its browser host');
    chromePid = await until(async () => {
      const pid = Number(await readFile(chromePidFile, 'utf8').catch(() => ''));
      return pid > 0 ? pid : undefined;
    }, 'the real browser host did not start Chrome');
    // Act: only the PID we started, after checking its worktree.
    expect(await readlink(`/proc/${worker.pid}/cwd`)).toBe(process.cwd());
    worker.kill('SIGKILL');
    await worker.exited;
    // Assert: EOF, not a worker cleanup handler, kills the actual host and its Chrome.
    await until(
      async () => ((await stopped(hostPid)) && (await stopped(chromePid)) ? true : undefined),
      'the browser host or Chrome outlived its worker',
    );
    expect(await stopped(hostPid)).toBe(true);
    expect(await stopped(chromePid)).toBe(true);
  } finally {
    for (const pid of [worker.pid, hostPid, chromePid]) {
      if (pid > 0 && !(await stopped(pid)) && (await readlink(`/proc/${pid}/cwd`).catch(() => '')) === process.cwd())
        process.kill(pid, 'SIGKILL');
    }
    await worker.exited;
    await Promise.all([stdout, stderr]);
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test('the production subprocess adapter writes stdin, streams output and reports a stopped child', async () => {
  // Arrange
  const child = startBrowserProgram(
    [process.execPath, '-e', 'process.stdin.on("data", data => process.stdout.write(data));'],
    { PATH: process.env.PATH },
  );
  const output = child.output[Symbol.asyncIterator]();
  try {
    // Act
    child.write('fixture text');
    expect((await output.next()).value).toBe('fixture text');
    child.kill('SIGTERM');
    // Assert
    await child.exited;
    expect((await output.next()).done).toBe(true);
  } finally {
    child.kill('SIGKILL');
    await child.exited;
  }
});
