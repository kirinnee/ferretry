/**
 * The machine's own Requests in the Inbox without an Agenda: a code, an approval on the phone, a held setting, a login that ended … Each stands once
 * among what the ferrets ask, with Later (and Put away where the machine allows it), and nothing the owner could mistake for having answered. With
 * the Agenda on this address goes on to the Agenda's page, which is then the Inbox.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { publishRequestCards, requestOpens, STOOD_STILL } from '@ferretry/app';
import { WithAppHooks, interact, type Mounted, mount, must, noteClientDaemon } from '@ferretry/app/testing';
import { WaitingScreen } from '../../../app/features/asks/waiting-screen.tsx';
import { KINDS, requestRow, rowsWorld } from './request-fixtures.ts';

let mounted: Mounted | undefined;
const still = STOOD_STILL.ms;
beforeEach(() => {
  // Nothing is laid out here, so no button can move: the page looks for that every 100 ms, a real wait when this process stands still so long.
  STOOD_STILL.ms = 0;
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  STOOD_STILL.ms = still;
});

const AGENDA_ON = {
  'ferrets.needs-you': { subscribe: () => () => undefined, watch: () => () => undefined, needing: () => new Map() },
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 60; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const ALL = Object.values(KINDS);

const draw = async (
  open = ALL,
  ended: typeof ALL = [],
  later: typeof ALL = [],
  ferrets: readonly { id: string; name: string }[] = [],
) => {
  const world = rowsWorld({ open, ended, later }, undefined, ferrets);
  noteClientDaemon(world.client, 'alpha');
  mounted = await mount(
    <WithAppHooks provided={{}}>
      <WaitingScreen client={world.client} daemon="alpha" />
    </WithAppHooks>,
  );
  await settle();
  return { world, root: mounted.container };
};

const waiting = (root: Element): (string | null)[] =>
  [...root.querySelectorAll('[data-request-row]')].map(each => each.getAttribute('data-request')).sort();
const rowOf = (root: Element, id: string): Element =>
  must(root.querySelector(`[data-request="${id}"]`), `the row of ${id}`);
const buttons = (row: Element): string[] =>
  [...row.querySelectorAll('button')].map(each => each.textContent?.trim() ?? '');

const press = async (within: Element, text: string): Promise<void> => {
  await interact(() =>
    must(
      [...within.querySelectorAll('button')].find(each => each.textContent?.trim() === text),
      text,
    ).click(),
  );
  await settle();
};

describe('the machine’s own Requests, with the Agenda off', () => {
  it('stand each once and are all in the number of the group, with Later on each and never a one-tap Got it', async () => {
    const { root } = await draw(ALL, [], [], [{ id: 'ferret-1', name: 'ms-98' }]);
    expect(waiting(root)).toEqual(ALL.map(row => row.id).sort() as string[]);
    // The count stands in the one line on top (no second title over the group).
    expect(root.querySelector('[data-requests-line]')?.textContent).toBe(`Requests ${String(ALL.length)}`);
    expect(root.querySelector('h2')).toBeNull();
    for (const row of ALL) expect(buttons(rowOf(root, row.id)), row.title).toContain('Later');
    const away = ALL.filter(row => buttons(rowOf(root, row.id)).includes('Put away')).map(row => row.id);
    expect(away).toEqual([KINDS.endedLogin.id, KINDS.github.id]);
    expect(root.textContent).not.toContain('Got it');
    expect(rowOf(root, KINDS.allow.id).textContent).toContain('Ms-98 · ');
    for (const row of ALL.filter(each => each.id !== KINDS.allow.id))
      expect(rowOf(root, row.id).textContent, row.title).not.toContain('Ms-98');
  });

  it('Later puts one in the closed fold until tomorrow 9 AM and says it once; Bring back puts it on top again', async () => {
    const { world, root } = await draw();
    await press(rowOf(root, KINDS.phone.id), 'Later');
    const sent = world.calls.filter(call => call.route === 'POST /v1/requests/:id/later');
    expect(sent.map(call => call.params)).toEqual([{ id: KINDS.phone.id }]);
    const until = (sent[0]?.body as { until: string } | undefined)?.until ?? '';
    expect(new Date(until).getHours()).toBe(9);
    expect(Date.parse(until)).toBeGreaterThan(Date.now());
    expect(waiting(root)).not.toContain(KINDS.phone.id);
    const fold = must(root.querySelector('[data-requests-later]'), 'the fold') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.textContent).toMatch(/Later \(1\)[\s\S]*Back Tomorrow, 9:00 AM/u);
    world.refuse = 'the machine did not answer';
    await press(fold, 'Bring back');
    expect(fold.querySelector('[data-request-failed]')?.textContent).toContain('the machine did not answer');
    await press(fold, 'Bring back');
    expect(world.calls.filter(call => call.route === 'POST /v1/requests/:id/later').at(-1)?.body).toEqual({
      until: null,
    });
    expect(root.querySelector('[data-requests-later]')).toBeNull();
    expect(waiting(root)).toContain(KINDS.phone.id);
  });

  it('Put away takes an ended login off the page and says so to the daemon', async () => {
    const { world, root } = await draw();
    await press(rowOf(root, KINDS.endedLogin.id), 'Put away');
    expect(
      world.calls.filter(call => call.route === 'POST /v1/requests/:id/put-away').map(call => call.params),
    ).toEqual([{ id: KINDS.endedLogin.id }]);
    expect(waiting(root)).not.toContain(KINDS.endedLogin.id);
  });

  it('says why it stands there, why a Later was refused, and what ended lately in a fold of its own that is in no number', async () => {
    const gone = requestRow('A30', { state: 'answered', title: 'An old approval', summary: 'It was approved.' });
    const over = requestRow('A31', { state: 'dismissed', title: 'A code that ran out' });
    const asked = requestRow('A50', { title: 'Needs words', summary: 'The deploy waits for the code.' });
    const { world, root } = await draw([asked], [gone, over]);
    expect(rowOf(root, 'A50').textContent).toContain('The deploy waits for the code.');
    world.refuse = 'the machine did not answer';
    await press(rowOf(root, 'A50'), 'Later');
    expect(rowOf(root, 'A50').querySelector('[data-request-failed]')?.textContent).toContain(
      'the machine did not answer',
    );
    expect(root.querySelector('[data-requests-line]')?.textContent).toBe('Requests 1');
    const fold = must(root.querySelector('[data-requests-ended]'), 'the fold');
    expect(fold.querySelector('summary')?.textContent).toBe('Done (2)');
    expect(fold.textContent).toMatch(
      /An old approval[\s\S]*Answered[\s\S]*It was approved\.[\s\S]*A code that ran out[\s\S]*Ended/u,
    );
  });

  it('opens the card on top of a Request that has one, and the row itself of any other', async () => {
    await interact(() => publishRequestCards('alpha', [KINDS.phone.id]));
    const { root } = await draw([KINDS.phone, KINDS.held]);
    await press(rowOf(root, KINDS.phone.id), 'Open');
    expect(requestOpens.take('alpha')).toBe(KINDS.phone.id);
    await press(rowOf(root, KINDS.held.id), 'Open');
    expect(requestOpens.take('alpha')).toBeUndefined();
    expect(buttons(rowOf(root, KINDS.held.id))).toContain('Close');
    await interact(() => publishRequestCards('alpha', []));
  });

  it('hears of a new one without a reload, and says plainly what could not be read', async () => {
    const { world, root } = await draw([KINDS.code]);
    world.rows = { ...world.rows, open: [KINDS.code, KINDS.allow, { nope: true } as never], moreOpen: true };
    await interact(() => world.announce());
    await settle();
    expect(waiting(root)).toEqual([KINDS.allow.id, KINDS.code.id].sort() as string[]);
    expect(root.querySelector('[data-requests-unread]')?.textContent).toBe('1 request could not be read by this app.');
    expect(root.textContent).toContain('Older ones wait too.');
    world.rows = 'nothing a list looks like' as never;
    await interact(() => world.announce());
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Could not read your requests');
    expect(root.querySelector('[data-asks-empty]')).toBeNull();
  });
});

describe('with the Agenda on', () => {
  it('reads nothing here: this address goes on to the Inbox', async () => {
    const world = rowsWorld({ open: ALL, ended: [] });
    noteClientDaemon(world.client, 'alpha');
    mounted = await mount(
      <WithAppHooks provided={AGENDA_ON}>
        <WaitingScreen client={world.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();
    expect(world.calls).toEqual([]);
    expect(mounted.container.querySelector('a')?.getAttribute('href')).toContain('/agenda');
  });
});
