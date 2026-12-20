import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBrowserProgram } from '../../agent/drivers/browser/child.ts';
import { serveBrowserChannels } from '../../agent/drivers/browser/driver.ts';
import { FrameLink, type HostFrame, type WorkerFrame, WorkerFrameSchema } from '../../contract/index.ts';
import { pipePair } from '../support/pipe-pair.ts';

/**
 * RETIREMENT OF A STUCK BROWSER, on the real subprocess adapter: the worker may say a browser has ended only when the process
 * tree it started is gone, because the next browser for the identity takes the profile and a Chrome that survived still owns it.
 */
const STUCK = fileURLToPath(new URL('../support/stuck-browser-host.ts', import.meta.url));
const roots: string[] = [];
const pids: number[] = [];
const loose: number[] = [];
afterEach(async () => {
  for (const pid of loose.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  for (const pid of pids.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function until<T>(read: () => Promise<T | undefined>, sentence: string): Promise<T> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(25);
  }
  throw new Error(sentence);
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const chromeOf = async (file: string): Promise<number> => {
  const pid = await until(async () => {
    const value = Number(await readFile(file, 'utf8').catch(() => ''));
    return value > 0 ? value : undefined;
  }, 'the stand-in did not start its Chrome');
  pids.push(pid);
  return pid;
};
const scratch = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'fy-tree-'));
  roots.push(root);
  return root;
};

test('a program killed while its Chrome still runs is not exited until that Chrome is gone', async () => {
  // Arrange: the host ignores a polite stop; its Chrome is in a group of its own.
  const file = join(await scratch(), 'chrome.pid');
  const child = startBrowserProgram([process.execPath, STUCK, file], { PATH: process.env.PATH });
  const chrome = await chromeOf(file);
  let settled = false;
  void child.exited.then(() => {
    settled = true;
  });
  // Act: the polite stop is ignored, so the worker escalates.
  child.kill('SIGTERM');
  await Bun.sleep(150);
  expect(settled).toBe(false);
  child.kill('SIGKILL');
  await child.exited;
  // Assert: the end is reported only after the whole tree is gone.
  expect(alive(chrome)).toBe(false);
});

test('retiring a stuck browser keeps its identity taken until the Chrome is gone, and only then admits a replacement', async () => {
  // Arrange: the real driver over the real subprocess adapter, with the stop grace shortened.
  const file = join(await scratch(), 'chrome.pid');
  const [daemonEnd, workerEnd] = pipePair();
  const stop = serveBrowserChannels(
    {
      command: () => [process.execPath, STUCK, file],
      spawn: command => startBrowserProgram(command, { PATH: process.env.PATH }),
      after: (_delay, run) => {
        const timer = setTimeout(run, 200);
        return () => clearTimeout(timer);
      },
      say: () => undefined,
    },
    workerEnd,
  );
  const daemon = new FrameLink<WorkerFrame, HostFrame>(daemonEnd, WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  daemon.onFrame(frame => heard.push(frame));
  const launch = JSON.stringify({ identity: 'work' });
  try {
    daemon.send({ t: 'open', ch: 1, kind: 'browser', launch });
    const chrome = await chromeOf(file);
    // Act: retire it, and try to replace it at once.
    daemon.send({ t: 'close', ch: 1 });
    daemon.send({ t: 'open', ch: 2, kind: 'browser', launch });
    // Assert: refused while the old one is stopping; ended only after Chrome is gone; then a replacement is admitted.
    await until(
      async () => (heard.some(frame => frame.t === 'refused' && frame.ch === 2) ? true : undefined),
      'refusal',
    );
    const ended = await until(async () => heard.find(frame => frame.t === 'ended' && frame.ch === 1), 'ended');
    expect(ended).toMatchObject({ t: 'ended', ch: 1 });
    expect(alive(chrome)).toBe(false);
    daemon.send({ t: 'open', ch: 3, kind: 'browser', launch });
    await until(async () => (heard.some(frame => frame.t === 'opened' && frame.ch === 3) ? true : undefined), 'opened');
    // The replacement is retired the same way, so nothing outlives the test.
    pids.push(await chromeOf(file));
    daemon.send({ t: 'close', ch: 3 });
    await until(async () => heard.find(frame => frame.t === 'ended' && frame.ch === 3), 'ended again');
  } finally {
    stop();
  }
}, 30_000);

test('the real host stuck on a Chrome that never answers ends on a polite stop, with its Chrome gone and the profile free', async () => {
  if (process.platform !== 'linux') return;
  // Arrange: Chrome announces its endpoint and accepts the connection, but never answers `/json/version`.
  const root = await scratch();
  const chrome = join(root, 'google-chrome');
  const chromePidFile = join(root, 'chrome.pid');
  await Bun.write(
    chrome,
    `#!${process.execPath}\nimport {writeFileSync} from 'node:fs';\nif(process.argv.includes('--version')) { console.log('Google Chrome 131.0.6778.85'); process.exit(0); }\nwriteFileSync(${JSON.stringify(chromePidFile)},String(process.pid));\nconst port=Number(process.argv.find(a=>a.startsWith('--remote-debugging-port='))?.split('=')[1]);\nprocess.stderr.write('DevTools listening on ws://127.0.0.1:'+port+'/devtools/browser/fixture\\n');\nBun.serve({hostname:'127.0.0.1',port,fetch:()=>new Promise(()=>undefined)});\n`,
  );
  await Bun.$`chmod 755 ${chrome}`;
  const host = fileURLToPath(new URL('../../../browsers/daemon/worker/main.ts', import.meta.url));
  const child = startBrowserProgram([process.execPath, host, '--host'], {
    PATH: process.env.PATH,
    FY_CHROME_BIN: chrome,
    FYW_STATE: root,
  });
  child.write(
    `${JSON.stringify({ v: 2, proxy: null, identity: 'work', viewport: { width: 800, height: 600 }, mode: 'headless', engine: 'chromium' })}\n`,
  );
  const running = await chromeOf(chromePidFile);
  await Bun.sleep(300);
  // Act: only the polite stop. A host that cannot cancel its probe would need the worker's SIGKILL.
  child.kill('SIGTERM');
  const ended = await Promise.race([child.exited.then(() => true), Bun.sleep(8000).then(() => false)]);
  // Assert
  if (!ended) child.kill('SIGKILL');
  expect(ended).toBe(true);
  expect(alive(running)).toBe(false);
  expect(await Bun.file(join(root, 'browsers', 'work', '.fyw-lock')).exists()).toBe(false);
}, 30_000);

test('the real host whose Chrome leader and pipes are gone while a descendant of its group lives neither ends nor admits a replacement until that descendant exits', async () => {
  if (process.platform !== 'linux') return;
  // Arrange: a Chrome stand-in whose leader exits at once, leaving a descendant in the same group with no pipes that ignores a polite stop.
  const root = await scratch();
  const chrome = join(root, 'google-chrome');
  const descendants = join(root, 'descendants.pid');
  await Bun.write(
    chrome,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'Google Chrome 131.0.6778.85'; exit 0; fi\n( trap '' TERM; exec sleep 300 ) >/dev/null 2>&1 </dev/null &\necho $! >> ${descendants}\nexit 1\n`,
  );
  await Bun.$`chmod 755 ${chrome}`;
  const host = fileURLToPath(new URL('../../../browsers/daemon/worker/main.ts', import.meta.url));
  const [daemonEnd, workerEnd] = pipePair();
  const stop = serveBrowserChannels(
    {
      command: () => [process.execPath, host, '--host'],
      spawn: command =>
        startBrowserProgram(command, { PATH: process.env.PATH, FY_CHROME_BIN: chrome, FYW_STATE: root }),
      after: (_delay, run) => {
        const timer = setTimeout(run, 20_000);
        return () => clearTimeout(timer);
      },
      say: () => undefined,
    },
    workerEnd,
  );
  const daemon = new FrameLink<WorkerFrame, HostFrame>(daemonEnd, WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  daemon.onFrame(frame => heard.push(frame));
  const launch = JSON.stringify({
    v: 2,
    proxy: null,
    identity: 'work',
    viewport: { width: 800, height: 600 },
    mode: 'headless',
    engine: 'chromium',
  });
  const descendant = async (): Promise<number> => {
    const pid = await until(async () => {
      const lines = (await readFile(descendants, 'utf8').catch(() => '')).trim().split('\n');
      const value = Number(lines.at(-1));
      return value > 0 ? value : undefined;
    }, 'the stand-in did not leave a descendant');
    loose.push(pid);
    return pid;
  };
  try {
    daemon.send({ t: 'open', ch: 1, kind: 'browser', launch });
    const left = await descendant();
    // Act: the leader and its pipes are long gone; try to replace the browser meanwhile.
    await Bun.sleep(1500);
    daemon.send({ t: 'open', ch: 2, kind: 'browser', launch });
    await Bun.sleep(500);
    // Assert: still not ended, and the replacement is refused while the descendant lives.
    expect(alive(left)).toBe(true);
    expect(heard.some(frame => frame.t === 'ended' && frame.ch === 1)).toBe(false);
    expect(heard.some(frame => frame.t === 'refused' && frame.ch === 2)).toBe(true);
    // The descendant exits: only then does the browser end, and a replacement is admitted.
    process.kill(left, 'SIGKILL');
    await until(async () => heard.find(frame => frame.t === 'ended' && frame.ch === 1), 'ended');
    daemon.send({ t: 'open', ch: 3, kind: 'browser', launch });
    await until(async () => (heard.some(frame => frame.t === 'opened' && frame.ch === 3) ? true : undefined), 'opened');
    await descendant();
  } finally {
    stop();
  }
}, 60_000);
