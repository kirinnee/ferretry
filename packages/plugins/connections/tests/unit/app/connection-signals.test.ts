const window = (globalThis as unknown as { window: EventTarget }).window;
import '../../support/browser-events.ts';
import { describe, expect, it } from 'bun:test';

import { DaemonConnectionHealth } from '../../../app/lib/connection-health.ts';
import {
  browserConnectionSignals,
  type ConnectionSignal,
  type ConnectionSignalEnvironment,
  type ConnectionSignalGlobals,
  type ConnectionSignalTargets,
  watchConnectionSignals,
} from '../../../app/lib/connection-signals.ts';
type DaemonId = string;

const laptop = 'daemon-laptop' as DaemonId;
const workstation = 'daemon-workstation' as DaemonId;

const eventTarget = () => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addEventListener: (type: string, listener: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: () => void) => {
      listeners.get(type)?.delete(listener);
    },
    count: (type: string) => listeners.get(type)?.size ?? 0,
    emit: (type: string) => {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
  };
};

const fakeBrowser = (visibilityState: 'visible' | 'hidden' = 'visible') => {
  const window = eventTarget();
  const document = Object.assign(eventTarget(), { visibilityState });
  const connection: ReturnType<typeof eventTarget> & { type?: string } = eventTarget();
  const globals = {
    window,
    document,
    navigator: { connection },
  } as unknown as ConnectionSignalGlobals;
  return { window, document, connection, globals };
};

describe('watchConnectionSignals', () => {
  const harness = (reconnecting: readonly DaemonId[]) => {
    let emit: ((signal: ConnectionSignal) => void) | undefined;
    let stopped = 0;
    const environment: ConnectionSignalEnvironment = {
      listen: listener => {
        emit = listener;
        return () => {
          stopped += 1;
        };
      },
    };
    const events: string[] = [];
    const targets: ConnectionSignalTargets = {
      reconnecting: () => reconnecting,
      retryNow: daemonId => events.push(`retry ${daemonId}`),
      networkChanged: () => undefined,
      checkLiveness: () => events.push('liveness'),
      askForLife: () => events.push('ask'),
      shown: () => events.push('shown'),
    };
    return {
      environment,
      targets,
      events,
      emit: (signal: ConnectionSignal) => emit?.(signal),
      stopped: () => stopped,
    };
  };

  it('checks liveness and retries every reconnecting daemon on each signal', () => {
    const h = harness([laptop, workstation]);
    watchConnectionSignals(h.environment, h.targets);
    h.emit('online');
    expect(h.events).toEqual(['liveness', `retry ${laptop}`, `retry ${workstation}`]);
    h.events.length = 0;
    h.emit('visible');
    h.emit('network-change');
    expect(h.events).toEqual([
      'shown',
      'liveness',
      `retry ${laptop}`,
      `retry ${workstation}`,
      'liveness',
      `retry ${laptop}`,
      `retry ${workstation}`,
    ]);
  });

  it('asks the held sessions for a sign of life, and no more, when only the browser’s guess about the line moved', () => {
    const h = harness([laptop]);
    let changed = 0;
    watchConnectionSignals(h.environment, { ...h.targets, networkChanged: () => (changed += 1) });
    h.emit('line-estimate');
    expect(h.events).toEqual(['ask', `retry ${laptop}`]);
    expect(changed).toBe(0);
  });

  it('still checks liveness when nothing is reconnecting, and retries nothing', () => {
    const h = harness([]);
    watchConnectionSignals(h.environment, h.targets);
    h.emit('visible');
    expect(h.events).toEqual(['shown', 'liveness']);
  });

  it('R88 retries a reconnecting machine of the real health model at once, on online and on visible', () => {
    for (const signal of ['online', 'visible'] as const) {
      const h = harness([]);
      const asked: DaemonId[] = [];
      const health = new DaemonConnectionHealth(
        { now: () => 0, schedule: () => () => undefined, random: () => 0, isOnline: () => true },
        daemonId => {
          asked.push(daemonId);
          return Promise.resolve();
        },
      );
      health.outage(laptop, { failures: [], daemonAbsent: false, relaysNeverOpened: false });
      watchConnectionSignals(h.environment, {
        ...h.targets,
        reconnecting: () => health.reconnecting(),
        retryNow: daemonId => health.retryNow(daemonId),
      });
      expect(asked).toEqual([]);

      h.emit(signal);

      expect(asked).toEqual([laptop]);
    }
  });

  it('returns how to stop listening', () => {
    const h = harness([laptop]);
    const stop = watchConnectionSignals(h.environment, h.targets);
    expect(h.stopped()).toBe(0);
    stop();
    expect(h.stopped()).toBe(1);
  });
});

describe('browserConnectionSignals', () => {
  it('reports online when the window says the device came back', () => {
    const browser = fakeBrowser();
    const heard: ConnectionSignal[] = [];
    browserConnectionSignals(browser.globals).listen(signal => heard.push(signal));
    browser.window.emit('online');
    expect(heard).toEqual(['online']);
  });

  it('reports visible only when the page came to the foreground', () => {
    const browser = fakeBrowser('hidden');
    const heard: ConnectionSignal[] = [];
    browserConnectionSignals(browser.globals).listen(signal => heard.push(signal));
    browser.document.emit('visibilitychange');
    expect(heard).toEqual([]);
    browser.document.visibilityState = 'visible';
    browser.document.emit('visibilitychange');
    expect(heard).toEqual(['visible']);
    browser.document.visibilityState = 'hidden';
    browser.document.emit('visibilitychange');
    expect(heard).toEqual(['visible']);
  });

  it('reports a new estimate as an estimate where the browser names no type of network (most desktops)', () => {
    const browser = fakeBrowser();
    const heard: ConnectionSignal[] = [];
    browserConnectionSignals(browser.globals).listen(signal => heard.push(signal));
    browser.connection.emit('change');
    expect(heard).toEqual(['line-estimate']);
  });

  it('reports network-change only when the type of network is another one, also across a moment with none', () => {
    const browser = fakeBrowser();
    const heard: ConnectionSignal[] = [];
    const type = (next: string) => {
      browser.connection.type = next;
    };
    type('wifi');
    browserConnectionSignals(browser.globals).listen(signal => heard.push(signal));
    for (const next of ['wifi', 'none', 'wifi', 'none', 'cellular', 'unknown', 'cellular']) {
      type(next);
      browser.connection.emit('change');
    }
    expect(heard).toEqual([
      'line-estimate',
      'line-estimate',
      'line-estimate',
      'line-estimate',
      'network-change',
      'line-estimate',
      'line-estimate',
    ]);
  });

  it('removes all three listeners when stopped', () => {
    const browser = fakeBrowser();
    const heard: ConnectionSignal[] = [];
    const stop = browserConnectionSignals(browser.globals).listen(signal => heard.push(signal));
    expect(browser.window.count('online')).toBe(1);
    expect(browser.document.count('visibilitychange')).toBe(1);
    expect(browser.connection.count('change')).toBe(1);
    stop();
    expect(browser.window.count('online')).toBe(0);
    expect(browser.document.count('visibilitychange')).toBe(0);
    expect(browser.connection.count('change')).toBe(0);
    browser.window.emit('online');
    browser.document.emit('visibilitychange');
    browser.connection.emit('change');
    expect(heard).toEqual([]);
  });

  it('works in a browser with no navigator.connection', () => {
    const browser = fakeBrowser();
    const globals: ConnectionSignalGlobals = { ...browser.globals, navigator: {} };
    const heard: ConnectionSignal[] = [];
    const stop = browserConnectionSignals(globals).listen(signal => heard.push(signal));
    browser.window.emit('online');
    expect(heard).toEqual(['online']);
    expect(() => stop()).not.toThrow();
  });

  it('works with no globals at all', () => {
    const heard: ConnectionSignal[] = [];
    const stop = browserConnectionSignals({}).listen(signal => heard.push(signal));
    expect(() => stop()).not.toThrow();
    expect(heard).toEqual([]);
  });

  it('listens to the real page when given no globals', () => {
    const heard: ConnectionSignal[] = [];
    const stop = browserConnectionSignals().listen(signal => heard.push(signal));
    try {
      window.dispatchEvent(new Event('online'));
      expect(heard).toEqual(['online']);
    } finally {
      stop();
    }
    window.dispatchEvent(new Event('online'));
    expect(heard).toEqual(['online']);
  });
});

describe('watchConnectionSignals, when the device changes networks', () => {
  it.each<[ConnectionSignal, boolean]>([
    ['online', true],
    ['network-change', true],
    ['visible', false],
    ['line-estimate', false],
  ])('should tell the peer-to-peer carrier about %s: %s', (signal, expected) => {
    // Arrange
    let emit: ((fired: ConnectionSignal) => void) | undefined;
    let changed = 0;
    watchConnectionSignals(
      {
        listen: listener => {
          emit = listener;
          return () => undefined;
        },
      },
      {
        reconnecting: () => [],
        retryNow: () => undefined,
        checkLiveness: () => undefined,
        askForLife: () => undefined,
        shown: () => undefined,
        networkChanged: () => {
          changed += 1;
        },
      },
    );

    // Act
    emit?.(signal);

    // Assert
    expect(changed === 1).toBe(expected);
  });

  it('should still act on a network change when nothing listens for one', () => {
    // Arrange
    let emit: ((fired: ConnectionSignal) => void) | undefined;
    let checked = 0;
    watchConnectionSignals(
      {
        listen: listener => {
          emit = listener;
          return () => undefined;
        },
      },
      {
        reconnecting: () => [],
        retryNow: () => undefined,
        networkChanged: () => undefined,
        checkLiveness: () => (checked += 1),
        askForLife: () => undefined,
        shown: () => undefined,
      },
    );

    // Act
    emit?.('network-change');

    // Assert
    expect(checked).toBe(1);
  });
});
