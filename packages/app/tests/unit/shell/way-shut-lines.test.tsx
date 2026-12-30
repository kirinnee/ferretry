import { afterEach, describe, expect, test } from 'bun:test';
import type { WayShut, WayShutSource } from '../../../src/connect/way-shut.ts';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { MachineOfflineLine, SettingsOfflineLine } from '../../../src/shell/settings-offline-line.tsx';
import { interact, type Mounted, mount } from '../../support/dom.ts';

/**
 * WHEN ONLY THE WAY A PERSON CHOSE GETS NO ANSWER, the settings line (and the same line over any page) does not call the
 * machine offline: it says what this device can say, and its first press tries another way (`connect/way-shut.ts`).
 */

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** A source whose one fact the test moves by hand, counting the claims the lines make. */
function source(first: WayShut | undefined) {
  let way = first;
  const listeners = new Set<() => void>();
  const claims = { open: 0 };
  const held: WayShutSource = {
    of: () => way,
    subscribe: (_daemon, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    claim: () => {
      claims.open += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        claims.open -= 1;
      };
    },
  };
  return {
    held,
    claims,
    set(next: WayShut | undefined) {
      way = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

const pressed: string[] = [];
const tunnel = (): WayShut => ({
  choice: 'Tunnel only',
  act: { label: 'Back to Relay', run: () => void pressed.push('relay') },
});

const shell = (wayShut: WayShutSource | undefined): ShellModel =>
  ({
    runtime: {
      wayShut,
      daemons: { get: (id: string) => (id === 'd1' ? { daemon: 'd1', machine: 'Nova' } : undefined) },
      retryReads: () => void pressed.push('look'),
    },
  }) as unknown as ShellModel;

const buttons = (): string[] =>
  [...(view?.container.querySelectorAll('button') ?? [])].map(button => button.textContent ?? '');

describe('the settings line says what this device can truly say', () => {
  test('with no source (Connections off) it says what it always said, and offers only Look again now', async () => {
    view = await mount(
      <ShellContext.Provider value={shell(undefined)}>
        <SettingsOfflineLine machine="Nova" daemon="d1" onLookAgain={() => undefined} />
      </ShellContext.Provider>,
    );
    expect(view.container.textContent).toContain(
      'Nova is offline. Settings kept on it can’t be read or changed until it is back.',
    );
    expect(buttons()).toEqual(['Look again now']);
  });

  test('a source that knows nothing of this machine (really off, nothing measured) changes nothing', async () => {
    view = await mount(
      <ShellContext.Provider value={shell(source(undefined).held)}>
        <SettingsOfflineLine machine="Nova" daemon="d1" onLookAgain={() => undefined} />
      </ShellContext.Provider>,
    );
    expect(view.container.textContent).toContain('Nova is offline.');
    expect(buttons()).toEqual(['Look again now']);
  });

  test('over a narrowed way: the first sentence, never "offline", and the press stands first', async () => {
    pressed.length = 0;
    const fact = source(tunnel());
    view = await mount(
      <ShellContext.Provider value={shell(fact.held)}>
        <SettingsOfflineLine machine="Nova" daemon="d1" onLookAgain={() => undefined} />
      </ShellContext.Provider>,
    );
    const text = view.container.textContent ?? '';
    expect(text).toContain('This device can’t reach Nova over “Tunnel only”. Nova may be on: try another way.');
    expect(text).not.toContain('offline');
    expect(buttons()).toEqual(['Back to Relay', 'Look again now']);
    expect(fact.claims.open).toBe(1);
    await interact(async () => view?.container.querySelector<HTMLButtonElement>('[data-way-shut-act]')?.click());
    expect(pressed).toEqual(['relay']);
  });

  test('after the press it says Trying and offers no press, then says what it always said when that is over', async () => {
    const fact = source(tunnel());
    view = await mount(
      <ShellContext.Provider value={shell(fact.held)}>
        <SettingsOfflineLine machine="Nova" daemon="d1" onLookAgain={() => undefined} />
      </ShellContext.Provider>,
    );
    await interact(async () => fact.set({ choice: 'Tunnel only', trying: 'Relay' }));
    expect(view.container.textContent).toContain('Trying Relay…');
    expect(view.container.textContent).not.toContain('offline');
    expect(buttons()).toEqual(['Look again now']);
    await interact(async () => fact.set(undefined));
    expect(view.container.textContent).toContain('Nova is offline.');
    expect(buttons()).toEqual(['Look again now']);
  });

  test('the plugin’s own line is told to stand down while the line stands, and may come back when it goes', async () => {
    const fact = source(tunnel());
    view = await mount(
      <ShellContext.Provider value={shell(fact.held)}>
        <SettingsOfflineLine machine="Nova" daemon="d1" onLookAgain={() => undefined} />
      </ShellContext.Provider>,
    );
    expect(fact.claims.open).toBe(1);
    await view.unmount();
    view = null;
    expect(fact.claims.open).toBe(0);
  });
});

describe('the same line over another page adds what that page can say about itself', () => {
  test('the ferret list: its ferrets show when it answers, only while the way is not being tried', async () => {
    const fact = source(tunnel());
    view = await mount(
      <ShellContext.Provider value={shell(fact.held)}>
        <MachineOfflineLine
          daemon="d1"
          away
          words={name => `${name} is offline. The ferret list can’t be read until it is back.`}
          shutTail=" Its ferrets show when it answers."
        />
      </ShellContext.Provider>,
    );
    expect(view.container.textContent).toContain(
      'This device can’t reach Nova over “Tunnel only”. Nova may be on: try another way. Its ferrets show when it answers.',
    );
    await interact(async () => fact.set({ choice: 'Tunnel only', trying: 'Relay' }));
    expect(view.container.textContent).toContain('Trying Relay…');
    expect(view.container.textContent).not.toContain('Its ferrets show');
  });

  test('a machine that is really off keeps the list’s own sentence', async () => {
    view = await mount(
      <ShellContext.Provider value={shell(source(undefined).held)}>
        <MachineOfflineLine
          daemon="d1"
          away
          words={name => `${name} is offline. The ferret list can’t be read until it is back.`}
          shutTail=" Its ferrets show when it answers."
        />
      </ShellContext.Provider>,
    );
    expect(view.container.textContent).toContain('Nova is offline. The ferret list can’t be read until it is back.');
  });
});
