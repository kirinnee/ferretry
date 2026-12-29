/** Where a value goes, on every card that asks for one on a page: the site its field belongs to, and the page around it. */
import { describe, expect, it } from 'bun:test';
import { InputCard } from '../../../app/features/input/input-card.tsx';
import { codeLineParts, pasteRoute } from '../../../app/lib/input-card.ts';
import type { InputRequest } from '../../../contract/index.ts';
import { settle } from '../../support/app/dom-form.ts';
import { mount } from '../../support/app/dom.ts';
import { COPY_SOURCE, pageRequest, recordingClient } from '../../support/app/input-fixtures.ts';

type Seen = Extract<NonNullable<InputRequest['observed']>, { readonly kind: 'page' }>;

/** One field on a page at `origin`, in a frame at `frame` (the page's own when left out). */
const seen = (origin: string, frame = origin, secure = true): Seen => {
  const base = pageRequest().observed as Seen;
  return { ...base, origin, secure, fields: base.fields.map(field => ({ ...field, frameOrigin: frame })) };
};
const SHOP = 'https://shop.example';
const PASTE = { source: { ...COPY_SOURCE, from: { kind: 'browser', origin: 'https://vercel.com' } } };
const CODE = { sensitivity: 'code', fields: [{ id: 'value', label: 'Code', sensitivity: 'code' }] };

const text = (root: ParentNode, name: string): string[] =>
  [...root.querySelectorAll(`[data-input-${name}]`)].map(each => (each.textContent ?? '').trim());

async function shown(patch: Partial<Record<string, unknown>>) {
  const { client } = recordingClient(async () => ({}));
  const request = pageRequest(patch);
  const mounted = await mount(
    <InputCard
      client={client}
      now={Date.parse('2026-11-10T00:00:00.000Z')}
      onDone={() => undefined}
      request={request}
    />,
  );
  await settle();
  const card = mounted.container;
  const got = {
    program: text(card, 'program'),
    echo: text(card, 'echo'),
    inside: text(card, 'inside'),
    to: text(card, 'paste-to'),
    warnings: text(card, 'warning'),
  };
  await mounted.unmount();
  return got;
}

describe('where a value goes', () => {
  for (const [name, patch] of [
    ['a typed password', {}],
    ['a paste', PASTE],
  ] as const)
    it(`${name}: the frame's site first, the page around it second`, async () => {
      const got = await shown({ ...patch, observed: seen(SHOP, 'https://pay.example') });

      expect(got.program).toEqual(['pay.example']);
      expect(got.echo).toEqual(['· https']);
      expect(got.inside).toEqual(['in a frame inside the page shop.example']);
      expect(got.to).toEqual(
        'source' in patch ? ['a field on pay.example, in a frame inside the page shop.example'] : [],
      );
    });

  it('a code: the line over its box says the same', () => {
    const line = (observed: Seen) => codeLineParts(pageRequest({ ...CODE, observed }), 'Hadi')[0];

    expect(line(seen(SHOP, 'https://pay.example'))).toBe('pay.example, in a frame inside the page shop.example');
    expect(line(seen(SHOP))).toBe('shop.example');
    expect(line(seen(SHOP, 'null'))).toBe('a frame that does not say its site, inside the page shop.example');
  });

  it('a frame without an address names nobody, and no way there is claimed', async () => {
    const got = await shown({ ...PASTE, observed: seen(SHOP, 'null') });

    expect(got).toMatchObject({
      program: ['a frame that does not say its site'],
      echo: [],
      inside: ['inside the page shop.example'],
      to: ['a field in a frame that does not say its site, inside the page shop.example'],
    });
  });

  it('a page without frames reads as before', async () => {
    const got = await shown({ ...PASTE, observed: seen(SHOP) });

    expect(got).toMatchObject({ program: ['shop.example'], echo: ['· https'], inside: [], to: [`a field on ${SHOP}`] });
  });

  it('a page of this very computer says so, and never https', async () => {
    const got = await shown({ observed: seen('http://127.0.0.1:7571') });

    expect(got).toMatchObject({ program: ['127.0.0.1:7571'], echo: ['· on this computer'], inside: [] });
    expect((await shown({ observed: seen('http://shop.example', undefined, false) })).echo).toEqual(['· not https']);
  });

  it('two fields in two places name both, and the weaker way', async () => {
    const base = seen(SHOP);
    const [one] = base.fields;
    if (one === undefined) throw new Error('a field');
    const observed = { ...base, fields: [one, { ...one, fieldId: 'pin', frameOrigin: 'http://pay.example' }] };
    const got = await shown({
      observed,
      fields: [
        { id: 'value', label: 'Password', sensitivity: 'secret' },
        { id: 'pin', label: 'Pin', sensitivity: 'secret' },
      ],
    });

    expect(got).toMatchObject({
      program: ['shop.example and pay.example'],
      echo: ['· not https'],
      inside: ['pay.example is in a frame inside the page shop.example'],
    });
  });

  it('a paste route says the page’s own address when no field is elsewhere', () => {
    expect(pasteRoute(pageRequest({ ...PASTE, observed: seen(SHOP) }))?.to).toBe(`a field on ${SHOP}`);
  });

  it('the warning of another site stands beside the one that something covers the field', async () => {
    const reasons = ['Something on the page covers this field.', 'This value goes to pay.example.'];
    const [risk, ...risks] = reasons.map(reason => ({ level: 'amber', reason }));

    expect((await shown({ observed: seen(SHOP, 'https://pay.example'), risk, risks })).warnings).toEqual(reasons);
  });
});
