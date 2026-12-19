/**
 * THE LINK-MODE PORT (`contract/link-mode.ts`): a reader that subscribed before Connections published still hears the
 * mode, and a withdrawn port puts every reader back on 'normal'.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { type LinkMode, type LinkModePort, linkModePort, publishLinkMode } from '../../../contract/index.ts';

/** A port a test can move by hand. */
function movable(initial: LinkMode = 'normal') {
  let mode = initial;
  const listeners = new Set<() => void>();
  const port: LinkModePort = {
    linkMode: () => mode,
    subscribe: listener => (listeners.add(listener), () => void listeners.delete(listener)),
  };
  return {
    port,
    listeners,
    set(next: LinkMode) {
      mode = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

const withdraws: Array<() => void> = [];
const publish = (port: LinkModePort) => {
  const withdraw = publishLinkMode(port);
  withdraws.push(withdraw);
  return withdraw;
};
afterEach(() => {
  while (withdraws.length > 0) withdraws.pop()?.();
});

describe('the link-mode port', () => {
  test('before anything is published a reader hears normal and nothing changes', () => {
    const heard: LinkMode[] = [];
    const stop = linkModePort().subscribe(() => heard.push(linkModePort().linkMode()));
    expect(linkModePort().linkMode()).toBe('normal');
    stop();
    expect(heard).toEqual([]);
  });

  test('a subscription made before publication hears the later mode change', () => {
    const heard: LinkMode[] = [];
    const stop = linkModePort().subscribe(() => heard.push(linkModePort().linkMode()));
    const live = movable();
    publish(live.port);
    live.set('saver');
    expect(heard).toEqual(['saver']);
    stop();
  });

  test('publishing a mode that differs from what a reader last saw tells it', () => {
    const heard: LinkMode[] = [];
    const stop = linkModePort().subscribe(() => heard.push(linkModePort().linkMode()));
    publish(movable('saver').port);
    expect(heard).toEqual(['saver']);
    expect(linkModePort().linkMode()).toBe('saver');
    stop();
  });

  test('withdrawing puts readers back to normal and tells them', () => {
    const live = movable('saver');
    const withdraw = publish(live.port);
    const heard: LinkMode[] = [];
    const stop = linkModePort().subscribe(() => heard.push(linkModePort().linkMode()));
    withdraw();
    expect(linkModePort().linkMode()).toBe('normal');
    expect(heard).toEqual(['normal']);
    // A withdrawn port's later changes reach nobody.
    live.set('normal');
    live.set('saver');
    expect(heard).toEqual(['normal']);
    expect(live.listeners.size).toBe(0);
    stop();
  });

  test('a later publication replaces the earlier one, and the earlier one withdrawing later changes nothing', () => {
    const first = movable();
    const second = movable();
    const withdrawFirst = publish(first.port);
    publish(second.port);
    const heard: LinkMode[] = [];
    const stop = linkModePort().subscribe(() => heard.push(linkModePort().linkMode()));
    first.set('saver');
    expect(heard).toEqual([]);
    second.set('saver');
    expect(heard).toEqual(['saver']);
    withdrawFirst();
    expect(linkModePort().linkMode()).toBe('saver');
    stop();
  });

  test('a stopped subscription is not told, and the port is dropped when none is left', () => {
    const live = movable();
    publish(live.port);
    const heard: LinkMode[] = [];
    const stop = linkModePort().subscribe(() => heard.push('saver'));
    expect(live.listeners.size).toBe(1);
    stop();
    expect(live.listeners.size).toBe(0);
    live.set('saver');
    expect(heard).toEqual([]);
  });
});
