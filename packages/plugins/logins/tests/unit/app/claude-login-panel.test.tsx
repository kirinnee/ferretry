/**
 * Claude's own panel. This file is Claude's and only Claude's.
 *
 * There is no shared suite with `codex-login-panel.test.tsx` on purpose: the properties that matter here
 * — a paste field, a value cleared before the request settles — have no counterpart there, and one
 * parameterised suite over both would be evidence about a shape rather than about either sign-in.
 *
 * It runs against a real DOM: the code field is the app's secret input (uncontrolled: the value lives in the node, never in
 * React state), and C59 O5's rules (a cut-short link, a masked one-line field, a button that works, a message that shakes) are
 * facts about nodes.
 */
import { describe, expect, it } from 'bun:test';
import type { ClaudeLoginFlow } from '../../../contract/index.ts';
import { ClaudeLoginPanel } from '../../../app/features/claude-login-panel.tsx';
import { interact, mount as mountDom, must } from '../support/dom.ts';
import { CLAUDE_URL, claudeFlow } from './support/harness-login.ts';

type FailedClaudeFlow = Extract<ClaudeLoginFlow, { state: 'failed' }>;

const WORDING = {
  coverage: 'Every runtime that uses it can launch once it is done.',
  signedIn: 'Signed in. 3 runtimes can launch now.',
  finishLabel: 'Finish sign-in for 3 runtimes',
};

const panelWith = (overrides: Partial<Parameters<typeof ClaudeLoginPanel>[0]> = {}) => (
  <ClaudeLoginPanel
    accountLabel="Studio Claude"
    loginId="claude-studio"
    wording={WORDING}
    flow={null}
    busy={false}
    refusal={null}
    onStart={() => undefined}
    onSubmitCode={async () => undefined}
    onCancel={() => undefined}
    copy={async () => {}}
    {...overrides}
  />
);

const mount = (overrides: Partial<Parameters<typeof ClaudeLoginPanel>[0]> = {}) => mountDom(panelWith(overrides));

const text = (container: HTMLElement): string => container.textContent ?? '';
const buttons = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('button, a[data-sign-in-open]'),
];
const codeField = (container: HTMLElement): HTMLInputElement =>
  must(container.querySelector<HTMLInputElement>('input[type="password"]'), 'the code field');
const typeCode = async (field: HTMLInputElement, value: string): Promise<void> => {
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const checkButton = (container: HTMLElement): HTMLButtonElement =>
  must(container.querySelector<HTMLButtonElement>('[data-sign-in-check]'), 'Check');
/** The person's own press at the field: the code goes when Check is pressed. */
const submit = async (container: HTMLElement): Promise<void> => {
  await interact(() => checkButton(container).click());
};
describe('ClaudeLoginPanel', () => {
  it('offers a sign-in and says what one sign-in covers', async () => {
    const view = await mount();

    expect(view.container.querySelector('[data-claude-login="idle"]')).not.toBeNull();
    expect(text(view.container)).toContain(WORDING.coverage);
    expect(text(view.container)).toContain('Sign in to Claude Code');
    await view.unmount();
  });

  it('shows no identity line and no sibling copy', async () => {
    const view = await mount();

    expect(text(view.container)).not.toContain('Identity');
    expect(text(view.container)).not.toContain('sibling');
    expect(view.container.querySelectorAll('code')).toHaveLength(0);
    await view.unmount();
  });

  it("keeps the link's PKCE query whole for Copy and Open (never on the page), and asks for a CODE rather than a URL", async () => {
    const copied: string[] = [];
    const view = await mount({ flow: claudeFlow('awaiting-code'), copy: async value => void copied.push(value) });

    expect(text(view.container)).not.toContain('code_challenge_method');
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-sign-in-copy-link]'), 'Copy').click(),
    );
    expect(copied[0]).toContain('code_challenge_method=S256');
    expect(text(view.container)).toContain('Paste it here');
    // The old panel asked for "the complete redirected URL" against a daemon localhost callback that does
    // not exist in this flow. Asking for it again would ask for something a person never sees.
    expect(text(view.container)).not.toContain('redirected');
    expect(text(view.container)).not.toContain('localhost');
    await view.unmount();
  });

  it('never claims the daemon validates the OAuth exchange', async () => {
    // The daemon holds no verifier and no state — the harness child does. A panel that said otherwise
    // would describe the daemon as the OAuth client, which is the design this feature refuses.
    const view = await mount({ flow: claudeFlow('awaiting-code') });
    const rendered = text(view.container);

    expect(rendered).not.toContain('one-time state');
    expect(rendered).not.toContain('callback origin');
    expect(rendered).not.toContain('OAuth-state');
    await view.unmount();
  });

  it('clears the typed code before the submission is even dispatched', async () => {
    const submitted: string[] = [];
    const view = await mount({
      flow: claudeFlow('awaiting-code'),
      onSubmitCode: async code => void submitted.push(code),
    });
    const field = codeField(view.container);

    await typeCode(field, 'the-authorization-code');
    expect(field.value).toBe('the-authorization-code');
    await submit(view.container);

    expect(submitted).toEqual(['the-authorization-code']);
    // The field is empty in the page the instant the handler returns, so no screenshot, retry
    // affordance or accessibility dump taken afterwards can carry the value.
    expect(codeField(view.container).value).toBe('');
    expect(view.container.innerHTML).not.toContain('the-authorization-code');
    await view.unmount();
  });

  it('does not submit an empty code, or one while a request is in flight', async () => {
    const submitted: string[] = [];
    const view = await mount({
      flow: claudeFlow('awaiting-code'),
      onSubmitCode: async code => void submitted.push(code),
    });

    await submit(view.container);
    expect(submitted).toEqual([]);

    await typeCode(codeField(view.container), 'a-code');
    await view.render(
      panelWith({
        flow: claudeFlow('awaiting-code'),
        busy: true,
        onSubmitCode: async code => void submitted.push(code),
      }),
    );
    await submit(view.container);
    expect(submitted).toEqual([]);
    await view.unmount();
  });

  it('says the code is kept nowhere, where the code is typed', async () => {
    const view = await mount({ flow: claudeFlow('awaiting-code') });
    expect(text(view.container)).toContain('Kept nowhere');
    await view.unmount();
  });

  it('names the way back on a failure, and offers a fresh start', async () => {
    const view = await mount({ flow: claudeFlow('failed') });

    expect(view.container.querySelector('[data-claude-login="failed"]')).not.toBeNull();
    expect(text(view.container)).toContain('sign this login in on the host');
    expect(text(view.container)).toContain('Start a new sign-in');
    await view.unmount();
  });

  it('shows a refusal in the daemon’s own words', async () => {
    const view = await mount({ refusal: 'a sign-in for this identity is already running' });
    expect(text(view.container)).toContain('already running');
    await view.unmount();
  });

  it('says it is starting while the daemon has published nothing yet', async () => {
    const view = await mount({ flow: claudeFlow('starting') });

    expect(view.container.querySelector('[data-claude-login="starting"]')).not.toBeNull();
    expect(text(view.container)).toContain('Getting the link…');
    expect(text(view.container)).not.toContain('claude.com');
    await view.unmount();
  });

  it('starts on the button, and cancels from the awaiting state', async () => {
    let starts = 0;
    let cancels = 0;
    const view = await mount({ onStart: () => (starts += 1) });
    await interact(() => buttons(view.container)[0]?.click());
    expect(starts).toBe(1);

    await view.render(panelWith({ flow: claudeFlow('awaiting-code'), onCancel: () => (cancels += 1) }));
    await interact(() => buttons(view.container).at(-1)?.click());
    expect(cancels).toBe(1);
    await view.unmount();
  });

  it('copies the link through the injected writer, never the real clipboard', async () => {
    const copied: string[] = [];
    const view = await mount({
      flow: claudeFlow('awaiting-code'),
      copy: async text => {
        copied.push(text);
      },
    });

    const button = must(view.container.querySelector<HTMLButtonElement>('[data-sign-in-copy-link]'), 'the copy button');
    await interact(() => button.click());

    expect(copied).toEqual([CLAUDE_URL]);
    await view.unmount();
  });
});

describe('ClaudeLoginPanel when Claude does not take a code', () => {
  const awaitingRejected = { ...claudeFlow('awaiting-code'), lastCode: 'rejected' } as const;

  it('says the last code was refused, instead of showing the same form as if nothing happened', async () => {
    const view = await mount({ flow: awaitingRejected });

    const said = must(view.container.querySelector('[data-sign-in-code-said]'), 'the sentence at the field');
    expect(said.textContent).toContain('Claude didn’t accept that code.');
    expect(said.textContent).toContain('paste it again');
    // The obvious next action is the field that is still there.
    expect(view.container.querySelectorAll('input[type="password"]')).toHaveLength(1);
    await view.unmount();
  });

  it('says nothing about a refusal while no code has been refused', async () => {
    const view = await mount({ flow: claudeFlow('awaiting-code') });

    expect(view.container.querySelector('[data-sign-in-code-said]')?.textContent).toBe('');
    expect(text(view.container)).not.toContain('didn’t accept');
    await view.unmount();
  });

  it('offers a fresh try — not the host command — when the sign-in ended on a refused code', async () => {
    let starts = 0;
    const view = await mount({
      flow: { ...(claudeFlow('failed') as FailedClaudeFlow), lastCode: 'rejected' },
      onStart: () => (starts += 1),
    });

    expect(text(view.container)).toContain('Claude didn’t accept that code.');
    expect(text(view.container)).toContain('paste the whole code Claude shows you');
    expect(text(view.container)).not.toContain('sign this login in on the host');
    expect(text(view.container)).toContain('Try again');
    await interact(() => buttons(view.container).at(-1)?.click());
    expect(starts).toBe(1);
    await view.unmount();
  });

  it('offers a new link when the sign-in link expired', async () => {
    const view = await mount({ flow: { ...(claudeFlow('failed') as FailedClaudeFlow), lastCode: 'expired' } });

    expect(text(view.container)).toContain('That sign-in link expired before a code was accepted.');
    expect(text(view.container)).toContain('Get a new link');
    expect(text(view.container)).not.toContain('sign this login in on the host');
    await view.unmount();
  });
});

describe('ClaudeLoginPanel with the wording of a login', () => {
  const wording = WORDING;

  it('has no Finish button: the code is taken with Check at the field, and Next is the page’s', async () => {
    const view = await mount({ flow: claudeFlow('awaiting-code'), wording });
    expect(text(view.container)).not.toContain('Finish sign-in');
    expect(view.container.querySelector('button[type="submit"]')).toBeNull();
    expect(checkButton(view.container).textContent).toBe('Check');
    await view.unmount();
  });

  it('says the signedIn sentence on complete — and none of the sibling copy report', async () => {
    const view = await mount({ flow: claudeFlow('complete'), wording });

    expect(view.container.querySelector('[data-claude-login="complete"]')).not.toBeNull();
    expect(text(view.container)).toContain('Signed in. 3 runtimes can launch now.');
    expect(text(view.container)).not.toContain('copied to');
    expect(text(view.container)).not.toContain('Signed in to Studio Claude');
    await view.unmount();
  });
});
describe('C59 O5 item 4: the code is one masked line', () => {
  it('is a single-line password input from the shared secret field: no textarea, never resizable, no name, not in the markup', async () => {
    const view = await mount({ flow: claudeFlow('awaiting-code') });
    const field = codeField(view.container);

    expect(view.container.querySelectorAll('textarea')).toHaveLength(0);
    expect(field.tagName).toBe('INPUT');
    expect(field.type).toBe('password');
    expect(field.getAttribute('autocomplete')).toBe('new-password');
    expect(field.hasAttribute('name')).toBe(false);
    expect(field.id).toBe('claude-login-code-claude-studio');
    await typeCode(field, 'a-secret-code-123');
    expect(field.getAttribute('value')).toBeNull();
    expect(view.container.innerHTML).not.toContain('a-secret-code-123');
    await view.unmount();
  });
});

describe('THE BUTTON RULE: the link is two real buttons in its line, never a small link', () => {
  it('draws Open Claude as a real link and Copy link as a button in the first line; the link is in the href only', async () => {
    const view = await mount({ flow: claudeFlow('awaiting-code') });
    const open = must(view.container.querySelector('[data-sign-in-open]'), 'Open');
    expect(open.tagName).toBe('A');
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');
    expect(must(view.container.querySelector('[data-sign-in-copy-link]'), 'Copy link').textContent).toBe('Copy link');
    expect(view.container.textContent).not.toContain('state=fixture');
    await view.unmount();
  });

  it('in the setup there is no Cancel under the field: Back is the way out', async () => {
    const view = await mount({ flow: claudeFlow('awaiting-code'), setup: true });
    expect(buttons(view.container).some(button => button.textContent === 'Cancel')).toBe(false);
    await view.unmount();
  });

  it('shows a prepared sign-in as a line whose buttons are busy until the link is there', async () => {
    const view = await mount({ flow: claudeFlow('starting') });
    expect(must(view.container.querySelector('[data-sign-in-open]'), 'Open').getAttribute('aria-disabled')).toBe(
      'true',
    );
    expect(must(view.container.querySelector('[data-sign-in-copy-link]'), 'Copy').getAttribute('aria-disabled')).toBe(
      'true',
    );
    await view.unmount();
  });
});

describe('C59 O5 item 5: Check at the field answers, and a refusal shakes', () => {
  it('shows the code as taken while Claude is asked with it, and the field again when Claude refuses it', async () => {
    const awaiting = claudeFlow('awaiting-code') as Extract<ClaudeLoginFlow, { state: 'awaiting-code' }>;
    const view = await mount({ flow: { ...awaiting, checking: true } });
    expect(view.container.querySelector('[data-sent-value]')?.textContent).toContain('Got it. Asking Claude');
    expect(view.container.querySelector('input')).toBeNull();
    await view.render(panelWith({ flow: { ...awaiting, lastCode: 'rejected' }, wording: WORDING }));
    expect(view.container.querySelector('[data-sent-value]')).toBeNull();
    expect(codeField(view.container).value).toBe('');
    expect(view.container.querySelector('[data-sign-in-code-said]')?.textContent).toContain('didn’t accept that code');
    await view.unmount();
  });

  it('keeps Check and the field still while the code is on its way, and says Checking…', async () => {
    const submitted: string[] = [];
    const view = await mount({
      flow: claudeFlow('awaiting-code'),
      onSubmitCode: async code => void submitted.push(code),
    });
    expect(checkButton(view.container).disabled).toBe(true);
    await typeCode(codeField(view.container), 'the-code');
    expect(checkButton(view.container).disabled).toBe(false);
    await submit(view.container);
    expect(submitted).toEqual(['the-code']);

    // The request is in flight: the parent says `busy`.
    await view.render(panelWith({ flow: claudeFlow('awaiting-code'), busy: true, wording: WORDING }));
    expect(checkButton(view.container).disabled).toBe(true);
    expect(codeField(view.container).readOnly).toBe(true);
    await view.unmount();
  });

  it('says a refusal at the field, once, and not also above the steps', async () => {
    const view = await mount({ flow: claudeFlow('awaiting-code'), refusal: 'Claude did not accept that code.' });
    const said = must(view.container.querySelector('[data-sign-in-code-said]'), 'the sentence at the field');
    expect(said.textContent).toContain('Claude did not accept that code.');
    expect(view.container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    await view.unmount();
  });

  it('ends on a plain "Signed in" with its mark', async () => {
    const view = await mount({ flow: claudeFlow('complete'), wording: { coverage: 'c', signedIn: 'Signed in.' } });
    const status = must(view.container.querySelector('[role="status"]'), 'the success');
    expect(status.textContent).toBe('Signed in.');
    expect(status.querySelector('svg')).not.toBeNull();
    await view.unmount();
  });
});
