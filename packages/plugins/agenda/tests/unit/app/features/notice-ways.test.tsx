/**
 * THE WAYS BESIDE A PROGRAM'S NOTICE, drawn by the item's real page: an item raised by Logins (its raiser is the plugin's own, a ferret cannot write it)
 * holds one quiet link per page of Settings it speaks of, built from the route of THIS computer; the same words raised by a ferret, and a Logins item
 * that speaks of no page, hold none. The words themselves stay plain.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { waysOf } from '../../../../app/features/agenda/ask-renderers.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const WORDS = [
  'To keep a login out, for example one of a company, open it in Settings › Logins and turn off "Allow automatic moves".',
  'To let them hold a move, open Settings › Warden and untick "Stop its background jobs if they are in the way".',
].join('\n');

const drawn = async (over: Record<string, unknown>) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, {
    type: 'notice',
    title: 'Ferrets may now move between your logins',
    why: 'Nothing to do.',
    context: WORDS,
    raisedBy: 'daemon',
    raiser: 'logins',
    ...over,
  } as never);
  const table = tableOf(world);
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
  await spin(20);
  return mounted.container;
};

const waysIn = (root: ParentNode): readonly string[] =>
  [...root.querySelectorAll<HTMLAnchorElement>('[data-notice-way]')].map(
    a =>
      `${a.dataset.noticeWay ?? ''} ${a.textContent ?? ''} ${a.getAttribute('href')?.replace(/^\/d\/[^/]+/u, '') ?? ''}`,
  );

describe('the ways beside the notice about automatic moves', () => {
  it('holds a link to Logins and one to the Warden, of this computer, and keeps the words plain', async () => {
    const root = await drawn({ raiseKey: 'logins.moves-allowed' });
    expect(waysIn(root)).toEqual([
      'logins Open Settings › Logins /settings/logins/logins',
      'warden Open Settings › Warden /settings/warden',
    ]);
    expect(root.textContent).toContain('open it in Settings › Logins and turn off');
    expect(root.querySelectorAll('a[target="_blank"]').length).toBe(0);
  });

  it.each(['logins.moves-jobs', 'logins.moves-stop-jobs'])(
    'holds the Warden alone for the line about jobs (%s)',
    async key => {
      expect(waysIn(await drawn({ raiseKey: key }))).toEqual(['warden Open Settings › Warden /settings/warden']);
    },
  );

  it('holds the Logins page for the sign-in that is asked for ahead of time (raised with no key)', async () => {
    expect(waysIn(await drawn({ raiseKey: null, type: 'agenda' }))).toEqual([
      'logins Open Settings › Logins /settings/logins/logins',
    ]);
  });

  it('holds none for the same words raised by a ferret, and none for a Logins item that names no page', async () => {
    expect(waysIn(await drawn({ raiseKey: 'logins.moves-allowed', raisedBy: 'agent', raiser: undefined }))).toEqual([]);
    await mounted?.unmount();
    expect(waysIn(await drawn({ raiseKey: 'logins.ended:claude-4:3' }))).toEqual([]);
  });
});

describe('who decides the ways', () => {
  it('is the raiser and the key, never the words', () => {
    expect(waysOf({ raiser: 'logins', raisedBy: 'daemon', raiseKey: 'logins.moves-allowed' })).toEqual([
      'logins',
      'warden',
    ]);
    expect(waysOf({ raiser: 'logins', raisedBy: 'agent', raiseKey: 'logins.moves-allowed' })).toEqual([]);
    expect(waysOf({ raiser: 'tools', raisedBy: 'daemon', raiseKey: 'logins.moves-allowed' })).toEqual([]);
    expect(waysOf({ raiser: 'logins', raisedBy: 'daemon', raiseKey: 'logins.moves-allowed-x' })).toEqual([]);
    expect(waysOf({})).toEqual([]);
  });
});
