import { describe, expect, test } from 'bun:test';
import { type LinkModeSource, syncNoWait, workerNoWaitSender } from '../../../src/release/no-wait-sync.ts';

const source = (initial: 'normal' | 'saver') => {
  let mode = initial;
  const listeners = new Set<() => void>();
  const port: LinkModeSource = {
    linkMode: () => mode,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    port,
    set: (next: 'normal' | 'saver') => {
      mode = next;
      for (const listener of [...listeners]) listener();
    },
    listening: () => listeners.size,
  };
};

describe('the page tells the release keeper about a slow link', () => {
  test('sends the mode once at start, then only on a change', () => {
    const link = source('normal');
    const sent: boolean[] = [];
    syncNoWait(link.port, on => sent.push(on));
    link.set('normal');
    link.set('saver');
    link.set('saver');
    link.set('normal');
    expect(sent).toEqual([false, true, false]);
  });

  test('starting in the mode sends true at once, and stopping stops listening', () => {
    const link = source('saver');
    const sent: boolean[] = [];
    const stop = syncNoWait(link.port, on => sent.push(on));
    expect(sent).toEqual([true]);
    stop();
    expect(link.listening()).toBe(0);
  });

  test('the browser sender posts the keeper message with a reply port to the ACTIVE worker, and never throws', async () => {
    const posted: { message: unknown; ports: unknown[] }[] = [];
    const ready = Promise.resolve({
      active: { postMessage: (message: unknown, ports: unknown[]) => posted.push({ message, ports }) },
    });
    workerNoWaitSender({ ready } as unknown as ServiceWorkerContainer)(true);
    await ready;
    await Promise.resolve();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.message).toEqual({ type: 'fy-release-no-wait', on: true });
    expect(posted[0]?.ports).toHaveLength(1);
    workerNoWaitSender({ ready: Promise.reject(new Error('no worker')) } as unknown as ServiceWorkerContainer)(true);
    await Promise.resolve();
  });
});

describe('startNoWaitSync', () => {
  test('does nothing, and does not throw, where there is no service worker container', async () => {
    const { startNoWaitSync } = await import('../../../src/release/no-wait-sync.ts');
    expect(startNoWaitSync(undefined)()).toBeUndefined();
  });
});
