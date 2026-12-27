import { afterEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { interact, type Mounted, must } from '@ferretry/app/testing';
import type { McpOAuthConnection } from '../../../contract/index.ts';
import { browserChannel, McpSignInSheet, type McpSignInSheetProps } from '../../../app/views/sign-in-sheet.tsx';
import {
  type Answers,
  AUTHORIZE_URL,
  type Call,
  CALLBACK,
  completion,
  fakeChannels,
  mcpFlow,
  NOW,
  OTHER_CALLBACK,
  REDIRECT,
  scriptedClient,
} from './mcp-fixtures.ts';
import { click, mountSettled, settle, text, type, elapse, withManualClock } from './mcp-view-support.tsx';

const FLOW = 'POST /v1/mcp/auth/flows/:flowId';
const CANCEL = 'DELETE /v1/mcp/auth/flows/:flowId';
const START = 'POST /v1/mcp/auth/:component';
const FLOW_PARAMS = { flowId: 'mcp-flow-one' };
const methods = (calls: readonly Call[]): string[] => calls.map(call => call.route.split(' ')[0] ?? '');

let mounted: Mounted | undefined;
withManualClock();
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const unmountSheet = async (): Promise<void> => {
  await mounted?.unmount();
  mounted = undefined;
};

interface Opened {
  readonly root: HTMLElement;
  readonly calls: Call[];
  readonly channels: ReturnType<typeof fakeChannels>['opened'];
  readonly signedIn: McpOAuthConnection[];
  closed: number;
}

const open = async (answers: Answers, props: Partial<McpSignInSheetProps> = {}): Promise<Opened> => {
  const calls: Call[] = [];
  const { factory, opened } = fakeChannels();
  const result: Opened = { root: document.body, calls, channels: opened, signedIn: [], closed: 0 };
  mounted = await mountSettled(
    <McpSignInSheet
      component="linear"
      machineName="studio-mac"
      flow={mcpFlow()}
      redirectUri={REDIRECT}
      client={scriptedClient(answers, calls)}
      onSignedIn={connection => result.signedIn.push(connection)}
      onClose={() => {
        result.closed += 1;
      }}
      channel={factory}
      now={() => NOW}
      {...props}
    />,
  );
  return result;
};

const phase = (root: ParentNode): string | null =>
  root.querySelector('[data-mcp-sign-in]')?.getAttribute('data-mcp-sign-in') ?? null;

const pastedValue = (root: ParentNode): string =>
  (root.querySelector('textarea[name="mcp-sign-in-address"]') as HTMLTextAreaElement).value;

describe('McpSignInSheet — coming back by itself', () => {
  it('names the provider and opens its page in a new tab without handing it this page', async () => {
    const { root, channels } = await open({});
    // Every heading in the document, not the first: a suite run in one process can leave another file's
    // heading mounted ahead of this one.
    expect([...root.querySelectorAll('h2')].map(heading => heading.textContent)).toContain('Sign in to linear');
    expect(root.textContent).toContain('With auth.linear.example');
    // Open and Copy link are real buttons in one line; the link itself is in no attribute.
    expect(root.querySelector('[data-sign-in-open]')?.textContent).toContain('Open auth.linear.example');
    expect(root.querySelector('[data-sign-in-copy-link]')?.textContent).toContain('Copy link');
    expect(root.querySelector('[data-mcp-sign-in-open]')).toBeNull();
    expect(root.querySelector('[data-sign-in-open]')?.getAttribute('href')).toBe(AUTHORIZE_URL);
    expect(text(root, '[data-mcp-sign-in-waiting]')).toBe('After you sign in you’ll come back here automatically.');
    expect(channels.map(channel => channel.name)).toEqual(['ferretry-mcp-oauth']);
    expect(root.querySelector('[data-mcp-sign-in-note]')).toBeNull();
  });

  it('takes its own callback, answers without the address, and finishes', async () => {
    const opened = await open({ [FLOW]: completion() });
    const channel = opened.channels[0];
    await settle();
    channel?.deliver({ type: 'callback', id: 'other-tab', href: OTHER_CALLBACK });
    channel?.deliver({ type: 'noise' });
    await settle();
    expect(opened.calls).toEqual([]);
    expect(channel?.posted).toEqual([]);

    channel?.deliver({ type: 'callback', id: 'hand-over', href: CALLBACK });
    await settle();

    expect(opened.calls).toEqual([{ route: FLOW, params: FLOW_PARAMS, body: { callback: CALLBACK } }]);
    expect(channel?.posted).toEqual([
      { type: 'received', id: 'hand-over' },
      { type: 'finished', id: 'hand-over', ok: true },
    ]);
    expect(JSON.stringify(channel?.posted)).not.toContain('fixture-code');
    expect(phase(opened.root)).toBe('done');
    expect(opened.root.textContent).toContain('Signed in · expires in 59m.');
    expect(opened.signedIn).toHaveLength(1);

    // A second hand-over after the sign-in finished is not forwarded again.
    channel?.deliver({ type: 'callback', id: 'again', href: CALLBACK });
    await settle();
    expect(opened.calls).toHaveLength(1);

    await click(opened.root, '[data-mcp-sign-in-done]');
    expect(opened.closed).toBe(1);
  });

  it('shows the daemon’s refusal and tells the callback page it did not finish', async () => {
    const opened = await open({
      [FLOW]: new DaemonCallError(409, 'conflict', 'That address is for a different sign-in.'),
    });
    opened.channels[0]?.deliver({ type: 'callback', id: 'hand-over', href: CALLBACK });
    await settle();
    expect(text(opened.root, '[data-mcp-sign-in-refusal]')).toBe('That address is for a different sign-in.');
    expect(opened.channels[0]?.posted.at(-1)).toEqual({ type: 'finished', id: 'hand-over', ok: false });
    expect(phase(opened.root)).toBe('waiting');
    expect(opened.signedIn).toEqual([]);
  });

  it('offers a fresh sign-in after a refusal, the same way round, and clears the refusal', async () => {
    const opened = await open({
      [FLOW]: new DaemonCallError(409, 'conflict', 'That sign-in was already used.'),
      [CANCEL]: { flowId: 'mcp-flow-one', cancelled: false },
      [START]: mcpFlow({ flowId: 'mcp-flow-two' }),
    });
    expect(opened.root.querySelector('[data-mcp-sign-in-restart]')).toBeNull();
    opened.channels[0]?.deliver({ type: 'callback', id: 'hand-over', href: CALLBACK });
    await settle();
    await click(opened.root, '[data-mcp-sign-in-restart]');
    expect(opened.calls.at(-1)).toEqual({
      route: START,
      params: { component: 'linear' },
      body: { redirectUri: REDIRECT },
    });
    expect(opened.root.querySelector('[data-mcp-sign-in-refusal]')).toBeNull();
    expect(opened.root.querySelector('[data-mcp-sign-in-restart]')).toBeNull();
  });

  it('pastes the address by hand from the disclosure, and empties the box whatever the answer', async () => {
    const opened = await open({ [FLOW]: new Error('down') });
    const disclosure = opened.root.querySelector<HTMLDetailsElement>('[data-mcp-sign-in-paste-disclosure]');
    expect(disclosure?.open).toBe(false);
    await click(opened.root, '[data-mcp-sign-in-paste-disclosure] summary');
    await type(opened.root, 'textarea[name="mcp-sign-in-address"]', `  ${CALLBACK}  `);
    await click(opened.root, '[data-mcp-sign-in-paste] button[type="submit"]');

    expect(opened.calls[0]?.body).toEqual({ callback: CALLBACK });
    expect(pastedValue(opened.root)).toBe('');
    expect(text(opened.root, '[data-mcp-sign-in-refusal]')).toContain('didn’t answer');
    // Nothing went over the channel for a pasted address.
    expect(opened.channels[0]?.posted).toEqual([]);
  });

  it('keeps a pasted credential out of the whole sheet once the daemon refuses the address', async () => {
    // FAKE credential: a made-up authorization code, never a real one.
    const FAKE = 'FAKE-pasted-credential-0001';
    const refused = `${CALLBACK}?error=unauthorized_client&error_description=${FAKE}`;
    const opened = await open({
      [FLOW]: new DaemonCallError(409, 'conflict', 'That address is for a different sign-in.'),
    });
    await click(opened.root, '[data-mcp-sign-in-paste-disclosure] summary');
    await type(opened.root, 'textarea[name="mcp-sign-in-address"]', refused);
    await click(opened.root, '[data-mcp-sign-in-paste] button[type="submit"]');

    expect(opened.calls[0]?.body).toEqual({ callback: refused });
    expect(text(opened.root, '[data-mcp-sign-in-refusal]')).toBe('That address is for a different sign-in.');
    expect(pastedValue(opened.root)).toBe('');
    // The refusal is up and the credential is nowhere in the rendered sheet: not in its text, its markup, or any field.
    expect(opened.root.textContent).not.toContain(FAKE);
    expect(opened.root.innerHTML).not.toContain(FAKE);
    for (const field of opened.root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'))
      expect(field.value).not.toContain(FAKE);
    expect(JSON.stringify(opened.channels[0]?.posted)).not.toContain(FAKE);
  });

  it('sends nothing for an empty box', async () => {
    const opened = await open({});
    await type(opened.root, 'textarea[name="mcp-sign-in-address"]', '   ');
    const form = opened.root.querySelector('[data-mcp-sign-in-paste]') as HTMLFormElement;
    await settle();
    form.requestSubmit();
    await settle();
    expect(opened.calls).toEqual([]);
  });

  it('starts again the paste way when the provider refuses the return address', async () => {
    const opened = await open({
      [CANCEL]: new Error('gone already'),
      [START]: mcpFlow({
        flowId: 'mcp-flow-two',
        mode: 'paste',
        redirectUri: 'http://127.0.0.1/oauth/mcp-callback',
        note: 'linear only allows a loopback address, so the browser won’t come back by itself.',
      }),
    });
    await click(opened.root, '[data-mcp-sign-in-use-paste]');

    expect(opened.calls.map(call => call.route)).toEqual([CANCEL, START]);
    expect(opened.calls[1]?.body).toEqual({});
    expect(opened.channels[0]?.closed).toBe(true);
    expect(opened.root.querySelector('[data-mcp-sign-in-mode="paste"]')).not.toBeNull();
    expect(text(opened.root, '[data-mcp-sign-in-note]')).toContain('only allows a loopback address');
    expect(opened.root.textContent).toContain(
      'After you sign in, the page will fail to load. Copy its address from the address bar and paste it here.',
    );
    expect(opened.root.querySelector('[data-mcp-sign-in-paste-disclosure]')).toBeNull();
  });

  it('says so when starting again is refused, and stays where it was', async () => {
    const opened = await open({
      [CANCEL]: { flowId: 'mcp-flow-one', cancelled: true },
      [START]: new DaemonCallError(409, 'conflict', 'linear has no registration endpoint.'),
    });
    await click(opened.root, '[data-mcp-sign-in-use-paste]');
    expect(text(opened.root, '[data-mcp-sign-in-refusal]')).toBe('linear has no registration endpoint.');
    expect(phase(opened.root)).toBe('waiting');
  });

  it('cancels the flow on Cancel and closes even when the machine does not answer', async () => {
    const opened = await open({ [CANCEL]: { flowId: 'mcp-flow-one', cancelled: true } });
    await click(opened.root, '[data-mcp-sign-in-cancel]');
    expect(opened.calls).toEqual([{ route: CANCEL, params: FLOW_PARAMS, body: undefined }]);
    expect(opened.closed).toBe(1);

    await mounted?.unmount();
    const dead = await open({});
    await click(dead.root, 'button[aria-label="Close sign-in"]');
    expect(methods(dead.calls)).toEqual(['DELETE']);
    expect(dead.closed).toBe(1);
    expect(dead.root.querySelector('[data-mcp-sign-in-close]')).toBeNull();
  });
});

describe('McpSignInSheet — the paste way and expiry', () => {
  it('asks for the address up front in paste mode and listens on no channel', async () => {
    const opened = await open({}, { flow: mcpFlow({ mode: 'paste' }) });
    expect(opened.channels).toEqual([]);
    expect(opened.root.querySelector('[data-mcp-sign-in-waiting]')).toBeNull();
    expect(opened.root.textContent).toContain('2 · Bring the address back');
  });

  it('says an expired sign-in has to start again, and starts it again the same way', async () => {
    const expired = Date.parse(mcpFlow().expiresAt) + 1;
    const opened = await open(
      {
        [CANCEL]: { flowId: 'mcp-flow-one', cancelled: false },
        [START]: mcpFlow({ flowId: 'mcp-flow-two', expiresAt: '2026-10-16T10:20:00.000Z' }),
      },
      { now: () => expired },
    );
    await elapse(1);
    expect(phase(opened.root)).toBe('expired');
    expect(opened.root.textContent).toContain('This sign-in expired. Start again.');

    await click(opened.root, '[data-mcp-sign-in-restart]');
    expect(opened.calls[1]?.body).toEqual({ redirectUri: REDIRECT });
    expect(phase(opened.root)).toBe('waiting');
    await click(opened.root, '[data-mcp-sign-in-cancel]');
    expect(opened.closed).toBe(1);
  });

  it('ignores an answer that lands after the sheet is gone', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const opened = await open({ [FLOW]: () => new Promise(resolve => (finish = resolve)) });
    opened.channels[0]?.deliver({ type: 'callback', id: 'hand-over', href: CALLBACK });
    await settle();
    expect(text(opened.root, '[data-mcp-sign-in-waiting]')).toBe('Finishing sign-in…');
    await unmountSheet();
    finish(completion());
    await settle();
    expect(opened.signedIn).toEqual([]);
  });

  it('ignores a refusal or a restart that lands after the sheet is gone', async () => {
    let refuse: (value: unknown) => void = () => undefined;
    const opened = await open({ [FLOW]: () => new Promise(resolve => (refuse = resolve)) });
    await type(opened.root, 'textarea[name="mcp-sign-in-address"]', CALLBACK);
    await click(opened.root, '[data-mcp-sign-in-paste] button[type="submit"]');
    await unmountSheet();
    refuse(new Error('late'));
    await settle();

    let restart: (value: unknown) => void = () => undefined;
    const again = await open({
      [CANCEL]: { flowId: 'mcp-flow-one', cancelled: true },
      [START]: () => new Promise(resolve => (restart = resolve)),
    });
    await click(again.root, '[data-mcp-sign-in-use-paste]');
    await unmountSheet();
    restart(mcpFlow());
    await settle();

    let late: (value: unknown) => void = () => undefined;
    const third = await open({
      [CANCEL]: { flowId: 'mcp-flow-one', cancelled: true },
      [START]: () => new Promise(resolve => (late = resolve)),
    });
    await click(third.root, '[data-mcp-sign-in-use-paste]');
    await unmountSheet();
    late(new Error('late'));
    await settle();
    expect(methods(again.calls)).toEqual(['DELETE', 'POST']);
  });

  it('works without a channel at all, where the browser has none', async () => {
    const opened = await open({}, { channel: () => undefined });
    expect(opened.root.querySelector('[data-mcp-sign-in-paste-disclosure]')).not.toBeNull();
  });
});

describe('the browser channel', () => {
  it('is a real BroadcastChannel where the browser has one, and none where it does not', () => {
    const real = globalThis.BroadcastChannel;
    try {
      class Fake {
        constructor(readonly name: string) {}
      }
      (globalThis as { BroadcastChannel: unknown }).BroadcastChannel = Fake;
      expect((browserChannel('ferretry-mcp-oauth') as unknown as Fake).name).toBe('ferretry-mcp-oauth');
      (globalThis as { BroadcastChannel: unknown }).BroadcastChannel = undefined;
      expect(browserChannel('ferretry-mcp-oauth')).toBeUndefined();
    } finally {
      (globalThis as { BroadcastChannel: unknown }).BroadcastChannel = real;
    }
  });
});

for (const fail of [false, true]) {
  it(`a new sign-in spins, starts once and clears on ${fail ? 'refusal' : 'success'}`, async () => {
    let release!: () => void;
    const opened = await open({
      [CANCEL]: { flowId: 'mcp-flow-one', cancelled: true },
      [START]: async () => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        if (fail) throw new Error('Start refused');
        return mcpFlow({ flowId: 'mcp-flow-next' });
      },
    });
    const button = must(opened.root.querySelector<HTMLButtonElement>('[data-mcp-sign-in-use-paste]'), 'paste method');
    await interact(() => {
      button.click();
      button.click();
    });
    await elapse(170);
    expect(opened.calls.filter(call => call.route === START)).toHaveLength(1);
    expect(button.disabled).toBe(true);
    expect(button.querySelector('[data-spinner]')).not.toBeNull();
    await interact(() => release());
    await settle();
    expect(opened.root.querySelector('[data-spinner]')).toBeNull();
    if (fail) expect(text(opened.root, '[data-mcp-sign-in-refusal]')).toContain('Start refused');
  });

  it(`Cancel spins, sends once and clears on ${fail ? 'refusal' : 'success'}`, async () => {
    let release!: () => void;
    const opened = await open({
      [CANCEL]: async () => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        if (fail) throw new Error('Cancel refused');
        return { flowId: 'mcp-flow-one', cancelled: true };
      },
    });
    const button = must(opened.root.querySelector<HTMLButtonElement>('[data-mcp-sign-in-cancel]'), 'cancel');
    await interact(() => {
      button.click();
      button.click();
    });
    await elapse(170);
    expect(opened.calls.filter(call => call.route === CANCEL)).toHaveLength(1);
    expect(button.disabled).toBe(true);
    expect(button.querySelector('[data-spinner]')).not.toBeNull();
    await interact(() => release());
    await settle();
    expect(button.querySelector('[data-spinner]')).toBeNull();
    expect(opened.closed).toBe(1);
    expect(opened.root.querySelector('[role="alert"]')).toBeNull();
  });
}

it('can close while finishing is still waiting on the machine', async () => {
  let release!: () => void;
  const opened = await open({
    [FLOW]: async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return completion();
    },
    [CANCEL]: { flowId: 'mcp-flow-one', cancelled: true },
  });
  opened.channels[0]?.deliver({ type: 'callback', id: 'finishing', href: CALLBACK });
  await settle();
  expect(phase(opened.root)).toBe('sending');
  await click(opened.root, 'button[aria-label="Close sign-in"]');
  expect(opened.closed).toBe(1);
  expect(opened.calls.filter(call => call.route === CANCEL)).toHaveLength(1);
  await unmountSheet();
  await interact(() => release());
  expect(opened.signedIn).toEqual([]);
});

for (const way of ['Cancel', 'X', 'Escape'] as const) {
  it(`closes through ${way} when the daemon refuses cancellation`, async () => {
    const opened = await open({ [CANCEL]: new Error('Machine is offline') });
    if (way === 'Escape') {
      await interact(() =>
        must(opened.root.querySelector('[role="dialog"]'), 'sheet').dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        ),
      );
      await settle();
    } else {
      await click(opened.root, way === 'X' ? 'button[aria-label="Close sign-in"]' : '[data-mcp-sign-in-cancel]');
    }
    expect(opened.calls.filter(call => call.route === CANCEL)).toHaveLength(1);
    expect(opened.closed).toBe(1);
    expect(opened.root.querySelector('[role="alert"]')).toBeNull();
  });
}
