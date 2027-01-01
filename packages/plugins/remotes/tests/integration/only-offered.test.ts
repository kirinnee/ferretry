import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FrameLink, type HostFrame, type WorkerFrame, WorkerFrameSchema } from '../../contract/index.ts';
import { gone, LONG, type Worker, workerPerRow, written } from '../support/command-rows.ts';
import { runs } from '../support/real-command-worker.ts';
import { until } from '../support/real-worker.ts';

/**
 * A WORKER SERVES ONLY WHAT IT WAS STARTED FOR, and it is the worker that looks: the real `fyw run` as a process, and a daemon's end of the
 * `processes` lane that sends an `open` without asking what the worker offers. The offers are those of the link's own hello.
 */
const real = workerPerRow();
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A browser program that writes its number down in the worker's home, says it is ready and waits; `put` makes it exist. */
function browserProgram() {
  const folder = mkdtempSync(join(tmpdir(), 'fyw-offered-'));
  folders.push(folder);
  const path = join(folder, 'browser-program');
  const put = (): void => {
    writeFileSync(
      path,
      `#!/bin/sh\necho $$ > "$HOME/browser"\nread -r launch\necho '{"type":"ready"}'\nexec sleep 300\n`,
    );
    chmodSync(path, 0o755);
  };
  return { put, env: { FYW_BROWSER_PROGRAM: path } };
}

/** The daemon's end of the lane on the link that is up now. Answers what the worker said to one `open`. */
function asks(worker: Worker) {
  const lane = worker.machine.registry.get(worker.worker)?.lane('processes');
  if (lane === undefined) throw new Error('the worker is not linked');
  const frames = new FrameLink<WorkerFrame, HostFrame>(lane, WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  frames.onFrame(frame => heard.push(frame));
  return async (ch: number): Promise<WorkerFrame | undefined> => {
    frames.send({ t: 'open', ch, kind: 'browser', launch: '{"identity":"work"}' });
    await until('an answer to the open', () => heard.some(frame => frame.ch === ch));
    return heard.find(frame => frame.ch === ch);
  };
}
const started = (worker: Worker): boolean => existsSync(join(worker.home, 'browser'));
const refused = { t: 'refused', sentence: expect.stringContaining('does not offer browser') };

describe('a worker and the browser', () => {
  test('started for commands alone: an open is refused in words, no program starts, and a command beside it goes on', async () => {
    const program = browserProgram();
    program.put();
    const worker = await real({ env: program.env });
    await worker.allow();
    worker.run(LONG);
    const [pid = 0] = await written(worker, 'one');
    expect(await asks(worker)(1)).toMatchObject(refused);
    // The link is the same one, and so is the command.
    expect(await worker.run(['true']).ended).toMatchObject({ kind: 'ended', code: 0 });
    expect([started(worker), runs(pid)]).toEqual([false, true]);
  }, 90_000);

  test('started for both: refused on a link whose hello could not offer it, opened on the next one that did', async () => {
    const program = browserProgram();
    const worker = await real({ env: program.env, offer: 'browser,terminal' });
    expect(worker.output()).toContain('Not offering browser');
    program.put();
    expect(await asks(worker)(1)).toMatchObject(refused);
    expect(started(worker)).toBe(false);

    for (const socket of [...worker.relay.sockets]) socket.close();
    await until('it went', () => worker.commands.workers().length === 0);
    await worker.linked();
    expect(await asks(worker)(1)).toMatchObject({ t: 'opened' });
    const pids = await written(worker, 'browser');
    // The browser is the link's: it ends with it.
    for (const socket of [...worker.relay.sockets]) socket.close();
    await gone(pids);
  }, 90_000);
});
