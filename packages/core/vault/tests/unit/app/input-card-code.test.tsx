/**
 * The code card: one one-time code is the number pad under one line (site, account, ferret, time left), a Paste button
 * and a folded "Show page". The value rules are the card's own: it lives in the box until Send and goes nowhere else.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { InputCard } from '../../../app/features/input/input-card.tsx';
import { codeLineParts, isCodeCard, pastedCode } from '../../../app/lib/input-card.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { mount, must } from '../../support/app/dom.ts';
import { pageRequest, recordingClient, terminalRequest } from '../../support/app/input-fixtures.ts';

const NOW = Date.parse('2026-11-10T00:00:00.000Z');
const CODE_FIELDS = [{ id: 'value', label: 'Code', sensitivity: 'code' }];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const SHOT_ROUTE = 'GET /v1/ferrets/:ferretId/input-requests/:requestId/shot';

const codePage = (patch: Partial<Record<string, unknown>> = {}) =>
  pageRequest({
    prompt: 'Enter the code',
    sensitivity: 'code',
    fields: CODE_FIELDS,
    expiresAt: new Date(NOW + 252_000).toISOString(),
    ...patch,
  });

const q = <T extends Element>(root: ParentNode, selector: string): T => must(root.querySelector<T>(selector), selector);

const live: { unmount: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const mounted of live.splice(0)) await mounted.unmount();
  Reflect.deleteProperty(navigator, 'clipboard');
});

async function card(request: ReturnType<typeof codePage>, agentName?: string) {
  const rig = recordingClient(async route =>
    route === SHOT_ROUTE ? { pngBase64: PNG, clip: { x: 0, y: 0, w: 100, h: 100 } } : {},
  );
  const mounted = await mount(
    <InputCard
      {...(agentName === undefined ? {} : { agentName })}
      client={rig.client}
      now={NOW}
      onDone={() => undefined}
      request={request}
    />,
  );
  live.push(mounted);
  await settle();
  return { ...rig, mounted };
}

const clipboardSays = (text: string | Error): void => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: async () => (text instanceof Error ? Promise.reject(text) : text) },
  });
};

describe('which cards are code cards', () => {
  it('is one code field and nothing else, never a password or a paste', () => {
    expect(isCodeCard(codePage())).toBe(true);
    expect(isCodeCard(terminalRequest())).toBe(false);
    expect(
      isCodeCard(
        codePage({
          fields: [CODE_FIELDS[0], { id: 'user', label: 'User', sensitivity: 'plain' }],
        }),
      ),
    ).toBe(false);
  });

  it('keeps the spaces out of a pasted code and ignores an empty clipboard', () => {
    expect(pastedCode(' 123 456\n')).toBe('123456');
    expect(pastedCode('  \n')).toBeUndefined();
  });

  it('names the site, the account when matched, then the ferret', () => {
    expect(codeLineParts(codePage(), 'deploy')).toEqual(['example.test', 'deploy']);
    const matched = codePage({
      saved: {
        offers: [{ id: 'gh', label: 'GitHub work', fills: 'totp', matched: true, primary: true, signIn: 'si1' }],
      },
    });
    expect(codeLineParts(matched, 'deploy')).toEqual(['example.test', 'GitHub work', 'deploy']);
  });

  it('says that a page without an address does not say its site, never the empty address itself', () => {
    const seen = codePage().observed;
    if (seen?.kind !== 'page') throw new Error('a page');
    const fields = seen.fields.map(field => ({ ...field, frameOrigin: 'null' }));
    const odd = codePage({ observed: { ...seen, origin: 'null', fields } });
    expect(codeLineParts(odd, 'deploy')).toEqual(['a page that does not say its site', 'deploy']);
  });
});

describe('the code card', () => {
  it('asks for the number pad and a one-time code, under one line with the time left', async () => {
    const { mounted } = await card(codePage(), 'deploy');
    const box = q<HTMLInputElement>(mounted.container, '[data-input-value]');
    expect(box.getAttribute('inputmode')).toBe('numeric');
    expect(box.getAttribute('autocomplete')).toBe('one-time-code');
    expect(q(mounted.container, '[data-input-code-line]').textContent).toBe('example.test · deploy');
    expect(q(mounted.container, '[data-input-expiry]').textContent).toBe('4m 12s left');
    // Nothing else on screen: no facts box, no "Goes to" line.
    expect(mounted.container.querySelector('[data-input-facts]')).toBeNull();
    expect(mounted.container.querySelector('[data-input-target]')).toBeNull();
  });

  it('pastes the clipboard into the box and sends it padded, then empties the box', async () => {
    clipboardSays('123 456');
    const { mounted, calls } = await card(codePage());
    await click(q(mounted.container, '[data-input-paste-code]'));
    await settle();
    const box = q<HTMLInputElement>(mounted.container, '[data-input-value]');
    expect(box.value).toBe('123456');
    await click(q(mounted.container, '[data-input-send]'));
    await settle();
    expect(calls).toHaveLength(1);
    // The body carries the code padded to a fixed size, and the box is empty the moment it left.
    expect(calls[0]?.init?.body).toMatchObject({ padded: expect.stringMatching(/^00006:123456 +$/) });
    expect(box.value).toBe('');
  });

  it('says so in words when the clipboard cannot be read, and types nothing', async () => {
    clipboardSays(new Error('denied'));
    const { mounted } = await card(codePage());
    await click(q(mounted.container, '[data-input-paste-code]'));
    await settle();
    expect(q(mounted.container, '[data-input-failure]').textContent).toContain('Paste is not available');
    expect(q<HTMLInputElement>(mounted.container, '[data-input-value]').value).toBe('');
  });

  it('folds the page away until Show page is tapped, and reads it only then', async () => {
    const { mounted, calls } = await card(codePage({ pictured: true }));
    expect(mounted.container.querySelector('[data-input-shot]')).toBeNull();
    expect(calls.filter(call => call.route === SHOT_ROUTE)).toHaveLength(0);
    await click(q(mounted.container, '[data-input-show-page] button'));
    await settle();
    expect(q(mounted.container, '[data-input-shot] img').getAttribute('src')).toContain(PNG);
    await click(q(mounted.container, '[data-input-show-page] button'));
    expect(mounted.container.querySelector('[data-input-shot]')).toBeNull();
  });

  it('still types a code by hand', async () => {
    const { mounted, calls } = await card(codePage());
    await typeInto(q(mounted.container, '[data-input-value]'), '654321');
    await click(q(mounted.container, '[data-input-send]'));
    await settle();
    expect(calls).toHaveLength(1);
  });
});
