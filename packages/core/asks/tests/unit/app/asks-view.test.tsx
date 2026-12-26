/**
 * The core asks view, over the REAL Asks daemon half: what a ferret raised is what the owner sees, an answer typed or
 * tapped lands on the core route, and the ferret reads it back. With Agenda on, neither view draws a second copy.
 */
import { afterEach, describe, expect, it } from 'bun:test';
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
import { daemonHomeHref } from '@ferretry/app';
import { FerretAsksPanel } from '../../../app/features/asks/ferret-asks-panel.tsx';
import { RequestsScreen } from '../../../app/features/requests/requests-screen.tsx';
import { KINDS, rowsWorld } from './request-fixtures.ts';
import { CHOICE, PERMISSION, REPLY, world } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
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

describe('Waiting on you', () => {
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
        <RequestsScreen client={w.client} daemon="alpha" />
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
        <RequestsScreen client={w.client} daemon="alpha" />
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
        <RequestsScreen client={w.client} daemon="alpha" />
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

  it('says in one quiet sentence that notices show only with the Agenda on: only when the plugin list says Agenda is not there, with the list empty or not', async () => {
    // Arrange
    const SENTENCE = 'Notices from your ferrets and this machine show only with the Agenda on.';
    const w = await world();
    const sentence = (root: Element) => root.querySelector('[data-notices-need-agenda]')?.textContent;
    const show = async (standing: Standing, hooks: Readonly<Record<string, unknown>> = {}) => {
      await mounted?.unmount();
      mounted = await mount(
        <OfferShell standing={standing} hooks={hooks}>
          <RequestsScreen client={w.client} daemon="alpha" />
        </OfferShell>,
      );
      await settle();
      return mounted.container;
    };

    // Act / Assert: the list positively says Agenda is absent, nothing waiting: said, beside the empty line
    const empty = await show('missing');
    expect(sentence(empty)).toBe(SENTENCE);
    expect(empty.querySelector('[data-asks-empty]')).not.toBeNull();

    // A question waiting: the question shows (it does show here) and so does the sentence
    await w.raise('f1', CHOICE);
    const asked = await show('missing');
    expect(sentence(asked)).toBe(SENTENCE);
    expect(asked.querySelector('[data-ask="f1/A1"]')).not.toBeNull();

    // The Agenda hook is gone but the plugin is still offered (list unread, other build, or listed and allowed): not said
    for (const standing of ['unread', 'different', 'offered'] as const)
      expect(sentence(await show(standing)), standing).toBeUndefined();

    // Agenda on: not said
    const on = await show('offered', AGENDA_ON);
    expect(sentence(on)).toBeUndefined();
    expect(on.textContent).not.toContain('show only with the Agenda on');
  });

  it('says nothing is waiting, and says where the asks are when Agenda is on', async () => {
    // Arrange
    const w = await world();

    // Act
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <RequestsScreen client={w.client} daemon="alpha" />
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
        <RequestsScreen client={w.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();
    // With the Agenda on the page is the Requests alone: no board and no question is read, and no ask is drawn.
    expect(mounted.container.querySelector('[data-requests-page="agenda"]')).not.toBeNull();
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

describe('Open Agenda', () => {
  it('moves the browser to Agenda when Agenda is on', async () => {
    // Arrange
    // A Request with no card on top opens in the Agenda, on its own item.
    const w = rowsWorld({ open: [KINDS.allow], ended: [] });
    mounted = await mount(
      <RouterProvider>
        <WithAppHooks provided={AGENDA_ON}>
          <RequestsScreen client={w.client} daemon="alpha" />
        </WithAppHooks>
      </RouterProvider>,
    );
    await settle();
    const home = daemonHomeHref('alpha');

    // Act
    const link = must(mounted.container.querySelector('a'), 'the Open link');
    await interact(() => link.click());
    await settle();

    // Assert
    expect(link.textContent).toBe('Open');
    expect(window.location.pathname).toBe(`${home}/agenda`);
    expect(window.location.search).toBe(`?ask=${KINDS.allow.id}`);
  });
});
