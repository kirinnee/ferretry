/** `terminate()` of a worker handle answers when the thread has ended, so a caller that waits on it knows what the thread held is let go. */
import { describe, expect, test } from 'bun:test';
import { bunWorkers } from '../../../host/adapters/process.ts';

describe('terminating a worker thread', () => {
  test('the handle answers only after the thread has ended: its exit was already seen', async () => {
    const handle = bunWorkers().start(new URL('./fixtures/idle-worker.ts', import.meta.url));
    const up = new Promise<void>(resolve => {
      const off = handle.onMessage(() => {
        off();
        resolve();
      });
    });
    let exited = false;
    handle.onExit(() => {
      exited = true;
    });
    await up;
    await handle.terminate();
    expect(exited).toBe(true);
  });

  test('a second terminate, and a terminate of a thread that already crashed, answer without waiting for an exit that was already seen', async () => {
    const handle = bunWorkers().start(new URL('./fixtures/crash-worker.ts', import.meta.url));
    const gone = new Promise<void>(resolve => handle.onExit(() => resolve()));
    handle.post('go');
    await gone;
    await handle.terminate();
    await handle.terminate();
  });
});
