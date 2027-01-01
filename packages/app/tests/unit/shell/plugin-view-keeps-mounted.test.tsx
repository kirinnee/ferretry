import { afterEach, describe, expect, test } from 'bun:test';
import { useEffect, useState } from 'react';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { PluginView } from '../../../src/shell/views.tsx';
import { installManualClock } from '../../../src/testing/manual-clock.ts';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';

/**
 * A plugin view that has ALREADY drawn stays mounted when its daemon goes quiet (a dropped or reconnecting carrier).
 * The old shell returned the bare fallback while the plugin was blocked, which unmounted the whole view (the chat's
 * composer included) and mounted a fresh one on return: attachments chips lost, every mount effect run again.
 */

const FALLBACK_ID = 'fallback';
let mounts = 0;

/** A stand-in for the conversation's composer: a mount effect and a chip the person added (local state). */
function Composer() {
  const [chips, setChips] = useState<readonly string[]>([]);
  useEffect(() => {
    mounts += 1;
  }, []);
  return (
    <div data-composer>
      <button type="button" data-add onClick={() => setChips(current => [...current, 'photo.png'])}>
        add
      </button>
      <ul data-chips>
        {chips.map(chip => (
          <li key={chip}>{chip}</li>
        ))}
      </ul>
    </div>
  );
}

/** A runtime whose one plugin can be flipped between ready and blocked, announcing each change as the real one does. */
interface Standing {
  /** The one line the shell would show (`blockedLine`); `undefined` is ready. */
  readonly line: string | undefined;
  /** Whether the daemon has not answered yet (`waiting`). */
  readonly waiting?: boolean;
  /** The connection kind; `connected` unless the carrier dropped. */
  readonly connection?: 'connected' | 'unreachable';
}
const READY: Standing = { line: undefined };
const DROPPED: Standing = { line: 'This device cannot reach this daemon yet.', connection: 'unreachable' };
const RECONNECTING: Standing = { line: 'Checking what this daemon offers…', waiting: true };
const OFF: Standing = { line: 'Conversation is off on this daemon.' };
const MISMATCH: Standing = { line: 'Reload the app to use Conversation.' };
const REFUSED: Standing = {
  line: 'This machine no longer accepts this browser — it was removed, or went unused for too long. Pair it again to keep using it.',
};

function fakeShell(initial: Standing) {
  let standing = initial;
  let version = 0;
  const listeners = new Set<() => void>();
  const half = { kind: 'ready', screens: { chat: Composer } };
  const runtime = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    titleOf: () => 'Conversation',
    blockedLine: () => standing.line,
    waiting: () => standing.waiting === true,
    connection: () => ({ kind: standing.connection ?? 'connected' }),
    reach: () => ({}),
    place: () => null,
    half: () => (standing.line === undefined ? half : undefined),
  };
  return {
    shell: { runtime } as unknown as ShellModel,
    set: (next: Standing) => {
      standing = next;
      version += 1;
      for (const listener of listeners) listener();
    },
  };
}

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  mounts = 0;
});

const view = (shell: ShellModel, fallback = true) => (
  <ShellContext.Provider value={shell}>
    <PluginView
      daemon="d1"
      plugin="conversation"
      section="screens"
      id="chat"
      props={{}}
      fallback={fallback ? <p data-fallback={FALLBACK_ID}>fallback</p> : undefined}
    />
  </ShellContext.Provider>
);

const chipCount = (): number => mounted?.container.querySelectorAll('[data-chips] li').length ?? -1;
const fallbackShown = (): boolean => mounted?.container.querySelector(`[data-fallback="${FALLBACK_ID}"]`) !== null;
const composerShown = (): boolean => mounted?.container.querySelector('[data-composer]') !== null;

/** Draws the view ready and adds one chip, so a remount would show as a lost chip and a second mount effect. */
const drawnWithChip = async (world: ReturnType<typeof fakeShell>): Promise<void> => {
  mounted = await mount(view(world.shell));
  await interact(() => must(mounted?.container.querySelector<HTMLElement>('[data-add]'), 'add button').click());
  expect(chipCount()).toBe(1);
  expect(mounts).toBe(1);
};

describe('PluginView keeps a drawn view mounted while its daemon is only quiet', () => {
  test('mounts once across ready -> connection lost -> reconnecting -> ready and keeps a chip', async () => {
    const world = fakeShell(READY);
    await drawnWithChip(world);

    await interact(() => world.set(DROPPED));
    // The view is still there, with its chip, and the reason is said beside it; the fallback never replaced it.
    expect(composerShown()).toBe(true);
    expect(chipCount()).toBe(1);
    expect(fallbackShown()).toBe(false);
    expect(mounted?.container.textContent).toContain('cannot reach this daemon');

    await interact(() => world.set(RECONNECTING));
    expect(composerShown()).toBe(true);
    expect(chipCount()).toBe(1);
    expect(mounted?.container.textContent).toContain('Checking what this daemon offers');

    await interact(() => world.set(READY));
    expect(mounts).toBe(1);
    expect(chipCount()).toBe(1);
    expect(mounted?.container.textContent).not.toContain('cannot reach');
  });

  test('a plugin that never drew still shows the fallback while waiting', async () => {
    const world = fakeShell(RECONNECTING);
    mounted = await mount(view(world.shell));
    expect(fallbackShown()).toBe(true);
    expect(composerShown()).toBe(false);
    expect(mounts).toBe(0);
  });
});

describe('a page stands the moment its machine has said what it offers', () => {
  const loaders = (): number => mounted?.container.querySelectorAll('[data-loading]').length ?? -1;

  test.each([
    ['before its loader was seen', 100],
    ['just after its loader was seen', 350],
    ['long after', 5_000],
  ])('%s, and the loader goes with the wait', async (_name, waited) => {
    const clock = installManualClock();
    try {
      const world = fakeShell(RECONNECTING);
      mounted = await mount(view(world.shell, false));
      const loader = must(mounted.container.querySelector<HTMLElement>('[data-loading="page"]'), 'the loader');
      // Invisible until a wait is worth a loader: an answer before that shows none.
      expect(loader.style.getPropertyValue('--loading-delay')).toBe('300ms');
      await interact(() => clock.advance(waited));
      await interact(() => world.set(READY));
      expect([composerShown(), loaders()]).toEqual([true, 0]);
    } finally {
      clock.restore();
    }
  });

  test('a wait that ends and begins again has one loader', async () => {
    const world = fakeShell(RECONNECTING);
    mounted = await mount(view(world.shell, false));
    await interact(() => world.set(OFF));
    expect(loaders()).toBe(0);
    await interact(() => world.set(RECONNECTING));
    expect(loaders()).toBe(1);
  });
});

describe('PluginView still swaps a drawn view for the fallback when the block is a verdict', () => {
  for (const [name, verdict] of [
    ['the plugin is disabled on the daemon', OFF],
    ['the app and daemon disagree on a version or contract', MISMATCH],
    ['the machine no longer accepts this device', REFUSED],
  ] as const) {
    test(`unmounts when ${name}, and does not come back stale after a later connection drop`, async () => {
      const world = fakeShell(READY);
      await drawnWithChip(world);

      await interact(() => world.set(verdict));
      expect(composerShown()).toBe(false);
      expect(fallbackShown()).toBe(true);

      // A verdict is not undone by the link dropping afterwards: the revoked view is gone for good until it draws fresh.
      await interact(() => world.set(DROPPED));
      expect(composerShown()).toBe(false);
      expect(fallbackShown()).toBe(true);

      await interact(() => world.set(READY));
      expect(mounts).toBe(2);
      expect(chipCount()).toBe(0);
    });
  }
});
