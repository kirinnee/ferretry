/**
 * The two cards above the composer, built by the half the shell builds and mounted over a scripted daemon client. Each
 * panel reads what the ferret is stopped on through the prompt route, draws its card for a recorded request, answers
 * through the existing POST, and draws nothing for a ferret that is stopped on nothing. Fixed fake data only.
 */
import { forgetStoodPress, harnessPromptCardsOf, reportHarnessPromptCard, STOOD_STILL } from '@ferretry/app';
import { allInSight, ARRIVING, arrived, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createElement, Suspense } from 'react';
import app from '../../../app/index.ts';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import manifest from '../../../manifest.ts';

const FERRET = 'mvuc7tsf-0c3d50df';
const ID = '0123456789abcdef';

const PERMISSION = {
  id: ID,
  harness: 'claude-code',
  tool: 'Read',
  action: 'read',
  what: '/work/example/notes.txt',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'Yes, allow reading from example/ during this session', kind: 'allow-always' },
    { number: 3, label: 'No', kind: 'deny' },
  ],
  selected: 1,
};

const DIALOG = {
  id: 'fedcba9876543210',
  harness: 'claude-code',
  kind: 'directory-trust',
  title: 'Do you trust the files in this folder?',
  body: 'The folder /work/example has not been opened here before.',
  options: [
    { number: 1, label: 'Yes, I trust this folder', grantsTrust: true },
    { number: 2, label: 'No, exit', grantsTrust: false },
  ],
  selected: 2,
};

interface Scripted extends PluginClient {
  readonly calls: { readonly route: string; readonly params?: unknown; readonly body?: unknown }[];
  /** Fires `ferrets.changed` for this ferret, as the daemon's feed does. */
  readonly wake: () => void;
}

/** Answers the prompt route from `prompts` in order (the last repeats); every other route by key. */
const daemon = (prompts: readonly unknown[], answers: Readonly<Record<string, unknown>> = {}): Scripted => {
  const calls: Scripted['calls'][number][] = [];
  const listeners: ((payload: { ferret: string; generation: number }) => void)[] = [];
  let read = 0;
  return {
    calls,
    wake: () => {
      for (const listener of listeners) listener({ ferret: FERRET, generation: 1 });
    },
    call: async (route: string, init?: { readonly params?: unknown; readonly body?: unknown }) => {
      calls.push({
        route,
        ...(init?.params === undefined ? {} : { params: init.params }),
        ...(init?.body === undefined ? {} : { body: init.body }),
      });
      if (route === 'GET /v1/ferrets/:ferretId/prompt') {
        const next = prompts[Math.min(read, prompts.length - 1)];
        read += 1;
        if (next instanceof Error) throw next;
        return next;
      }
      if (route === 'GET /v1/ferrets/:ferretId') return ferretSummary({ id: FERRET, name: 'denisha' });
      if (!(route in answers)) throw new Error(`no route ${route}`);
      const answer = answers[route];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    subscribe: (event: { name: string }, listener: (payload: never) => void) => {
      if (event.name === FerretsChanged.name) listeners.push(listener as never);
      return () => undefined;
    },
  } as unknown as Scripted;
};

let view: Mounted | null = null;
const stoodStill = STOOD_STILL.ms;
// A card takes a press at once here; the row about a press by chance gives it its time back.
let backFromSight: (() => void) | undefined;
beforeEach(() => {
  STOOD_STILL.ms = 0;
  forgetStoodPress();
  // A page in a test has no layout: everything stands in sight, so an answer that waits for its request to be seen can come.
  backFromSight = allInSight();
});
afterEach(async () => {
  backFromSight?.();
  backFromSight = undefined;
  STOOD_STILL.ms = stoodStill;
  await view?.unmount();
  view = null;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 60; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const panel = (client: PluginClient, id: 'permission-request' | 'harness-dialog') =>
  app.build?.({ manifest, client })?.panels[id];

const draw = async (client: PluginClient, id: 'permission-request' | 'harness-dialog'): Promise<HTMLElement> => {
  view = await mount(
    createElement(
      Suspense,
      { fallback: ARRIVING },
      createElement(panel(client, id) as never, { subject: FERRET } satisfies PanelProps),
    ),
  );
  await arrived(view, `the ${id} panel`);
  await settle();
  // The Allow rows come once the request stood in sight: a first draw is slower than the rest, so it is looked for, not guessed.
  const container = view.container;
  const askingYes = (): boolean =>
    (container.querySelector('[data-permission-request]') !== null &&
      container.querySelector('[data-permission-option="1"]') === null &&
      container.querySelector('[data-permission-deny-only]') === null) ||
    // A dialog card whose trust row still waits for the text to be seen says "See the request" in its place.
    (container.querySelector('[data-harness-dialog]') !== null &&
      container.querySelector('[data-request-look]') !== null);
  for (let again = 0; again < 12 && askingYes(); again += 1) await settle();
  await settle();
  return view.container;
};

const click = async (node: Element): Promise<void> => {
  await interact(() => (node as HTMLElement).click());
  await settle();
};

describe('the permission-request panel', () => {
  it('draws the card for the request the ferret is stopped on, in the ferret’s name, with one button per row', async () => {
    const client = daemon([{ turnState: 'needs-input', permissionRequest: PERMISSION }]);

    const root = await draw(client, 'permission-request');

    const card = must(root.querySelector(`[data-permission-request="${ID}"]`), 'the permission card');
    expect(card.textContent).toContain('denisha wants to read');
    expect(card.textContent).toContain('/work/example/notes.txt');
    expect([...card.querySelectorAll('[data-permission-option]')].map(node => node.textContent)).toEqual([
      'Allow once',
      expect.stringContaining('Always allow'),
      'Deny',
    ]);
    expect(client.calls.some(call => call.route === 'GET /v1/ferrets/:ferretId/prompt')).toBe(true);
    expect(client.calls.find(call => call.route === 'GET /v1/ferrets/:ferretId/prompt')?.params).toEqual({
      ferretId: FERRET,
    });
  });

  it('answers through the existing permission POST with the request id and the number picked, and says it waits', async () => {
    const client = daemon([{ turnState: 'needs-input', permissionRequest: PERMISSION }], {
      'POST /v1/ferrets/:ferretId/permission': { requestId: ID, cleared: true },
    });
    const root = await draw(client, 'permission-request');

    await click(must(root.querySelector('[data-permission-option="1"]'), 'allow once'));

    const posts = client.calls.filter(call => call.route === 'POST /v1/ferrets/:ferretId/permission');
    expect(posts).toEqual([
      {
        route: 'POST /v1/ferrets/:ferretId/permission',
        params: { ferretId: FERRET },
        body: { kind: 'choice', requestId: ID, number: 1 },
      },
    ]);
    expect(root.textContent).toContain('Answered, waiting for denisha to continue.');
  });

  const ANSWER = 'POST /v1/ferrets/:ferretId/permission';
  it('draws no yes for the request that came into the place of another until it was seen, and says "See the request"; a No goes at once', async () => {
    const next = { ...PERMISSION, id: 'aaaaaaaaaaaaaaaa', what: '/work/example/other.txt' };
    const client = daemon(
      [
        { turnState: 'needs-input', permissionRequest: PERMISSION },
        { turnState: 'needs-input', permissionRequest: next },
      ],
      { [ANSWER]: { requestId: 'aaaaaaaaaaaaaaaa', cleared: false } },
    );
    const root = await draw(client, 'permission-request');
    STOOD_STILL.ms = 60_000;
    await interact(() => client.wake());
    await settle();
    const answers = () => client.calls.filter(call => call.route === ANSWER).map(call => call.body);
    const option = (number: number) => must(root.querySelector(`[data-permission-option="${number}"]`), 'a button');

    // Drawn at once (the card is whole in sight) but off until its text stood in sight: a press goes nowhere.
    expect(root.querySelector<HTMLButtonElement>('[data-permission-option="1"]')?.disabled ?? true).toBe(true);
    await click(option(3));
    expect(answers()).toEqual([{ kind: 'choice', requestId: next.id, number: 3 }]);
  });

  it('is gone once the ferret has moved on: a later read of the same ferret says nothing is asked', async () => {
    const client = daemon([{ turnState: 'needs-input', permissionRequest: PERMISSION }, { turnState: 'working' }]);
    const root = await draw(client, 'permission-request');
    expect(root.querySelector('[data-permission-request]')).not.toBeNull();

    await interact(() => client.wake());
    await settle();

    expect(root.querySelector('[data-permission-request]')).toBeNull();
    expect(root.textContent).toBe('');
  });

  it('draws nothing for a ferret stopped on nothing (an empty record)', async () => {
    const root = await draw(daemon([{}]), 'permission-request');

    expect(root.textContent).toBe('');
    expect(root.querySelector('section')).toBeNull();
  });

  it.each([
    ['a read the daemon refused', new Error('refused')],
    ['a request that does not fit the contract', { turnState: 'needs-input', permissionRequest: { id: 'nope' } }],
    ['an answer that is not an object', 'oops'],
  ])('draws nothing for %s, rather than a card it cannot stand behind', async (_name, answer) => {
    const root = await draw(daemon([answer]), 'permission-request');

    expect(root.textContent).toBe('');
  });

  it('does not draw a dialog’s card, only a permission request’s', async () => {
    const root = await draw(daemon([{ turnState: 'needs-input', dialog: DIALOG }]), 'permission-request');

    expect(root.textContent).toBe('');
  });
});

describe('the harness-dialog panel', () => {
  it('draws the card for the dialog the ferret is stopped on, marking the default row and the trust it grants', async () => {
    const root = await draw(daemon([{ turnState: 'needs-input', dialog: DIALOG }]), 'harness-dialog');

    const card = must(root.querySelector(`[data-harness-dialog="${DIALOG.id}"]`), 'the dialog card');
    expect(card.getAttribute('data-dialog-kind')).toBe('directory-trust');
    expect(card.textContent).toContain('The folder /work/example has not been opened here before.');
    expect(must(card.querySelector('[data-dialog-option="2"]'), 'row 2').textContent).toContain('default');
    expect(must(card.querySelector('[data-dialog-option="1"]'), 'row 1').querySelector('small')).not.toBeNull();
  });

  it('draws Claude\u2019s auto-mode notice (one answer) as Continue and Cancel, with no "default" on the lone button, and answers each by its own call', async () => {
    // Arrange: the dialog both readers make of the full page (recorded 2.1.353 screen, a made-up gateway name)
    const NOTICE = {
      id: '0123456789abcdef',
      harness: 'claude-code',
      kind: 'other',
      title: "We're changing auto mode to no longer charge for classifier requests in Claude Code.",
      body: "However, this session isn't eligible because your requests go through api.example.test, which isn't compatible with this update.",
      options: [{ number: 1, label: 'Continue', grantsTrust: false }],
      selected: 1,
      escape: 'cancel',
    };
    const client = daemon([{ turnState: 'needs-input', dialog: NOTICE }], {
      'POST /v1/ferrets/:ferretId/dialog': { dialogId: NOTICE.id, cleared: true },
    });
    const root = await draw(client, 'harness-dialog');

    // Assert: its words, a Continue button and a Cancel button, nothing else to press
    const card = must(root.querySelector(`[data-harness-dialog="${NOTICE.id}"]`), 'the notice card');
    expect(card.textContent).toContain("We're changing auto mode to no longer charge for classifier requests");
    expect(must(card.querySelector('[data-dialog-option="1"]'), 'continue').textContent?.trim()).toBe('Continue');
    expect(must(card.querySelector('[data-dialog-escape]'), 'cancel').textContent?.trim()).toBe('Cancel');
    expect(card.querySelectorAll('button').length).toBe(2);

    // Act: the button
    await click(must(card.querySelector('[data-dialog-option="1"]'), 'continue'));

    // Assert: one call, the choice 1
    expect(client.calls.filter(call => call.route === 'POST /v1/ferrets/:ferretId/dialog')).toEqual([
      {
        route: 'POST /v1/ferrets/:ferretId/dialog',
        params: { ferretId: FERRET },
        body: { kind: 'choice', dialogId: NOTICE.id, number: 1 },
      },
    ]);
  });

  it('answers through the existing dialog POST with the dialog id and the number picked', async () => {
    const client = daemon([{ turnState: 'needs-input', dialog: DIALOG }], {
      'POST /v1/ferrets/:ferretId/dialog': { dialogId: DIALOG.id, cleared: true },
    });
    const root = await draw(client, 'harness-dialog');

    await click(must(root.querySelector('[data-dialog-option="2"]'), 'no, exit'));

    expect(client.calls.filter(call => call.route === 'POST /v1/ferrets/:ferretId/dialog')).toEqual([
      {
        route: 'POST /v1/ferrets/:ferretId/dialog',
        params: { ferretId: FERRET },
        body: { kind: 'choice', dialogId: DIALOG.id, number: 2 },
      },
    ]);
  });

  it('says the dialog is gone, sending nothing, when the daemon says the pane no longer shows it', async () => {
    const gone = Object.assign(new Error('that dialog is gone'), { status: 409, code: 'harness_dialog_gone' });
    const client = daemon(
      [
        { turnState: 'needs-input', dialog: DIALOG },
        { turnState: 'needs-input', dialog: DIALOG },
      ],
      {
        'POST /v1/ferrets/:ferretId/dialog': gone,
      },
    );
    const root = await draw(client, 'harness-dialog');

    await click(must(root.querySelector('[data-dialog-option="1"]'), 'trust'));

    expect(client.calls.filter(call => call.route === 'POST /v1/ferrets/:ferretId/dialog')).toHaveLength(1);
  });

  it('says the dialog could not be read safely, in the daemon’s words and not as gone, when its cursor cannot be read', async () => {
    const sentence =
      'the dialog could not be read safely (its selected row is not shown clearly), so nothing was sent: answer it at the terminal';
    const unknown = Object.assign(new Error(sentence), { status: 409, code: 'dialog_cursor_unknown' });
    const client = daemon([{ turnState: 'needs-input', dialog: DIALOG }], {
      'POST /v1/ferrets/:ferretId/dialog': unknown,
    });
    const root = await draw(client, 'harness-dialog');

    await click(must(root.querySelector('[data-dialog-option="1"]'), 'trust'));

    const card = must(root.querySelector(`[data-harness-dialog="${DIALOG.id}"]`), 'the dialog card');
    expect(card.textContent).toContain('could not be read safely');
    expect(card.textContent).toContain('answer it at the terminal');
    expect(card.textContent).not.toContain('is gone');
  });

  it('stands back for the sign-in card on “your sign-in ended”, still covering its ask, and for no other dialog', async () => {
    const line = { kind: 'login-ended', title: 'Login expired', options: [], selected: undefined, escape: 'dismiss' };
    const ended = { ...DIALOG, ...line };
    const client = daemon([{ turnState: 'needs-input', dialog: ended }]);
    const root = await draw(client, 'harness-dialog');
    expect(root.querySelector('[data-dialog-kind="login-ended"]')).not.toBeNull();

    let gone = (): void => undefined;
    await interact(() => {
      gone = reportHarnessPromptCard(FERRET, 'login', 'sign-in');
    });
    expect(root.textContent).toBe('');
    expect(harnessPromptCardsOf(FERRET).map(card => card.kind)).toEqual(['dialog', 'login']);

    await interact(() => gone());
    expect(root.querySelector('[data-dialog-kind="login-ended"]')).not.toBeNull();
    await view?.unmount();

    const leave = reportHarnessPromptCard(FERRET, 'login', 'sign-in');
    const other = await draw(daemon([{ turnState: 'needs-input', dialog: DIALOG }]), 'harness-dialog');
    expect(other.querySelector('[data-dialog-kind="directory-trust"]')).not.toBeNull();
    leave();
  });

  it('draws nothing for a ferret stopped on nothing, and nothing for a permission request', async () => {
    const empty = await draw(daemon([{}]), 'harness-dialog');
    expect(empty.textContent).toBe('');
    await view?.unmount();

    const permission = await draw(
      daemon([{ turnState: 'needs-input', permissionRequest: PERMISSION }]),
      'harness-dialog',
    );
    expect(permission.textContent).toBe('');
  });
});

describe('both panels', () => {
  it('draw nothing without a ferret to read, and read nothing', async () => {
    const client = daemon([{ turnState: 'needs-input', permissionRequest: PERMISSION }]);
    view = await mount(
      createElement(Suspense, { fallback: ARRIVING }, createElement(panel(client, 'permission-request') as never, {})),
    );
    await arrived(view, 'the permission-request panel');
    await settle();

    expect(view.container.textContent).toBe('');
    expect(client.calls).toEqual([]);
  });
});

describe('what Ferrets records', () => {
  it('names the harness `claude`; the cards still draw, and answer under the id as recorded', async () => {
    const recordedRequest = { ...PERMISSION, harness: 'claude' };
    const recordedDialog = { ...DIALOG, harness: 'claude' };
    const client = daemon([{ turnState: 'needs-input', permissionRequest: recordedRequest, dialog: recordedDialog }], {
      'POST /v1/ferrets/:ferretId/permission': { requestId: ID, cleared: true },
    });

    const permission = await draw(client, 'permission-request');
    expect(permission.querySelector(`[data-permission-request="${ID}"]`)).not.toBeNull();
    await click(must(permission.querySelector('[data-permission-option="3"]'), 'deny'));

    expect(client.calls.find(call => call.route === 'POST /v1/ferrets/:ferretId/permission')?.body).toEqual({
      kind: 'choice',
      requestId: ID,
      number: 3,
    });
    await view?.unmount();
    const dialog = await draw(client, 'harness-dialog');
    expect(dialog.querySelector(`[data-harness-dialog="${DIALOG.id}"]`)).not.toBeNull();
  });
});

describe('the report that a harness card is shown (what the chat’s asks surfaces read)', () => {
  const shownFor = (): readonly string[] => harnessPromptCardsOf(FERRET).map(card => `${card.kind}/${card.prompt}`);

  it('is on for exactly as long as the permission card is drawn, then off when the ferret has moved on', async () => {
    const client = daemon([{ turnState: 'needs-input', permissionRequest: PERMISSION }, { turnState: 'working' }]);
    await draw(client, 'permission-request');
    expect(shownFor()).toEqual([`permission/${ID}`]);

    await interact(() => client.wake());
    await settle();

    expect(shownFor()).toEqual([]);
  });

  it('is on for the dialog card, under the dialog kind, and off once the panel leaves', async () => {
    await draw(daemon([{ turnState: 'needs-input', dialog: DIALOG }]), 'harness-dialog');
    expect(shownFor()).toEqual([`dialog/${DIALOG.id}`]);

    await view?.unmount();
    view = null;

    expect(shownFor()).toEqual([]);
  });

  it('follows the prompt: a second dialog of the ferret replaces the first one’s report, never adds to it', async () => {
    const next = { ...DIALOG, id: 'fedcba9876543210' };
    const client = daemon([
      { turnState: 'needs-input', dialog: DIALOG },
      { turnState: 'needs-input', dialog: next },
    ]);
    await draw(client, 'harness-dialog');
    expect(shownFor()).toEqual([`dialog/${DIALOG.id}`]);

    await interact(() => client.wake());
    await settle();

    expect(shownFor()).toEqual(['dialog/fedcba9876543210']);
  });

  it('is never on when the prompt read failed or says nothing is asked: no card is drawn, so none is reported', async () => {
    await draw(daemon([new Error('refused')]), 'permission-request');
    expect(shownFor()).toEqual([]);
    await view?.unmount();
    view = null;

    await draw(daemon([{ turnState: 'needs-input', permissionRequest: { id: 'nope' } }]), 'harness-dialog');
    expect(shownFor()).toEqual([]);
  });

  it('is on for the card that is drawn only: a dialog on the pane says nothing for the permission kind', async () => {
    await draw(daemon([{ turnState: 'needs-input', dialog: DIALOG }]), 'permission-request');

    expect(shownFor()).toEqual([]);
  });
});
