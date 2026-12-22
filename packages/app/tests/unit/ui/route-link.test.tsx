import { describe, expect, it } from 'bun:test';
import { RouteLink } from '../../../src/ui/route-link.tsx';
import { interact, mount } from '../../support/dom.ts';

const click = (target: EventTarget, init: MouseEventInit = {}): boolean =>
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));

describe('RouteLink', () => {
  it('handles a plain primary click in-app and prevents the navigation', async () => {
    const navigated: string[] = [];
    const { container } = await mount(
      <RouteLink to="/d/alpha/warden" onNavigate={to => navigated.push(to)}>
        Warden
      </RouteLink>,
    );
    const link = container.querySelector('a') as HTMLAnchorElement;

    let defaultAllowed = true;
    await interact(() => {
      defaultAllowed = click(link);
    });

    expect(navigated).toEqual(['/d/alpha/warden']);
    expect(defaultAllowed).toBe(false);
  });

  it('lets every open-in-a-new-tab gesture fall through to the browser untouched', async () => {
    const navigated: string[] = [];
    const { container } = await mount(
      <RouteLink to="/d/alpha/warden" onNavigate={to => navigated.push(to)}>
        Warden
      </RouteLink>,
    );
    const link = container.querySelector('a') as HTMLAnchorElement;

    for (const modifier of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      let defaultAllowed = false;
      await interact(() => {
        defaultAllowed = click(link, modifier);
      });
      expect(defaultAllowed).toBe(true);
    }

    expect(navigated).toEqual([]);
  });

  it('still calls a caller-supplied onClick after navigating', async () => {
    const order: string[] = [];
    const { container } = await mount(
      <RouteLink to="/d/alpha" onNavigate={() => order.push('navigate')} onClick={() => order.push('click')}>
        Sessions
      </RouteLink>,
    );

    await interact(() => click(container.querySelector('a') as HTMLAnchorElement));

    expect(order).toEqual(['navigate', 'click']);
  });

  it('leaves the click alone when the host supplies no navigation effect (the shell’s link handler takes it)', async () => {
    const { container } = await mount(<RouteLink to="/d/alpha">Sessions</RouteLink>);
    let defaultAllowed = false;

    await interact(() => {
      defaultAllowed = click(container.querySelector('a') as HTMLAnchorElement);
    });

    expect(defaultAllowed).toBe(true);
  });
});
