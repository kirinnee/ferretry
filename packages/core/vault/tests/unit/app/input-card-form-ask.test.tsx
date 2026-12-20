/**
 * The one tap on a form's picture (W1-12c): a Use-automatically rule met a form it has never filled, so the card says so
 * above the machine's picture. Yes sends the one request that records the form and fills it; Not now sends nothing. No
 * value is anywhere near it.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { InputCard } from '../../../app/features/input/input-card.tsx';
import { asksFormFirst } from '../../../app/lib/input-card.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { mount, must } from '../../support/app/dom.ts';
import { pageRequest, REQUEST_ID, recordingClient } from '../../support/app/input-fixtures.ts';

const NOW = Date.parse('2026-11-10T00:00:00.000Z');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const SHOT = { pngBase64: PNG, clip: { x: 0, y: 0, w: 100, h: 100 } };
const SHOT_ROUTE = 'GET /v1/ferrets/:ferretId/input-requests/:requestId/shot';
const APPROVE_ROUTE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/approve-form';
const RULE = { by: 'rule', rule: `sr_${'0'.repeat(24)}`, revision: 1, outcome: 'did-not-apply' } as const;

const q = <T extends Element>(root: ParentNode, selector: string): T => must(root.querySelector<T>(selector), selector);
const asked = () => pageRequest({ pictured: true, preapproval: { ...RULE, reason: 'form-unseen' } });

const live: { unmount: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const mounted of live.splice(0)) await mounted.unmount();
});

async function card(request: ReturnType<typeof pageRequest>, refreshed: () => void = () => undefined) {
  const rig = recordingClient(async route => {
    if (route === SHOT_ROUTE) return SHOT;
    if (route === APPROVE_ROUTE) return { ...request, state: 'delivered' };
    return {};
  });
  const mounted = await mount(
    <InputCard client={rig.client} now={NOW} onDone={() => undefined} onRefresh={refreshed} request={request} />,
  );
  live.push(mounted);
  await settle();
  return { ...rig, mounted };
}

describe('asksFormFirst', () => {
  it('is true only for a pictured page whose rule did not apply because the form was new', () => {
    expect(asksFormFirst(asked())).toBe(true);
    expect(asksFormFirst(pageRequest({ pictured: true }))).toBe(false);
    expect(asksFormFirst(pageRequest({ pictured: true, preapproval: { ...RULE, reason: 'out-of-scope' } }))).toBe(
      false,
    );
    expect(asksFormFirst(pageRequest({ preapproval: { ...RULE, reason: 'form-unseen' } }))).toBe(false);
    expect(
      asksFormFirst(
        pageRequest({
          pictured: true,
          preapproval: { by: 'plan', plan: 'ab'.repeat(16), line: 0, outcome: 'did-not-apply', reason: 'form-unseen' },
        }),
      ),
    ).toBe(false);
  });
});

describe('the one tap on a form’s picture', () => {
  it('draws the ask above the picture, with the fields outlined, and sends nothing until it is answered', async () => {
    const { mounted, calls } = await card(asked());
    const ask = q<HTMLElement>(mounted.container, '[data-input-form-ask]');
    expect(ask.textContent).toContain('First time on this form');
    expect(q(mounted.container, '[data-input-shot]')).toBeDefined();
    expect(q(mounted.container, '[data-input-shot-box="value"]')).toBeDefined();
    expect(calls.filter(call => call.route === APPROVE_ROUTE)).toHaveLength(0);
  });

  it('sends the one yes, then asks for the request again', async () => {
    let refreshed = 0;
    const { mounted, calls } = await card(asked(), () => {
      refreshed += 1;
    });
    await click(q(mounted.container, '[data-input-form-yes]'));
    await settle();
    const sent = calls.filter(call => call.route === APPROVE_ROUTE);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.init?.params).toEqual({ ferretId: 'hadi', requestId: REQUEST_ID });
    expect(sent[0]?.init?.body).toEqual({});
    expect(refreshed).toBe(1);
  });

  it('sends nothing for Not now, and the card stays an ordinary card', async () => {
    const { mounted, calls } = await card(asked());
    await click(q(mounted.container, '[data-input-form-no]'));
    await settle();
    expect(mounted.container.querySelector('[data-input-form-ask]')).toBeNull();
    expect(calls.filter(call => call.route === APPROVE_ROUTE)).toHaveLength(0);
    expect(q(mounted.container, '[data-input-send]')).toBeDefined();
  });

  it('says why when the machine refuses the yes, and keeps the ask', async () => {
    const rig = recordingClient(async route => {
      if (route === SHOT_ROUTE) return SHOT;
      throw new Error('conflict');
    });
    const mounted = await mount(<InputCard client={rig.client} now={NOW} onDone={() => undefined} request={asked()} />);
    live.push(mounted);
    await settle();
    await click(q(mounted.container, '[data-input-form-yes]'));
    await settle();
    expect(q(mounted.container, '[data-input-form-ask-failure]').textContent?.length).toBeGreaterThan(0);
    expect(q(mounted.container, '[data-input-form-ask]')).toBeDefined();
  });

  it('draws no ask on an ordinary pictured card', async () => {
    const { mounted } = await card(pageRequest({ pictured: true }));
    expect(mounted.container.querySelector('[data-input-form-ask]')).toBeNull();
  });
});
