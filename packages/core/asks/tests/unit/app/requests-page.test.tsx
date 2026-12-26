/**
 * The Requests page (it was "Waiting on you"): what a ferret or this machine stands still for, drawn from the core's own list, with the Agenda on
 * AND off, on a home with no twins. Each kind of Request stands once, with what opens it and Later, and nothing the owner could mistake for
 * having answered.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { type RequestKind, requestOpens, useRegisterRequestKind } from '@ferretry/app';
import { WithAppHooks, interact, type Mounted, mount, must, noteClientDaemon } from '@ferretry/app/testing';
import { RequestsScreen } from '../../../app/features/requests/requests-screen.tsx';
import { KINDS, requestRow, rowsWorld } from './request-fixtures.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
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
  agenda: 'on' | 'off',
  open = ALL,
  ended: typeof ALL = [],
  later: typeof ALL = [],
  ferrets: readonly { id: string; name: string }[] = [],
) => {
  const world = rowsWorld({ open, ended, later }, undefined, ferrets);
  noteClientDaemon(world.client, 'alpha');
  mounted = await mount(
    <WithAppHooks provided={agenda === 'on' ? AGENDA_ON : {}}>
      <RequestsScreen client={world.client} daemon="alpha" />
    </WithAppHooks>,
  );
  await settle();
  return { world, root: mounted.container };
};

const countOf = (root: Element): string | null | undefined =>
  root.querySelector('[data-requests-count]')?.getAttribute('data-requests-count');

const rowOf = (root: Element, id: string): Element =>
  must(root.querySelector(`[data-request="${id}"]`), `the row of ${id}`);
const buttons = (row: Element): string[] =>
  [...row.querySelectorAll('button')].map(each => each.textContent?.trim() ?? '');

for (const agenda of ['on', 'off'] as const) {
  describe(`the Requests page with the Agenda ${agenda}`, () => {
    it('shows a code, an approval on the phone, a device code, an ended login, a held setting, a command to allow and a signed-out GitHub account: each once, each counted once', async () => {
      const { root } = await draw(agenda);
      for (const row of ALL) expect(root.querySelectorAll(`[data-request="${row.id}"]`), row.title).toHaveLength(1);
      expect(root.querySelectorAll('[data-requests-open] [data-request]')).toHaveLength(ALL.length);
      expect(countOf(root)).toBe(String(ALL.length));
    });

    it('offers Later on every Request, put away only on an ended login and a signed-out GitHub account, and never a one-tap Got it', async () => {
      const { root } = await draw(agenda);
      for (const row of ALL) expect(buttons(rowOf(root, row.id)), row.title).toContain('Later');
      const away = ALL.filter(row => buttons(rowOf(root, row.id)).includes('Put away')).map(row => row.id);
      expect(away).toEqual([KINDS.endedLogin.id, KINDS.github.id]);
      expect(root.textContent).not.toContain('Got it');
      // An approval on the phone and a device code offer what opens it and Later, nothing that would let him think he approved.
      for (const row of [KINDS.phone, KINDS.deviceCode]) {
        expect(
          buttons(rowOf(root, row.id)).filter(each => each !== 'Open' && each !== 'Later'),
          row.title,
        ).toEqual([]);
      }
    });

    it('Later moves the Request into the closed Later group and out of the count, until tomorrow 9 AM, says it to the daemon once, and Bring back puts it on top again', async () => {
      const { world, root } = await draw(agenda);
      await interact(() =>
        must(
          [...rowOf(root, KINDS.phone.id).querySelectorAll('button')].find(
            each => each.textContent?.trim() === 'Later',
          ),
          'Later',
        ).click(),
      );
      await settle();
      const sent = world.calls.filter(call => call.route === 'POST /v1/requests/:id/later');
      expect(sent).toHaveLength(1);
      expect(sent[0]?.params).toEqual({ id: KINDS.phone.id });
      const asked = sent[0]?.body as { until: string } | undefined;
      const until = asked?.until ?? '';
      expect(new Date(until).getHours()).toBe(9);
      expect(Date.parse(until)).toBeGreaterThan(Date.now());
      expect(root.querySelector(`[data-requests-open] [data-request="${KINDS.phone.id}"]`)).toBeNull();
      expect(countOf(root)).toBe(String(ALL.length - 1));
      // It stands in a group of its own, closed by default, with its time and one button: nothing is lost behind the Later.
      const group = must(root.querySelector('[data-requests-later]'), 'the Later group') as HTMLDetailsElement;
      expect(group.open).toBe(false);
      expect([...group.querySelectorAll('[data-request]')].map(each => each.getAttribute('data-request'))).toEqual([
        KINDS.phone.id,
      ]);
      expect(group.querySelector('[data-request-meta]')?.textContent).toMatch(/Back Tomorrow, 9:00 AM$/u);
      await interact(() =>
        must(group.querySelector('[data-request-bring-back]'), 'Bring back').dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        ),
      );
      await settle();
      const back = world.calls.filter(call => call.route === 'POST /v1/requests/:id/later').at(-1);
      expect(back?.body).toEqual({ until: null });
      expect(root.querySelector('[data-requests-later]')).toBeNull();
      expect(root.querySelector(`[data-requests-open] [data-request="${KINDS.phone.id}"]`)).not.toBeNull();
      expect(countOf(root)).toBe(String(ALL.length));
    });

    it('says so, and keeps the Request in the Later group, when Bring back is refused', async () => {
      const { world, root } = await draw(agenda, ALL, [], [KINDS.phone]);
      world.refuse = 'the machine did not answer';
      await interact(() =>
        must(root.querySelector('[data-requests-later] [data-request-bring-back]'), 'Bring back').dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        ),
      );
      await settle();
      expect(root.querySelector('[data-request-failed]')?.textContent).toContain('the machine did not answer');
      expect(root.querySelector(`[data-requests-later] [data-request="${KINDS.phone.id}"]`)).not.toBeNull();
    });

    it('put away takes an ended login off the page and says so to the daemon', async () => {
      const { world, root } = await draw(agenda);
      await interact(() =>
        must(
          [...rowOf(root, KINDS.endedLogin.id).querySelectorAll('button')].find(
            each => each.textContent?.trim() === 'Put away',
          ),
          'Put away',
        ).click(),
      );
      await settle();
      expect(
        world.calls.filter(call => call.route === 'POST /v1/requests/:id/put-away').map(call => call.params),
      ).toEqual([{ id: KINDS.endedLogin.id }]);
      expect(root.querySelector(`[data-request="${KINDS.endedLogin.id}"]`)).toBeNull();
    });

    it('shows an ended Request as ended, open to read, and never in the count', async () => {
      const gone = requestRow('A30', {
        state: 'answered',
        title: 'Approve the sign-in on your phone (old)',
        summary: 'It ran out.',
      });
      const { root } = await draw(agenda, [KINDS.code], [gone]);
      const row = rowOf(root, 'A30');
      expect(row.getAttribute('data-request-state')).toBe('ended');
      expect(row.textContent).toContain('Answered');
      expect(buttons(row)).toEqual(['Read']);
      expect(countOf(root)).toBe('1');
    });

    it('says who asks (a ferret by its name, the machine as This computer), the number in one line, one form of time in the same place in every row, and the same closing sentence', async () => {
      const { root } = await draw(agenda, ALL, [], [], agenda === 'on' ? [{ id: 'ferret-1', name: 'ms-98' }] : []);
      expect(root.querySelector('[data-requests-line]')?.textContent).toBe(
        `${String(ALL.length)} requests wait for you.`,
      );
      expect(root.querySelector('[data-requests-line]')?.textContent).toBe(
        `${String(ALL.length)} requests wait for you.`,
      );
      const who = (id: string) => rowOf(root, id).querySelector('[data-request-who]')?.textContent;
      expect(who(KINDS.allow.id)).toBe(agenda === 'on' ? 'Ms-98' : 'Ferret-1');
      for (const row of ALL.filter(each => each.id !== KINDS.allow.id))
        expect(who(row.id), row.title).toBe('This computer');
      for (const row of ALL) {
        const meta = rowOf(root, row.id).querySelector('[data-request-meta]')?.textContent ?? '';
        expect(meta, `${row.id} says its time in capitals`).toMatch(/ · .*\d:\d\d (AM|PM)$/u);
        expect(
          rowOf(root, row.id).children[1]?.hasAttribute('data-request-meta'),
          'the meta line is the second line of every row',
        ).toBe(true);
      }
      const closing = agenda === 'on' ? '[data-requests-closing]' : '[data-asks-empty]';
      expect(root.querySelector(closing)?.textContent).toBe('Nothing else is waiting on you.');
    });

    it('draws Open as the ordinary primary button, Later and Put away as ordinary quiet ones, and says what Put away does under it', async () => {
      const { root } = await draw(agenda, ALL, [], [], []);
      const code = rowOf(root, KINDS.endedLogin.id);
      const button = (row: Element, text: string) =>
        must(
          [...row.querySelectorAll('button, a')].find(each => each.textContent?.trim() === text),
          text,
        );
      if (agenda === 'on') expect(button(code, 'Open').getAttribute('data-variant')).toBe('primary');
      for (const text of ['Later', 'Put away']) {
        expect(button(code, text).classList.contains('kt-btn'), `${text} is the house button`).toBe(true);
        expect(button(code, text).getAttribute('data-variant')).toBeNull();
      }
      expect(code.querySelector('[data-request-put-away-says]')?.textContent).toBe('Takes it off this page.');
      expect(rowOf(root, KINDS.phone.id).querySelector('[data-request-put-away-says]')).toBeNull();
    });

    it('says one quiet sentence when nothing waits, and keeps a more-than-listed floor honest', async () => {
      const { root } = await draw(agenda, []);
      expect(root.textContent).toMatch(/No Request is waiting on you\.|Nothing is waiting on you\./u);
      await mounted?.unmount();
      const world = rowsWorld({ open: [KINDS.code], ended: [], moreOpen: true });
      noteClientDaemon(world.client, 'alpha');
      mounted = await mount(
        <WithAppHooks provided={agenda === 'on' ? AGENDA_ON : {}}>
          <RequestsScreen client={world.client} daemon="alpha" />
        </WithAppHooks>,
      );
      await settle();
      expect(mounted.container.querySelector('[data-requests-more]')).not.toBeNull();
    });
  });
}

describe('the page of the Agenda on reads Requests only', () => {
  it('asks no board and no question, and says nothing of notices', async () => {
    const { world, root } = await draw('on');
    // The rows and the ferrets' names (for the line that says who asks): no board, no question.
    expect(
      world.calls
        .map(call => call.route)
        .filter(route => route !== 'GET /v1/requests/rows' && route !== 'GET /v1/ferrets'),
    ).toEqual([]);
    expect(root.querySelector('[data-notices-need-agenda]')).toBeNull();
  });
});

describe('an announced change reads the list again, without a reload', () => {
  it('a new Request appears and the count rises', async () => {
    const { world, root } = await draw('on', [KINDS.code]);
    expect(countOf(root)).toBe('1');
    world.rows = { ...world.rows, open: [KINDS.code, KINDS.allow] };
    await interact(() => world.announce());
    await settle();
    expect(root.querySelector(`[data-request="${KINDS.allow.id}"]`)).not.toBeNull();
    expect(countOf(root)).toBe('2');
  });
});

describe('what goes wrong, and what stands behind a card', () => {
  it('says plainly that the list could not be read, and how many rows this app could not read', async () => {
    const broken = {
      call: async () => {
        throw new Error('the machine is down');
      },
      subscribe: () => () => undefined,
    };
    noteClientDaemon(broken, 'alpha');
    mounted = await mount(
      <WithAppHooks provided={AGENDA_ON}>
        <RequestsScreen client={broken as never} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain('Could not read your Requests');
    await mounted.unmount();
    const world = rowsWorld({ open: [KINDS.code, { nope: true } as never, { nope: 2 } as never], ended: [] });
    noteClientDaemon(world.client, 'alpha');
    mounted = await mount(
      <WithAppHooks provided={AGENDA_ON}>
        <RequestsScreen client={world.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();
    expect(mounted.container.querySelector('[data-requests-unread]')?.textContent).toBe(
      '2 Requests could not be read by this app.',
    );
    expect(mounted.container.querySelectorAll('[data-request]')).toHaveLength(1);
  });

  it('says why a Later was refused, keeps the row, and reads a summary: an open row shows it, an ended one on Read', async () => {
    const withSummary = requestRow('A50', { title: 'Needs words', summary: 'The deploy waits for the code.' });
    const gone = requestRow('A51', { state: 'dismissed', title: 'Old one', summary: 'It ran out.' });
    const { world, root } = await draw('on', [withSummary], [gone]);
    expect(rowOf(root, 'A50').textContent).toContain('The deploy waits for the code.');
    expect(rowOf(root, 'A51').textContent).not.toContain('It ran out.');
    await interact(() => must(rowOf(root, 'A51').querySelector('button'), 'Read').click());
    expect(rowOf(root, 'A51').textContent).toContain('It ran out.');
    expect(buttons(rowOf(root, 'A51'))).toEqual(['Close']);
    world.refuse = 'the machine did not answer';
    await interact(() =>
      must(
        [...rowOf(root, 'A50').querySelectorAll('button')].find(each => each.textContent?.trim() === 'Later'),
        'Later',
      ).click(),
    );
    await settle();
    expect(rowOf(root, 'A50').querySelector('[data-request-failed]')?.textContent).toContain(
      'the machine did not answer',
    );
  });

  it('offers Open on a Request that has a card on top, even with the Agenda off, and that press opens the card', async () => {
    const world = rowsWorld({ open: [KINDS.code, KINDS.phone], ended: [] });
    noteClientDaemon(world.client, 'alpha');
    const kind: RequestKind = {
      list: async () => [
        {
          key: KINDS.code.id,
          ask: KINDS.code.id,
          pending: true,
          rank: 1,
          raisedAt: KINDS.code.at,
          title: KINDS.code.title,
          render: () => null,
        },
      ],
    };
    // A kind that cannot be read keeps what it last listed: the page still draws.
    const broken: RequestKind = {
      list: async () => {
        throw new Error('this kind is down');
      },
    };
    function Cards() {
      useRegisterRequestKind('alpha', 'cards', kind);
      useRegisterRequestKind('alpha', 'broken', broken);
      return null;
    }
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <Cards />
        <RequestsScreen client={world.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();
    const root = mounted.container;
    expect(buttons(rowOf(root, KINDS.code.id))).toContain('Open');
    expect(buttons(rowOf(root, KINDS.phone.id))).not.toContain('Open');
    await interact(() =>
      must(
        [...rowOf(root, KINDS.code.id).querySelectorAll('button')].find(each => each.textContent?.trim() === 'Open'),
        'Open',
      ).click(),
    );
    expect(requestOpens.take('alpha')).toBe(KINDS.code.id);
  });
});
