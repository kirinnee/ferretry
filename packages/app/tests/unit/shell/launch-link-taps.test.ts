import { describe, expect, test } from 'bun:test';
import type { AddressTaker } from '../../../src/router/address.ts';
import { openLaunchLink } from '../../../src/shell/launch-link-taps.tsx';
import type { ShellRuntime } from '../../../src/shell/runtime.ts';

/**
 * What opening one tapped link does, with every collaborator a recording stand-in: the route table's say, the same link
 * again, the unsaved-changes question, and the order (the fragment is taken only once the page may be left).
 */

const CODE = '#v1;code=fy_example_not_a_key';

function setup(known: (pathname: string) => boolean, here: string, recent = false) {
  const log: string[] = [];
  const runtime = {
    address: {
      recentlyTaken: () => recent,
      arrive: (pathname: string) => {
        log.push(`arrive ${pathname}`);
        return '';
      },
    } as unknown as AddressTaker,
  } as unknown as ShellRuntime;
  const input = (leave: (proceed: () => void) => void) => ({
    runtime,
    routes: { parse: (pathname: string) => ({ kind: known(pathname) ? 'screen' : 'not-found' }) } as never,
    navigate: (to: string) => void log.push(`navigate ${to}`),
    leave,
    here: () => here,
  });
  return { log, input };
}

describe('openLaunchLink', () => {
  test('a known path: the fragment is taken, then the router moves to the path and query only', () => {
    const { log, input } = setup(() => true, '/app/');
    openLaunchLink(
      { pathname: '/pair', search: '?x=1', hash: CODE },
      input(proceed => proceed()),
    );
    expect(log).toEqual(['arrive /pair', 'navigate /pair?x=1']);
    expect(log.join(' ')).not.toContain('v1;');
  });

  test('a path the app does not know opens nothing and takes nothing', () => {
    const { log, input } = setup(() => false, '/app/');
    openLaunchLink(
      { pathname: '/no/such', search: '', hash: CODE },
      input(proceed => proceed()),
    );
    expect(log).toEqual([]);
  });

  test('the same link again while its page is on screen is dropped; on another page it still opens', () => {
    const on = setup(() => true, '/pair', true);
    openLaunchLink(
      { pathname: '/pair', search: '', hash: CODE },
      on.input(proceed => proceed()),
    );
    expect(on.log).toEqual([]);
    const away = setup(() => true, '/app/', true);
    openLaunchLink(
      { pathname: '/pair', search: '', hash: CODE },
      away.input(proceed => proceed()),
    );
    expect(away.log).toEqual(['arrive /pair', 'navigate /pair']);
  });

  test('a page with unsaved changes asks first: on Stay nothing is taken or moved, on Leave it opens', () => {
    const stay = setup(() => true, '/d/d1/settings');
    openLaunchLink(
      { pathname: '/pair', search: '', hash: CODE },
      stay.input(() => {}),
    );
    expect(stay.log).toEqual([]);
    let proceed: (() => void) | undefined;
    const leave = setup(() => true, '/d/d1/settings');
    openLaunchLink(
      { pathname: '/pair', search: '', hash: CODE },
      leave.input(next => {
        proceed = next;
      }),
    );
    expect(leave.log).toEqual([]);
    proceed?.();
    expect(leave.log).toEqual(['arrive /pair', 'navigate /pair']);
  });
});
