/**
 * The core asks view, over the REAL Asks daemon half: what a ferret raised is what the owner sees, an answer typed or
 * tapped lands on the core route, and the ferret reads it back. With Agenda on, neither view draws a second copy.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  WithAppHooks,
  RouterProvider,
  interact,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
  ShellContext,
} from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { daemonHomeHref, forgetStoodPress, STOOD_STILL } from '@ferretry/app';
import { FerretAsksPanel } from '../../../app/features/asks/ferret-asks-panel.tsx';
import { WaitingScreen } from '../../../app/features/asks/waiting-screen.tsx';
import { KINDS, rowsWorld } from './request-fixtures.ts';
import { CHOICE, PERMISSION, REPLY, world } from './support.ts';

let mounted: Mounted | undefined;
const stoodStill = STOOD_STILL.ms;
// A card takes a press at once here: `sure-presses.test.tsx` has the rows about a press by chance.
beforeEach(() => {
  STOOD_STILL.ms = 0;
  forgetStoodPress();
});
afterEach(async () => {
  STOOD_STILL.ms = stoodStill;
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 60; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const press = async (root: Element, label: string): Promise<void> => {
  const button = [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === label);
  await interact(() => must(button, `a button "${label}"`).click());
  await settle();
};

type Standing = 'missing' | 'unread' | 'different' | 'offered';

/** A shell that gives app hooks and says what the machine's plugin list says of Agenda: `missing` is its positive word that it is not there. */
function OfferShell({
  standing,
  hooks,
  children,
}: {
  readonly standing: Standing;
  readonly hooks: Readonly<Record<string, unknown>>;
  readonly children: ReactNode;
}) {
  const entry = { id: 'agenda' };
  const shell = {
    runtime: {
      appHook: (_daemon: string, name: string): unknown => hooks[name],
      deviceSync: () => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      surfaces: [entry],
      listedSurfaces: () => (standing === 'missing' ? [] : [entry]),
      standing: () => (standing === 'offered' ? { state: 'allowed' } : { state: 'blocked', reason: standing }),
    },
    plan: { panels: () => [] },
    views: { screens: new Map() },
    routes: {
      href: () => {
        throw new Error('no screen');
      },
    },
  };
  return <ShellContext.Provider value={shell as never}>{children}</ShellContext.Provider>;
}

const AGENDA_ON = {
  'ferrets.needs-you': { subscribe: () => () => undefined, watch: () => () => undefined, needing: () => new Map() },
};

describe("a ferret's own asks, above its composer", () => {
  it("shows only this ferret's open asks, each with the control its kind calls for", async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);
    await w.raise('f1', REPLY);
    await w.raise('f1', PERMISSION);
    await w.raise('f2', { ...CHOICE, title: 'Another ferret asks', subject: 'Which colour?' });

    // Act
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    const root = mounted.container;
    const kinds = [...root.querySelectorAll('[data-ask]')].map(
      card => `${card.getAttribute('data-ask')}:${card.getAttribute('data-ask-kind')}`,
    );
    expect(kinds.sort()).toEqual(['f1/A1:choice', 'f1/A2:reply', 'f1/A3:permission']);
    expect(root.textContent).not.toContain('Another ferret asks');
    expect(
      w.calls
        .filter(call => call.route.startsWith('GET /v1/ferrets/:ferretId') && !call.route.endsWith('/agenda-rules'))
        .map(call => call.params?.ferretId),
    ).toEqual(['f1']);
    // The panel also reads the ferret's rules (`…/agenda-rules`, quiet; the test daemon refuses it, so nothing is drawn): the agenda reads are the rest.
    expect(
      w.calls
        .filter(call => call.route.endsWith('/agenda'))
        .every(call => call.route === 'GET /v1/ferrets/:ferretId/agenda' && call.quiet === true),
    ).toBe(true);
  });

  it('sends a tapped option as a multiple-choice answer the ferret reads back', async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    // Act
    await press(mounted.container, 'main');

    // Assert
    const posted = w.calls.find(call => call.route === 'POST /v1/ferrets/:ferretId/agenda');
    expect(posted?.params).toEqual({ ferretId: 'f1' });
    expect(posted?.body).toEqual({
      action: 'resolve',
      id: 'A1',
      askVersion: 1,
      response: { kind: 'multiple-choice', choice: 'main' },
    });
    expect(await w.answers('f1')).toEqual([{ kind: 'multiple-choice', choice: 'main' }]);
    expect(mounted.container.querySelector('[data-ask]')).toBeNull();
  });

  it('sends typed words as an open-question answer', async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', REPLY);
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();
    const box = must(mounted.container.querySelector('textarea'), 'the reply box');
    const send = must(
      [...mounted.container.querySelectorAll('button')].find(each => each.textContent?.trim() === 'Send answer'),
      'the send button',
    );
    expect(send.disabled).toBe(true);

    // Act
    await interact(() => {
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      set?.call(box, '  Aurora  ');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(mounted.container, 'Send answer');

    // Assert
    expect(await w.answers('f1')).toEqual([{ kind: 'open-question', answer: 'Aurora' }]);
  });

  it('sends Approve and Deny as a permission answer', async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', PERMISSION);
    await w.raise('f1', { ...PERMISSION, title: 'Second permission' });
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    // Act
    const [first] = [...mounted.container.querySelectorAll('[data-ask]')];
    await press(must(first, 'the first ask'), 'Approve');
    const [next] = [...mounted.container.querySelectorAll('[data-ask]')];
    await press(must(next, 'the second ask'), 'Deny');

    // Assert
    const answers = await w.answers('f1');
    expect(answers).toEqual([
      { kind: 'permission', decision: 'approve' },
      { kind: 'permission', decision: 'reject' },
    ]);
  });

  it("says the daemon's own sentence when it refuses an answer, and keeps the ask", async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();
    // The ferret replaces its ask while the owner reads it: the answer names the old one.
    const stale = w.client.call;
    w.client.call = async (route, init) => {
      if (route.startsWith('POST'))
        throw Object.assign(new Error('the ferret changed this ask; read it again'), { status: 409 });
      return await stale(route, init);
    };

    // Act
    await press(mounted.container, 'develop');

    // Assert
    expect(must(mounted.container.querySelector('[role="alert"]'), 'the refusal').textContent).toBe(
      'the ferret changed this ask; read it again',
    );
    expect(mounted.container.querySelector('[data-ask]')).not.toBeNull();
  });

  it('draws nothing when the Agenda plugin is on (Agenda draws the asks) or when nothing waits', async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);

    // Act
    mounted = await mount(
      <WithAppHooks provided={AGENDA_ON}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    expect(mounted.container.querySelector('[data-ferret-asks]')).toBeNull();
    // The ferret's rules are read with Agenda on or off (they are not asks); nothing else is.
    expect(w.calls.filter(call => !call.route.endsWith('/agenda-rules'))).toEqual([]);

    await mounted.unmount();
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f9" />
      </WithAppHooks>,
    );
    await settle();
    expect(mounted.container.querySelector('[data-ferret-asks]')).toBeNull();
  });
});

describe('The Inbox without an Agenda', () => {
  it('lists every ferret’s asks, newest first, each with its answer controls and a link to its chat', async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);
    await w.raise('f2', PERMISSION);
    await w.raise('f1', REPLY);
    noteClientDaemon(w.client, 'alpha');

    // Act
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <WaitingScreen client={w.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    const root = mounted.container;
    const order = [...root.querySelectorAll('[data-ask]')].map(card => card.getAttribute('data-ask'));
    expect(new Set(order)).toEqual(new Set(['f1/A1', 'f2/A2', 'f1/A3']));
    expect(order).toHaveLength(3);
    const links = [...root.querySelectorAll('a[data-ask-ferret]')].map(link => link.getAttribute('href'));
    expect(links).toContain('/d/alpha/ferrets/f2/chat');
    expect(root.querySelector('[data-ask="f2/A2"] button')?.textContent).toBe('Approve');
  });

  it('answers an ask of any ferret on that ferret’s own route', async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);
    await w.raise('f2', PERMISSION);
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <WaitingScreen client={w.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();

    // Act
    await press(must(mounted.container.querySelector('[data-ask="f2/A2"]'), 'the f2 ask'), 'Approve');

    // Assert
    const posted = w.calls.filter(call => call.route.startsWith('POST'));
    expect(posted.map(call => call.params)).toEqual([{ ferretId: 'f2' }]);
    expect(await w.answers('f2')).toEqual([{ kind: 'permission', decision: 'approve' }]);
    expect(mounted.container.querySelector('[data-ask="f2/A2"]')).toBeNull();
    expect(mounted.container.querySelector('[data-ask="f1/A1"]')).not.toBeNull();
  });

  it('asks for the passkey step-up the shared way, and reads again when the owner confirms', async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);
    w.refuse.next = Object.assign(new Error('this read needs your passkey'), {
      status: 403,
      code: 'grant_step_up_required',
    });

    // Act
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <WaitingScreen client={w.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    expect(mounted.container.querySelector('[data-confirm-to-see]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-ask]')).toBeNull();
    await press(mounted.container, 'Confirm it’s you to see this');
    expect(mounted.container.querySelector('[data-ask="f1/A1"]')).not.toBeNull();
    expect(w.calls.findLast(call => call.route === 'GET /v1/ferrets/:ferretId/agenda')?.quiet).toBe(false);
  });

  it('is the Inbox and speaks of no agenda, whatever the plugin list says, with the list empty or not', async () => {
    // Arrange
    const w = await world();
    const show = async (standing: Standing, hooks: Readonly<Record<string, unknown>> = {}) => {
      await mounted?.unmount();
      mounted = await mount(
        <OfferShell standing={standing} hooks={hooks}>
          <WaitingScreen client={w.client} daemon="alpha" />
        </OfferShell>,
      );
      await settle();
      return mounted.container;
    };

    // Act / Assert: the list positively says Agenda is absent, nothing waiting: the Inbox, empty, no sentence about the Agenda
    const empty = await show('missing');
    expect(empty.querySelector('h1')?.textContent).toBe('Inbox');
    expect(empty.querySelector('[data-notices-need-agenda]')).toBeNull();
    expect(empty.textContent).not.toContain('Agenda');
    expect(empty.querySelector('[data-asks-empty]')).not.toBeNull();

    // A question waiting: the question shows, and still nothing about an agenda
    await w.raise('f1', CHOICE);
    for (const standing of ['missing', 'unread', 'different', 'offered'] as const) {
      const asked = await show(standing);
      expect(asked.querySelector('[data-ask="f1/A1"]'), standing).not.toBeNull();
      expect(asked.textContent, standing).not.toContain('Agenda');
    }
  });

  it('says nothing is waiting, and says where the asks are when Agenda is on', async () => {
    // Arrange
    const w = await world();

    // Act
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <WaitingScreen client={w.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    expect(must(mounted.container.querySelector('[data-asks-empty]'), 'the empty line').textContent).toBe(
      'Nothing is waiting on you.',
    );

    await mounted.unmount();
    const before = w.calls.length;
    mounted = await mount(
      <WithAppHooks provided={AGENDA_ON}>
        <WaitingScreen client={w.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();
    expect(mounted.container.querySelector('[data-waiting-on-you="agenda"]')?.textContent).toContain(
      'listed in the Inbox',
    );
    expect(mounted.container.querySelector('[data-ask]')).toBeNull();
    expect(
      w.calls
        .slice(before)
        .map(call => call.route)
        .filter(route => route.includes('/agenda') || route === 'GET /v1/questions'),
    ).toEqual([]);
  });
});

const buttons = (root: Element): string[] =>
  [...root.querySelectorAll('button')].map(each => each.textContent?.trim() ?? '');

describe('two tabs answering the same ask', () => {
  it('records the first answer and tells the second tab it was already answered', async () => {
    // Arrange — the same open choice read by two tabs
    const w = await world();
    await w.raise('f1', CHOICE);
    const other = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    // Act — tab one answers main, tab two (still showing the ask) answers develop
    await press(other.container, 'main');
    await press(mounted.container, 'develop');

    // Assert — the first answer stands; the loser is told, in the daemon's words
    expect(await w.answers('f1')).toEqual([{ kind: 'multiple-choice', choice: 'main' }]);
    expect(must(mounted.container.querySelector('[role="alert"]'), 'the refusal').textContent).toContain(
      'ask is closed',
    );
    await other.unmount();
  });
});

describe('a standing recovery task', () => {
  const RECOVERY = {
    kind: 'task' as const,
    title: 'Paid call blocked — mark done to cancel',
    why: 'The paid call could not be checked. Nothing was sent or reserved.',
    howToResolve: 'Mark this recovery ask done to cancel this exact paid call. It cannot approve spending.',
    about: { kind: 'ferret' as const, ref: 'f1' },
    raisedBy: 'daemon' as const,
    urgency: 2,
  };

  it('shows exactly one Cancel, and cancelling it closes the task through the core route', async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);
    const id = await w.half.asksV2For('budget').raise(RECOVERY, {
      requestId: 'recovery-1',
      raiseKey: 'budget.paid-call-blocked:1',
      mode: 'standing',
    });
    const ref = { ferret: 'f1', id };
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();
    const card = must(mounted.container.querySelector(`[data-ask="${ref.ferret}/${ref.id}"]`), 'the recovery card');

    // Assert — one Cancel, no approval, no pointer to the CLI
    expect(buttons(card)).toEqual(['Cancel']);
    expect(card.getAttribute('data-ask-kind')).toBe('cancel');
    expect(card.textContent).not.toContain('fy ask answer');

    // Act
    await press(card, 'Cancel');

    // Assert — a bare resolve on the existing route, and the task is closed
    const sent = w.calls.filter(call => call.route.startsWith('POST')).at(-1)?.body as Record<string, unknown>;
    expect(sent).toMatchObject({ action: 'resolve', id: ref.id });
    expect(sent).not.toHaveProperty('response');
    expect((await w.board(ref.ferret)).items.some(item => item.id === ref.id)).toBe(false);
  });

  it('says where a kind it does not answer is answered, without pointing at Agenda while it is off', async () => {
    // Arrange — a review is answered elsewhere (the CLI), not here
    const w = await world();
    await w.raise('f1', {
      ...CHOICE,
      title: 'Review the plan',
      subject: 'Is the migration plan good?',
      kind: 'review',
      ask: { kind: 'answer-review' },
    });
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    const card = must(mounted.container.querySelector('[data-ask-kind="elsewhere"]'), 'an unanswerable ask');
    expect(card.textContent).toContain('fy ask answer f1/A1');
    expect(card.textContent).not.toContain('Agenda');
  });

  it('says that a code is typed in the box on the page, and names no terminal command', async () => {
    const w = await world();
    await w.half.asksV2For('vault').raise(
      {
        kind: 'input',
        title: 'Type the code',
        why: 'A sign-in asks for it.',
        urgency: 2,
        about: { kind: 'ferret', ref: 'f1' },
        raisedBy: 'daemon',
      },
      { requestId: 'input-1', raiseKey: `vault.input:${'b'.repeat(32)}` },
    );
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    const card = must(mounted.container.querySelector('[data-ask-kind="elsewhere"]'), 'the code request');
    expect(card.textContent).toContain('Type it in the box that opens on this page.');
    expect(card.textContent).not.toContain('fy ask answer');
  });
});

describe('a question the program asks for a ferret, whose yes lets something through', () => {
  const START = {
    kind: 'choice' as const,
    title: 'Wren asks to start a top-level ferret',
    why: 'Start runs exactly this, once, as you.',
    options: [{ label: 'Start' }, { label: 'Not now' }],
    tabs: [
      { name: 'What starts', body: 'Folder: /work/garden\n\nLook after the garden, all of it.' },
      { name: 'More: the call it sent', body: 'POST /v1/ferrets' },
    ],
    about: { kind: 'ferret' as const, ref: 'f1' },
    raisedBy: 'daemon' as const,
    urgency: 2 as const,
  };
  const asked = async () => {
    const w = await world();
    await w.raise('f1', CHOICE);
    await w.half.asksV2For('kernel').raise(START, { requestId: 'start-1', raiseKey: 'bypass:1' });
    /** What the next read of the parts waits for. */
    const parts: { hold: Promise<void> | undefined } = { hold: undefined };
    const client = {
      ...w.client,
      call: async (route: string, init?: object) => {
        if (route.endsWith('/document')) await parts.hold;
        return await w.client.call(route, init);
      },
    } as typeof w.client;
    const shows = async () => {
      mounted = await mount(
        <WithAppHooks provided={{}}>
          <FerretAsksPanel client={client} daemon="alpha" ferret="f1" />
        </WithAppHooks>,
      );
      await settle();
    };
    const card = () =>
      must(
        [...must(mounted, 'the page').container.querySelectorAll('[data-ask]')].find(each =>
          each.textContent?.includes(START.title),
        ),
        'the card',
      );
    const held = (label: string) =>
      must(
        [...card().querySelectorAll('button')].find(each => each.textContent?.trim() === label),
        label,
      ).disabled;
    return { w, parts, shows, card, held };
  };

  it('shows the whole text, and a yes waits until it stands there; a no never waits', async () => {
    const a = await asked();
    let read = (): void => undefined;
    a.parts.hold = new Promise(resolve => {
      read = resolve;
    });
    await a.shows();
    expect([a.held('Start'), a.held('Not now')]).toEqual([true, false]);
    expect(a.card().textContent).not.toContain('Look after the garden');
    read();
    await settle();
    expect(a.card().textContent).toContain('Look after the garden, all of it.');
    expect(a.held('Start')).toBe(false);
    // The raw call says it a second time: it stays folded, so the buttons are not pushed out of reach.
    const folds = [...a.card().querySelectorAll('details')];
    expect(folds.map(fold => [fold.open, fold.textContent])).toEqual([
      [false, 'More: the call it sentPOST /v1/ferrets'],
    ]);
    expect(a.card().querySelector('section')?.textContent).toContain('Look after the garden');
    // A question in the ferret's own words holds all of them already: nothing more is read for it.
    expect(a.w.calls.filter(call => call.route.endsWith('/document'))).toHaveLength(1);
  });

  it('a text that could not be read leaves nothing to allow, says so, and Try again reads it', async () => {
    const a = await asked();
    a.parts.hold = Promise.reject(new Error('the machine is away'));
    a.parts.hold.catch(() => undefined);
    await a.shows();
    expect(a.card().textContent).toContain('The whole text could not be read: the machine is away');
    expect([a.held('Start'), a.held('Not now')]).toEqual([true, false]);
    a.parts.hold = undefined;
    await press(a.card(), 'Try again');
    expect(a.card().textContent).toContain('Look after the garden, all of it.');
    expect(a.held('Start')).toBe(false);
  });
});

describe('an old link to this address', () => {
  it("goes on to the Inbox (the Agenda's page) by itself when the Agenda is on, and Back does not lead here again", async () => {
    // Arrange
    const w = rowsWorld({ open: [KINDS.allow], ended: [] });
    const home = daemonHomeHref('alpha');
    window.history.replaceState(null, '', `${home}/asks`);
    const steps = window.history.length;

    // Act
    mounted = await mount(
      <RouterProvider>
        <WithAppHooks provided={AGENDA_ON}>
          <WaitingScreen client={w.client} daemon="alpha" />
        </WithAppHooks>
      </RouterProvider>,
    );
    await settle();

    // Assert
    expect(window.location.pathname).toBe(`${home}/agenda`);
    expect(window.history.length).toBe(steps);
    expect(w.calls).toEqual([]);
  });
});
