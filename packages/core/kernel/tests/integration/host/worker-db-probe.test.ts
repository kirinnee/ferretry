import { afterEach, describe, expect, test } from 'bun:test';
import type { WorkerHandle } from '../../../contract/index.ts';
import { bunWorkers } from '../../../host/adapters/process.ts';
import { WORKER_PROBE_KEY, WORKER_STATE_KEY } from '../../../worker.ts';
import { WORKER_URL } from './fixtures/worker-db-rig.ts';

/**
 * `fyd --check` starts every embedded worker as a load probe. A `serveWorkerDb` worker opens its granted file at load,
 * so before the probe marker it answered the probe with "state … not granted to this worker" and every worker-db
 * failed the check in a compiled build. The marker makes it answer the probe and open nothing; a real start that lost
 * its grant still fails loudly.
 */
const handles: WorkerHandle[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.terminate();
});

/** Starts the fixture worker-db program with this `workerData`, posts `message`, and collects what it says for `ms`. */
async function said(workerData: unknown, message: unknown, ms = 1500): Promise<unknown[]> {
  const options = { name: 'wdb-probe', env: {}, ...(workerData === undefined ? {} : { workerData }) };
  const handle = bunWorkers().start(WORKER_URL, options);
  handles.push(handle);
  const messages: unknown[] = [];
  handle.onMessage(m => void messages.push(m));
  handle.post(message);
  await Bun.sleep(ms);
  return messages;
}

describe('serveWorkerDb under the fyd --check load probe', () => {
  test('a probe start answers { probe: true } and nothing else: no ready, no open', async () => {
    expect(await said({ [WORKER_PROBE_KEY]: true }, { probe: true })).toEqual([{ probe: true }]);
  });

  test('a probe start answers no other message', async () => {
    expect(await said({ [WORKER_PROBE_KEY]: true }, { kind: 'call', id: 1 }, 500)).toEqual([]);
  });

  test('a start with no workerData at all is NOT a probe: it fails loudly, not granted', async () => {
    const [first] = await said(undefined, { probe: true });
    expect(first).toMatchObject({ kind: 'ready' });
    expect(JSON.stringify(first)).toContain('not granted to this worker');
  });

  test('a start whose grant lacks the file still fails loudly, not granted', async () => {
    const [first] = await said({ [WORKER_STATE_KEY]: [] }, { probe: true });
    expect(first).toMatchObject({ kind: 'ready' });
    expect(JSON.stringify(first)).toContain('not granted to this worker');
  });
});
