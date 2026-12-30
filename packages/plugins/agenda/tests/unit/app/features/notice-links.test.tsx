/**
 * A NOTICE'S WORDS THAT NAME A PAGE OF SETTINGS, DRAWN BY THE ITEM'S REAL PAGE. The text is what Logins' notice really makes (its own rows end at the
 * text): the page must hold a real anchor to each address, and a press must stay in the app: no new tab.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, ShellContext } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const LOGINS = '/d/fy_daemon_machine-1/settings/logins/logins';
const WARDEN = '/d/fy_daemon_machine-1/settings/warden';
const CONTEXT = [
  'You never set this for these logins, so they are allowed from then on:',
  '- home',
  '- work',
  'If you had switched one off before, switch it off once more.',
  `To keep a login out, for example one of a company, open it in [Settings › Logins](${LOGINS}) and turn off "Allow automatic moves".`,
  `Background jobs that hold a move are stopped after five minutes, also from then on. The ferret is told how to start them again. To let them hold a move, open [Settings › Warden](${WARDEN}) and untick "Stop its background jobs if they are in the way".`,
].join('\n');

/** A shell that pairs with the computer the links name (and knows nothing else): the shell's own links take a press only for a paired one. */
const PAIRED = 'fy_daemon_machine-1';
const shellOf = (paired: readonly string[]) =>
  ({
    runtime: new Proxy(
      {
        daemons: { get: (id: string) => (paired.includes(id) ? { id } : undefined) },
        subscribe: () => () => undefined,
      },
      { get: (own, key) => (key in own ? Reflect.get(own, key) : () => undefined) },
    ),
  }) as never;

const drawn = async (paired: readonly string[] = [PAIRED]) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, {
    type: 'notice',
    title: 'Ferrets may now move between your logins',
    why: 'Nothing to do. From Wed 6:13 AM PST on, when a login is used up or its sign-in ends, the Warden moves its ferrets to another login of the same tool with room.',
    context: CONTEXT,
    raiser: 'logins',
  } as never);
  const table = tableOf(world);
  mounted = await mountShell(
    <ShellContext.Provider value={shellOf(paired)}>
      <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
    </ShellContext.Provider>,
  );
  await spin(20);
  return mounted.container;
};

const anchor = (root: ParentNode, href: string): HTMLAnchorElement | null =>
  root.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);

describe('the notice about automatic moves, drawn by the item page', () => {
  it('holds a real anchor to the page of the logins and one to the Warden', async () => {
    const root = await drawn();
    expect(anchor(root, LOGINS)?.textContent).toBe('Settings › Logins');
    expect(anchor(root, WARDEN)?.textContent).toBe('Settings › Warden');
  });

  it('stays in the app on a press: the anchor opens no new tab, so the shell’s own links take the click', async () => {
    const root = await drawn();
    for (const href of [LOGINS, WARDEN]) {
      const link = anchor(root, href);
      expect([href, link?.getAttribute('target') ?? '']).toEqual([href, '']);
    }
  });

  it('keeps the outside anchor for a computer this device never paired: the shell would hand that press to the browser, and the page would load anew', async () => {
    const root = await drawn([]);
    for (const href of [LOGINS, WARDEN])
      expect([href, anchor(root, href)?.getAttribute('target') ?? '']).toEqual([href, '_blank']);
  });
});
