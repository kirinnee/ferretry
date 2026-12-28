/**
 * The one field Codex's link sign-in has: the address the browser ends on, which carries an authorization code. It is
 * an uncontrolled, masked single-line field (the same shared secret field Claude's code goes in), so these run against a real DOM (the renderer-tree suite has no nodes to read).
 */
import { describe, expect, it } from 'bun:test';
import { CodexLoginPanel } from '../../../app/features/codex-login-panel.tsx';
import { interact, mount, must } from '../support/dom.ts';
import { codexFlow } from './support/harness-login.ts';

/** A made-up address: no real authorization code is ever typed in a test. */
const ADDRESS = 'http://localhost:1455/auth/callback?code=code-TESTONLY&state=fixture';

const WORDING = { coverage: 'Every runtime that uses it can launch once it is done.', signedIn: 'Signed in.' };

const panel = (overrides: Partial<Parameters<typeof CodexLoginPanel>[0]> = {}) => (
  <CodexLoginPanel
    accountLabel="Studio Codex"
    loginId="codex-studio"
    wording={WORDING}
    flow={codexFlow('awaiting-callback')}
    busy={false}
    refusal={null}
    onStart={() => undefined}
    onCancel={() => undefined}
    onUseLink={() => undefined}
    onStartLink={() => undefined}
    onStartDeviceCode={() => undefined}
    onSubmitAddress={async () => undefined}
    linked={true}
    copy={async () => {}}
    {...overrides}
  />
);

const areaIn = (container: HTMLElement): HTMLInputElement =>
  must(container.querySelector('input'), 'the address field');

const typeAddress = async (area: HTMLInputElement, text: string): Promise<void> => {
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** The person's own press at the field: the address goes when Check is pressed. */
const submit = async (container: HTMLElement): Promise<void> => {
  await interact(() => must(container.querySelector<HTMLButtonElement>('[data-sign-in-check]'), 'Check').click());
};

describe('the Codex address box', () => {
  it('never holds the address in the markup while it is typed, and has no name a native submit could send', async () => {
    const view = await mount(panel());
    const area = areaIn(view.container);
    await typeAddress(area, ADDRESS);
    expect(area.value).toBe(ADDRESS);
    expect(area.textContent).toBe('');
    expect(area.hasAttribute('name')).toBe(false);
    expect(view.container.innerHTML).not.toContain('code-TESTONLY');
    await view.unmount();
  });

  it('hands the typed address over, empties the box, and never sends a blank one', async () => {
    const sent: string[] = [];
    const view = await mount(panel({ onSubmitAddress: async address => void sent.push(address) }));
    const area = areaIn(view.container);
    await submit(view.container);
    expect(sent).toEqual([]);
    await typeAddress(area, ADDRESS);
    await submit(view.container);
    expect(sent).toEqual([ADDRESS]);
    expect(area.value).toBe('');
    expect(view.container.innerHTML).not.toContain('code-TESTONLY');
    await view.unmount();
  });

  it('keeps Check off for spaces only, and refuses to send while busy', async () => {
    const sent: string[] = [];
    const onSubmitAddress = async (address: string): Promise<void> => void sent.push(address);
    const view = await mount(panel({ onSubmitAddress }));
    const button = (): HTMLButtonElement =>
      must(view.container.querySelector<HTMLButtonElement>('[data-sign-in-check]'), 'Check');
    expect(button().disabled).toBe(true);
    await typeAddress(areaIn(view.container), '   ');
    expect(button().disabled).toBe(true);
    await typeAddress(areaIn(view.container), ADDRESS);
    expect(button().disabled).toBe(false);
    await view.render(panel({ onSubmitAddress, busy: true }));
    await submit(view.container);
    expect(sent).toEqual([]);
    expect(areaIn(view.container).readOnly).toBe(true);
    await view.unmount();
  });

  it('empties the box when the sign-in moves on and the box leaves the screen', async () => {
    const view = await mount(panel());
    const area = areaIn(view.container);
    await typeAddress(area, ADDRESS);
    await view.render(panel({ flow: codexFlow('finishing') }));
    expect(view.container.querySelector('input')).toBeNull();
    expect(area.value).toBe('');
    await view.unmount();
  });
});

describe('C59 O11 R4: Codex draws the sign-in the way Claude does', () => {
  it('masks the address on one line: a password input, no textarea, nothing resizable', async () => {
    const view = await mount(panel());
    const field = areaIn(view.container);
    expect(view.container.querySelectorAll('textarea')).toHaveLength(0);
    expect(field.tagName).toBe('INPUT');
    expect(field.type).toBe('password');
    expect(field.getAttribute('autocomplete')).toBe('new-password');
    expect(field.id).toBe('codex-login-address-codex-studio');
    await view.unmount();
  });

  it('draws the link as Open ChatGPT and Copy link in its line, never as text with a toggle', async () => {
    const copied: string[] = [];
    const view = await mount(panel({ copy: async text => void copied.push(text) }));
    expect(view.container.querySelector('[data-sign-in-link]')).toBeNull();
    expect(view.container.querySelector('[data-sign-in-link-toggle]')).toBeNull();
    expect(must(view.container.querySelector('[data-sign-in-open]'), 'Open').textContent).toBe('Open ChatGPT');
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-sign-in-copy-link]'), 'Copy').click(),
    );
    expect(copied).toEqual([(codexFlow('awaiting-callback') as { verificationUrl: string }).verificationUrl]);
    await view.unmount();
  });

  it('puts Start over beside Cancel under the field, with no Finish button: the way on is the page’s Next', async () => {
    const view = await mount(panel({ onStartOver: () => undefined }));
    expect(view.container.querySelector('button[type="submit"]')).toBeNull();
    const secondary = must(view.container.querySelector('[data-sign-in-secondary]'), 'the secondary row');
    expect([...secondary.querySelectorAll('button')].map(item => item.textContent?.trim())).toEqual([
      'Start over',
      'Cancel',
    ]);
    await view.unmount();
  });
});
