import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pickFreePort } from '../../../../../core/kernel/testing/free-port.ts';
import { startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(180_000);

/**
 * The fresh daemon's port is a guess made before the daemon binds it, so another test process on the same machine can take it in
 * between ("Failed to start server. Is port 7481 in use?", three times in one afternoon on the test servers). The start is repeated
 * on a fresh port, and a try that died leaves no folder behind.
 *
 * Here the first port handed out is held by this test, so the first daemon dies on it at boot; the second is free.
 */
const holders: ReturnType<typeof Bun.serve>[] = [];
let scratch = '';
let savedTmp: string | undefined;

/** Two ports nobody has now (the system picks them); the first is then held by this test. */
async function takenAndFree(): Promise<{ taken: number; free: number }> {
  const holder = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  holders.push(holder);
  return { taken: holder.port as number, free: await pickFreePort() };
}

beforeAll(async () => {
  // A private temp folder: the folders a start makes are counted exactly, whatever else runs on this machine.
  scratch = await mkdtemp(path.join(tmpdir(), 'fy-port-test-'));
  savedTmp = process.env.TMPDIR;
  process.env.TMPDIR = scratch;
});

afterAll(async () => {
  for (const holder of holders) await holder.stop(true);
  if (savedTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = savedTmp;
  await rm(scratch, { recursive: true, force: true });
});

describe('the fresh daemon on a port that is taken between the pick and the bind', () => {
  it('starts again on a fresh port, and the try that died leaves no folder behind', async () => {
    // Arrange
    const { taken, free } = await takenAndFree();
    const asked: number[] = [];
    const picks = [taken, free];

    // Act
    const daemon = await startFreshDaemon({
      pick: () => {
        const port = picks[asked.length] as number;
        asked.push(port);
        return port;
      },
    });
    const folders = (await readdir(scratch)).filter(name => name.startsWith('fy-fresh-'));
    const answered = await daemon.call('GET', '/v1/runtimes/machine');
    await daemon.stop();

    // Assert
    expect(asked).toEqual([taken, free]);
    expect(daemon.url).toBe(`http://127.0.0.1:${String(free)}`);
    expect(answered.status).toBe(200);
    expect(folders).toEqual([path.basename(daemon.root)]);
    expect((await readdir(scratch)).filter(name => name.startsWith('fy-fresh-'))).toEqual([]);
  });
});
